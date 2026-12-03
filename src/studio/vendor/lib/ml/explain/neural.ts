// Explaining a neural network the run kept in the browser. SHAP values come by expected gradients (./expectedGradients.ts: the network's own gradients,
// taken in the TF.js worker next to it) or, when asked for, by Kernel SHAP (the model-agnostic way: the network is asked about rows with features hidden,
// lib/pipelines/ml/predictRows.ts). Both are estimates and are labelled as such. If the network cannot be differentiated, expected gradients falls back to
// Kernel SHAP and says so. Permutation importance asks for the network's answers. Everything asks for many rows at once, in few calls, because starting the
// worker is the slow part.
//
// What is explained is the network's chance of one class (the second sorted class of a two-class network, or the chosen class), or its predicted number.

import { classificationMetrics, regressionMetrics } from "../metrics";
import { scoreSummary } from "../scoreMetrics";
import { decodeClassification, decodeRegression } from "../predictions";
import { resolveModelHead } from "../modelHeads";
import type { ModelArtifactFile } from "../modelArtifact";
import type { EncodedCell } from "../classical/types";
import { predictRows } from "@/lib/pipelines/ml/predictRows";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import { expectedGradients, GRADIENT_SAMPLES } from "./expectedGradients";
import { kernelShap } from "./kernelShap";
import { chooseBackground, CLUSTER_SAMPLE } from "./background";
import { permutationImportance } from "./permutation";
import { makeRandom, sampleIndices } from "./random";
import { SHAP_PRESETS, type PermutationResult, type ShapExplanation, type ShapPreset } from "./types";

type Row = Record<string, unknown>;

/** Rows per call to the network. Starting its worker is the slow part, so Kernel SHAP sends as many rows at once as comfortably fit. */
const NEURAL_BATCH = 200_000;

