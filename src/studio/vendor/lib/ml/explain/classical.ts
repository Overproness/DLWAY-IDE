// Explaining a saved classical model: picks the best method for it, draws the rows and the background rows, and returns SHAP values and permutation
// importance in the shapes ./types.ts describes.
//
//   decision tree, random forest   Tree SHAP, exact (./treeShap.ts), on the chance of the class (or the predicted number)
//   linear and logistic regression, linear SVM, naive Bayes with two classes, AdaBoost   exact (./exact.ts), on the number the model adds up
//   k-nearest neighbours, kernel SVM, naive Bayes with more classes   Kernel SHAP (./kernelShap.ts), an estimate, on the chance of the class
//
// The background rows are a seeded random sample of the train rows; the rows explained, a seeded random sample of the rows asked about.

import { classificationMetrics, regressionMetrics } from "../metrics";
import { scoreSummary } from "../scoreMetrics";
import { encodeRecord, scoreEncodedRows } from "../classical/score";
import type { ClassicalModelFile, DecisionTreeModel, EncodedCell, ForestModel, GradientBoostingModel } from "../classical/types";
import { chooseBackground, CLUSTER_SAMPLE } from "./background";
import { explainExact, hasExactMethod } from "./exact";
import { kernelShap, type KernelShapOptions } from "./kernelShap";
import { permutationImportance } from "./permutation";
import { makeRandom, sampleIndices } from "./random";
import { classShare, forestShap, leafNumber } from "./treeShap";
import { counterfactuals, lime, summarize, type Counterfactual, type CounterfactualOptions, type LimeOptions, type LimeResult } from "./lime";
import { SHAP_PRESETS, type ExplainTarget, type ExplainedRow, type PermutationResult, type ShapExplanation, type ShapPreset } from "./types";

type Row = Record<string, unknown>;

export interface ClassicalExplainOptions {
  /** The rows to explain a sample of (validation or test rows). */
  records: readonly Row[];
  /** The rows standing for the data (train rows). */
  background: readonly Row[];
  /** The class a classifier's number is about. Defaults to the rarer class of `records`. */
  positiveClass?: string;
  preset?: ShapPreset;
  seed?: number;
  /** Explain these rows (positions in `records`) instead of a sample of them: a row asked for after the sample was explained. The background is the same as the sample's. */
  rowsAt?: readonly number[];
  /** Kernel SHAP only: coalitions per row. */
  samples?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** The class a classifier's explanation is about when none was chosen: the rarer one in the rows (Churn = Yes), the later one when equally common. */
export function defaultPositive(file: ClassicalModelFile, records: readonly Row[]): string {
  const classes = file.classes ?? [];
  if (classes.length === 0) return "";
  const counts = new Map(classes.map((c) => [c, 0]));
  for (const r of records) {
    const label = String(r[file.targetColumn]);
    if (counts.has(label)) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  let best = classes[classes.length - 1];
  for (let i = classes.length - 1; i >= 0; i--) if ((counts.get(classes[i]) ?? 0) < (counts.get(best) ?? 0)) best = classes[i];
  return best;
}

function pickIndices(size: number, count: number, seed: number): number[] {
  return sampleIndices(size, count, makeRandom(seed)).sort((a, b) => a - b);
}

function pick<T>(items: readonly T[], count: number, seed: number): T[] {
  return pickIndices(items.length, count, seed).map((i) => items[i]);
}

const display = (row: readonly EncodedCell[]): (number | string | null)[] => row.map((v) => (v === undefined ? null : v));

/** SHAP values for a sample of `records`. */
export async function explainClassical(file: ClassicalModelFile, options: ClassicalExplainOptions): Promise<ShapExplanation> {
  const preset = SHAP_PRESETS[options.preset ?? "quick"];
  const seed = options.seed ?? 1;
  const features = file.encoding.headers;
  const explainedAt = options.rowsAt ? options.rowsAt.filter((i) => i >= 0 && i < options.records.length) : pickIndices(options.records.length, preset.rows, seed);
  const explained = explainedAt.map((i) => options.records[i]);
  if (explained.length === 0) throw new Error("There are no rows to explain.");
  if (options.background.length === 0) throw new Error("There are no background rows (train rows) to compare against.");
  const rows = explained.map((r) => encodeRecord(file.encoding, r));
  // The background rows are drawn by clustering the train rows (a seeded sample of them when there are very many), so a few rows stand for the whole.
  const pool = (options.background.length > CLUSTER_SAMPLE ? pick(options.background, CLUSTER_SAMPLE, seed + 2) : options.background).map((r) => encodeRecord(file.encoding, r));
  const backgroundChoice = chooseBackground(pool, preset.background, seed + 1);
  const background = backgroundChoice.indices.map((i) => pool[i]);
  const classes = file.classes ?? [];
  const positive = options.positiveClass ?? defaultPositive(file, options.records);
  const positiveIndex = Math.max(0, classes.indexOf(positive));

  const finish = (method: ShapExplanation["method"], exact: boolean, target: ExplainTarget, base: number, values: number[][], predictions: number[], samples?: number): ShapExplanation => ({
    method,
    exact,
    target,
    features,
    baseValue: base,
    rows: rows.map((row, i): ExplainedRow => ({ index: i, source: explainedAt[i], values: display(row), shap: values[i], prediction: predictions[i] })),
    settings: { rowsExplained: rows.length, backgroundRows: background.length, ...(backgroundChoice.clusters > 0 ? { backgroundClusters: backgroundChoice.clusters } : {}), ...(samples !== undefined ? { samples } : {}), seed },
  });

  // Trees and forests: exact, on the chance of the class (or the number a regression forest gives).
  if (file.algorithm === "decision_tree_id3" || file.algorithm === "decision_tree_c45") {
    const model = file.model as unknown as DecisionTreeModel;
    const { base, values, predictions } = forestShap([model.tree], rows, features.length, classShare(positive));
    return finish("tree-shap", true, { label: `the chance of ${positive}`, scale: "probability", positiveClass: positive }, base, values, predictions);
  }
  if (file.algorithm === "random_forest_classifier") {
    const model = file.model as unknown as ForestModel;
    const { base, values, predictions } = forestShap(model.forest, rows, features.length, classShare(positive));
    return finish("tree-shap", true, { label: `the chance of ${positive}`, scale: "probability", positiveClass: positive }, base, values, predictions);
  }
  if (file.algorithm === "random_forest_regressor") {
    const model = file.model as unknown as ForestModel;
    const { base, values, predictions } = forestShap(model.forest, rows, features.length, leafNumber);
    return finish("tree-shap", true, { label: `the predicted ${file.targetColumn}`, scale: "value" }, base, values, predictions);
  }

  // Gradient boosting: the margin is the starting value plus the learning rate times the sum of the trees, so its Tree SHAP is the sum of each tree's, on the margin (log-odds for a classifier).
  if (file.algorithm === "gradient_boosting") {
    const model = file.model as unknown as GradientBoostingModel;
    const output = model.loss === "softmax" ? positiveIndex : 0;
    const sign = model.loss === "logistic" && positiveIndex === 0 ? -1 : 1;
    const trees = model.trees.map((round) => round[output]);
    const averaged = forestShap(trees, rows, features.length, leafNumber);
    const weight = model.learningRate * trees.length;
    const base = sign * (model.initial[output] + weight * averaged.base);
    const values = averaged.values.map((row) => row.map((v) => sign * weight * v));
    const predictions = averaged.predictions.map((p) => sign * (model.initial[output] + weight * p));
    const target: ExplainTarget =
      model.loss === "squared" ? { label: `the predicted ${file.targetColumn}`, scale: "value" } : model.loss === "logistic" ? { label: `the log-odds of ${positive}`, scale: "log-odds", positiveClass: positive } : { label: `the score for ${positive}`, scale: "score", positiveClass: positive };
    return finish("tree-shap", true, target, base, values, predictions);
  }

  // Models that add up one term per feature: exact.
  if (hasExactMethod(file)) {
    const exact = explainExact(file, rows, background, positiveIndex);
    if (exact) return finish(exact.method, true, exact.target, exact.base, exact.values, exact.predictions);
  }

  // Everything else: ask the model about rows with features hidden.
  const f = (batch: EncodedCell[][]): number[] => {
    const scores = scoreEncodedRows(file, batch);
    return scores.task === "classification" ? scores.probabilities.map((p) => p[positiveIndex]) : scores.values;
  };
  const kernelOptions: KernelShapOptions = { samples: options.samples, seed, signal: options.signal, onProgress: options.onProgress };
  const { base, values, predictions } = await kernelShap(f, rows, background, kernelOptions);
  const target: ExplainTarget = file.task === "classification" ? { label: `the chance of ${positive}`, scale: "probability", positiveClass: positive } : { label: `the predicted ${file.targetColumn}`, scale: "value" };
  return finish("kernel-shap", false, target, base, values, predictions, options.samples);
}

export interface ClassicalPermutationOptions {
  /** Rows the model did not train on, with their true labels. */
  records: readonly Row[];
  preset?: ShapPreset;
  repeats?: number;
  seed?: number;
  groups?: number[][];
  positiveClass?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Permutation importance for a saved classical model: ROC-AUC for a classifier with two classes, accuracy for more, RMSE for a regression. */
export async function permutationForClassical(file: ClassicalModelFile, options: ClassicalPermutationOptions): Promise<PermutationResult> {
  const preset = SHAP_PRESETS[options.preset ?? "standard"];
  const seed = options.seed ?? 1;
  const usable = options.records.filter((r) => r[file.targetColumn] !== null && r[file.targetColumn] !== undefined && String(r[file.targetColumn]).trim() !== "" && (file.task === "regression" ? !Number.isNaN(Number(r[file.targetColumn])) : (file.classes ?? []).includes(String(r[file.targetColumn]))));
  const chosen = pick(usable, Math.max(preset.rows, 200), seed);
  if (chosen.length < 10) throw new Error("Permutation importance needs at least 10 rows with a known target.");
  const rows = chosen.map((r) => encodeRecord(file.encoding, r));
  const classes = file.classes ?? [];
  const predict = async (batch: EncodedCell[][]): Promise<number[][]> => {
    const scores = scoreEncodedRows(file, batch);
    return scores.task === "classification" ? scores.probabilities : scores.values.map((v) => [v]);
  };
  if (file.task === "regression") {
    const truth = chosen.map((r) => Number(r[file.targetColumn]));
    return permutationImportance({ features: file.encoding.headers, rows, predict, score: (o) => regressionMetrics(truth, o.map((v) => v[0])).rmse ?? 0, metric: "RMSE", lowerIsBetter: true, repeats: options.repeats, seed, groups: options.groups, signal: options.signal, onProgress: options.onProgress });
  }
  const actual = chosen.map((r) => classes.indexOf(String(r[file.targetColumn])));
  if (classes.length === 2) {
    const positiveIndex = Math.max(0, classes.indexOf(options.positiveClass ?? defaultPositive(file, chosen)));
    return permutationImportance({
      features: file.encoding.headers,
      rows,
      predict,
      score: (o) => scoreSummary(o, actual, classes, positiveIndex).rocAuc.value ?? 0.5,
      metric: "ROC-AUC",
      repeats: options.repeats,
      seed,
      groups: options.groups,
      signal: options.signal,
      onProgress: options.onProgress,
    });
  }
  return permutationImportance({
    features: file.encoding.headers,
    rows,
    predict,
    score: (o) => classificationMetrics(actual, o.map((p) => p.indexOf(Math.max(...p))), classes).accuracy ?? 0,
    metric: "accuracy",
    repeats: options.repeats,
    seed,
    groups: options.groups,
    signal: options.signal,
    onProgress: options.onProgress,
  });
}

export interface ClassicalLocalOptions {
  /** The row to explain. */
  record: Row;
  /** The rows standing for the data (train rows). */
  background: readonly Row[];
  /** The class asked about (a classifier); the rarer class of the background by default. */
  positiveClass?: string;
}

function localSetup(file: ClassicalModelFile, options: ClassicalLocalOptions): { row: EncodedCell[]; summaries: ReturnType<typeof summarize>; predict: (rows: EncodedCell[][]) => number[]; positive: string | undefined } {
  if (options.background.length === 0) throw new Error("There are no background rows (train rows) to compare against.");
  const background = (options.background.length > 2000 ? pick(options.background, 2000, 7) : options.background).map((r) => encodeRecord(file.encoding, r));
  const numeric = file.encoding.mode === "numeric" ? file.encoding.headers.map(() => true) : (file.encoding.isNumeric ?? file.encoding.headers.map(() => false));
  const classes = file.classes ?? [];
  const positive = file.task === "classification" ? (options.positiveClass ?? defaultPositive(file, options.background)) : undefined;
  const positiveIndex = Math.max(0, classes.indexOf(positive ?? ""));
  const predict = (rows: EncodedCell[][]): number[] => {
    const scores = scoreEncodedRows(file, rows);
    return scores.task === "classification" ? scores.probabilities.map((p) => p[positiveIndex]) : scores.values;
  };
  return { row: encodeRecord(file.encoding, options.record), summaries: summarize(background, numeric), predict, positive };
}

export interface ClassicalLimeExplanation {
  features: string[];
  positiveClass?: string;
  result: LimeResult;
  /** The row's own values, as the model read them. */
  values: (number | string | null)[];
}

/** A local linear surrogate (LIME) of the model around one row: which features moved its answer near this row. */
export function limeForClassical(file: ClassicalModelFile, options: ClassicalLocalOptions & LimeOptions): ClassicalLimeExplanation {
  const { row, summaries, predict, positive } = localSetup(file, options);
  return { features: file.encoding.headers, positiveClass: positive, result: lime(predict, row, summaries, options), values: display(row) };
}

export interface ClassicalCounterfactuals {
  features: string[];
  positiveClass: string;
  /** The chance of the wanted class now. */
  original: number;
  found: (Counterfactual & { changeText: string[] })[];
}

/** What would change the model's answer for one row: the smallest changes that take the chance of the wanted class to a level (0.5 by default). */
export function counterfactualsForClassical(file: ClassicalModelFile, options: ClassicalLocalOptions & Omit<CounterfactualOptions, "mutable"> & { mutable?: readonly string[] }): ClassicalCounterfactuals {
  if (file.task !== "classification") throw new Error("Counterfactuals say what would change a class; this model predicts a number.");
  const { row, summaries, predict, positive } = localSetup(file, options);
  const mutable = options.mutable?.map((name) => file.encoding.headers.indexOf(name)).filter((i) => i >= 0);
  const out = counterfactuals(predict, row, summaries, { ...options, mutable });
  const show = (v: unknown): string => (typeof v === "number" ? String(Number(v.toPrecision(4))) : v === null || v === undefined ? "missing" : String(v));
  return {
    features: file.encoding.headers,
    positiveClass: positive as string,
    original: out.original,
    found: out.found.map((c) => ({ ...c, changeText: c.changes.map((x) => `${file.encoding.headers[x.feature]}: ${show(x.from)} → ${show(x.to)}`) })),
  };
}