export interface NeuralExplainOptions {
  artifact: ModelArtifactFile;
  modelName: string;
  metadata?: Record<string, unknown>;
  /** Rows to explain a sample of, and the train rows standing for the data. */
  records: readonly Row[];
  background: readonly Row[];
  positiveClass?: string;
  preset?: ShapPreset;
  /** Explain these rows (positions in `records`) instead of a sample of them: a row asked for after the sample was explained. The background is the same as the sample's. */
  rowsAt?: readonly number[];
  /** "gradients" (the default): expected gradients, fast. "kernel": Kernel SHAP, slower, and works for any network. */
  method?: "gradients" | "kernel";
  seed?: number;
  /** Kernel SHAP: coalitions per row. */
  samples?: number;
  /** Expected gradients: points on each line (see GRADIENT_SAMPLES for the defaults). */
  gradientSamples?: number;
  workerFactory?: () => TfjsWorkerLike;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

interface Prepared {
  features: string[];
  targetColumn: string;
  classNames: string[];
  regression: boolean;
  headIndex: number;
  /** The raw network output for rows (already numbers). */
  predict: (rows: EncodedCell[][]) => Promise<number[][]>;
}

function prepare(options: NeuralExplainOptions): Prepared {
  const { artifact } = options;
  if (artifact.encoder || artifact.modality.input === "image") throw new Error("A model that reads images or an encoder's vectors is not explained here.");
  const features = artifact.featureNames;
  if (!features?.length) throw new Error("The model does not record which columns feed it, so it cannot be explained.");
  const resolved = resolveModelHead({ artifact, metadata: options.metadata ?? {}, modelName: options.modelName });
  if (!resolved.ok) throw new Error(resolved.message);
  const head = resolved.head;
  if (!head.targetColumn) throw new Error("The model does not record what it predicts.");
  return {
    features,
    targetColumn: head.targetColumn,
    classNames: head.classNames,
    regression: head.taskType === "regression",
    headIndex: head.index,
    predict: (rows) =>
      predictRows({ artifact, headIndex: head.index, signal: options.signal, workerFactory: options.workerFactory, label: "Explaining a model", batchSize: 50_000, features: rows as number[][] }),
  };
}

const read = (features: readonly string[], record: Row): number[] => features.map((h) => Number(record[h]) || 0);

function pickIndices(size: number, count: number, seed: number): number[] {
  return sampleIndices(size, count, makeRandom(seed)).sort((a, b) => a - b);
}

function pick<T>(items: readonly T[], count: number, seed: number): T[] {
  return pickIndices(items.length, count, seed).map((i) => items[i]);
}

/** SHAP values for a sample of `records`, by expected gradients (or Kernel SHAP when asked, or when the network cannot be differentiated). */
export async function explainNeural(options: NeuralExplainOptions): Promise<ShapExplanation> {
  const prepared = prepare(options);
  const preset = SHAP_PRESETS[options.preset ?? "quick"];
  const seed = options.seed ?? 1;
  const explainedAt = options.rowsAt ? options.rowsAt.filter((i) => i >= 0 && i < options.records.length) : pickIndices(options.records.length, preset.rows, seed);
  const rows = explainedAt.map((i) => read(prepared.features, options.records[i]));
  if (rows.length === 0) throw new Error("There are no rows to explain.");
  if (options.background.length === 0) throw new Error("There are no background rows (train rows) to compare against.");
  // The background rows are drawn by clustering the train rows (a seeded sample of them when there are very many), so a few rows stand for the whole.
  const pool = (options.background.length > CLUSTER_SAMPLE ? pick(options.background, CLUSTER_SAMPLE, seed + 2) : options.background).map((r) => read(prepared.features, r));
  const backgroundChoice = chooseBackground(pool, preset.background, seed + 1);
  const background = backgroundChoice.indices.map((i) => pool[i]);
  const clusters = backgroundChoice.clusters > 0 ? { backgroundClusters: backgroundChoice.clusters } : {};

  const positive = options.positiveClass ?? (prepared.classNames.length > 0 ? prepared.classNames[prepared.classNames.length - 1] : "");
  const positiveIndex = Math.max(0, prepared.classNames.indexOf(positive));
  const f = async (batch: EncodedCell[][]): Promise<number[]> => {
    const out = await prepared.predict(batch);
    return prepared.regression ? out.map((o) => decodeRegression(o)) : out.map((o) => decodeClassification(o, prepared.classNames).probabilities[positiveIndex]);
  };
  const target: ShapExplanation["target"] = prepared.regression ? { label: `the predicted ${prepared.targetColumn}`, scale: "value" } : { label: `the chance of ${positive}`, scale: "probability", positiveClass: positive };
  const common = { exact: false, target, features: prepared.features };

  let note: string | undefined;
  if ((options.method ?? "gradients") === "gradients") {
    const samples = options.gradientSamples ?? GRADIENT_SAMPLES[options.preset ?? "quick"];
    try {
      const out = await expectedGradients({
        artifact: options.artifact,
        headIndex: prepared.headIndex,
        classIndex: prepared.regression ? -1 : positiveIndex,
        rows,
        background,
        samples,
        seed,
        signal: options.signal,
        workerFactory: options.workerFactory,
        onProgress: options.onProgress,
      });
      return {
        method: "expected-gradients",
        ...common,
        baseValue: out.base,
        rows: rows.map((row, i) => ({ index: i, source: explainedAt[i], values: row, shap: out.values[i], prediction: out.predictions[i] })),
        settings: { rowsExplained: rows.length, backgroundRows: background.length, ...clusters, samples, seed, gap: out.gap },
      };
    } catch (err) {
      if (options.signal?.aborted || err instanceof TfjsRunCancelled) throw err;
      note = `Gradients could not be taken through this network (${err instanceof Error ? err.message : String(err)}), so Kernel SHAP was used instead.`;
    }
  }

  const { base, values, predictions } = await kernelShap(f, rows, background, { samples: options.samples, seed, signal: options.signal, onProgress: options.onProgress, batch: NEURAL_BATCH });
  return {
    method: "kernel-shap",
    ...common,
    baseValue: base,
    rows: rows.map((row, i) => ({ index: i, source: explainedAt[i], values: row, shap: values[i], prediction: predictions[i] })),
    settings: { rowsExplained: rows.length, backgroundRows: background.length, ...clusters, ...(options.samples !== undefined ? { samples: options.samples } : {}), seed, ...(note ? { note } : {}) },
  };
}

export interface NeuralPermutationOptions extends Omit<NeuralExplainOptions, "background" | "samples"> {
  repeats?: number;
  groups?: number[][];
}

/** Permutation importance for a neural network: ROC-AUC for two classes, accuracy for more, RMSE for a number. */
export async function permutationForNeural(options: NeuralPermutationOptions): Promise<PermutationResult> {
  const prepared = prepare({ ...options, background: [] });
  const preset = SHAP_PRESETS[options.preset ?? "standard"];
  const seed = options.seed ?? 1;
  const usable = options.records.filter((r) => {
    const v = r[prepared.targetColumn];
    if (v === null || v === undefined || String(v).trim() === "") return false;
    return prepared.regression ? !Number.isNaN(Number(v)) : prepared.classNames.includes(String(v));
  });
  const chosen = pick(usable, Math.max(preset.rows, 200), seed);
  if (chosen.length < 10) throw new Error("Permutation importance needs at least 10 rows with a known target.");
  const rows = chosen.map((r) => read(prepared.features, r));
  const common = { features: prepared.features, rows, predict: prepared.predict, repeats: options.repeats, seed, groups: options.groups, signal: options.signal, onProgress: options.onProgress };
  if (prepared.regression) {
    const truth = chosen.map((r) => Number(r[prepared.targetColumn]));
    return permutationImportance({ ...common, score: (o) => regressionMetrics(truth, o.map((v) => decodeRegression(v))).rmse ?? 0, metric: "RMSE", lowerIsBetter: true });
  }
  const actual = chosen.map((r) => prepared.classNames.indexOf(String(r[prepared.targetColumn])));
  const probabilities = (o: number[][]) => o.map((row) => decodeClassification(row, prepared.classNames).probabilities);
  if (prepared.classNames.length === 2) {
    const positiveIndex = Math.max(0, prepared.classNames.indexOf(options.positiveClass ?? prepared.classNames[1]));
    return permutationImportance({ ...common, score: (o) => scoreSummary(probabilities(o), actual, prepared.classNames, positiveIndex).rocAuc.value ?? 0.5, metric: "ROC-AUC" });
  }
  return permutationImportance({ ...common, score: (o) => classificationMetrics(actual, probabilities(o).map((p) => p.indexOf(Math.max(...p))), prepared.classNames).accuracy ?? 0, metric: "accuracy" });
}
