// What an explanation will cost, said before it starts: how many rows, how many background rows, how many predictions the method asks of the model, and about how long that takes.
// Exact methods ask for no predictions and are quick. Kernel SHAP asks for (rows) x (subsets of features) x (background rows) of them, which for a slow model is a long wait, so the
// person is told and can choose a smaller setting. For a classical model the time is measured on this machine, by scoring a few rows with the model itself; for a network it is a rough
// figure (the work happens in a worker on whatever the browser has).

import { scoreEncodedRows } from "../classical/score";
import type { ClassicalModelFile, EncodedCell, SvmModel } from "../classical/types";
import { hasExactMethod } from "./exact";
import { GRADIENT_SAMPLES } from "./expectedGradients";
import { defaultSamples } from "./kernelShap";
import { SHAP_PRESETS, type ExplainMethod, type ShapPreset } from "./types";

/** K-nearest neighbours compares every prediction with every train row, so past this many train rows the Thorough setting is not offered. */
export const KNN_THOROUGH_LIMIT = 20_000;

/** Why a setting is not on offer for a model, or null when it is. */
export function presetBlock(algorithm: string | undefined, trainRows: number, preset: ShapPreset): string | null {
  if (algorithm === "knn" && preset === "thorough" && trainRows > KNN_THOROUGH_LIMIT) {
    return `K-nearest neighbours compares every prediction with all ${trainRows.toLocaleString()} train rows, and Thorough asks for millions of predictions. Thorough is off above ${KNN_THOROUGH_LIMIT.toLocaleString()} train rows: use Standard, or train on a smaller sample.`;
  }
  return null;
}

export interface ExplainEstimate {
  method: ExplainMethod;
  rows: number;
  background: number;
  /** Predictions asked of the model; null for a method that asks for none (it reads the model's numbers directly). */
  predictions: number | null;
  /** Subsets of features tried per row (Kernel SHAP), or points along each line (expected gradients). */
  samples?: number;
  seconds: number;
  /** True when the time was measured on this machine; false for a rough figure. */
  measured: boolean;
  /** One sentence for the screen. */
  text: string;
}

export function describeDuration(seconds: number): string {
  if (seconds < 1.5) return "a second";
  if (seconds < 90) return `${Math.round(seconds)} seconds`;
  const minutes = seconds / 60;
  if (minutes < 90) return `${Math.round(minutes)} minutes`;
  const hours = minutes / 60;
  return hours < 48 ? `${hours >= 10 ? Math.round(hours) : Number(hours.toFixed(1))} hours` : `${Math.round(hours / 24)} days`;
}

const count = (n: number): string => (n >= 1e6 ? `${Number((n / 1e6).toPrecision(3))} million` : n.toLocaleString());

/** Which method explains a classical model (the same choice `explainClassical` makes). */
export function methodOfClassical(file: ClassicalModelFile): ExplainMethod {
  switch (file.algorithm) {
    case "decision_tree_id3":
    case "decision_tree_c45":
    case "random_forest_classifier":
    case "random_forest_regressor":
    case "gradient_boosting":
      return "tree-shap";
    case "adaboost":
      return "adaboost";
    case "linear_regression":
    case "logistic_regression":
    case "logistic_regression_ovr":
      return "linear";
    case "svm":
    case "svm_ovr":
      return (file.model as unknown as SvmModel).kernel === "linear" ? "linear" : "kernel-shap";
    case "naive_bayes_gaussian":
    case "naive_bayes_bernoulli":
    case "naive_bayes_multinomial":
      return hasExactMethod(file) ? "naive-bayes" : "kernel-shap";
    default:
      return "kernel-shap";
  }
}

/** Predictions per second the model manages here, measured by scoring up to `limit` of the given rows (stopping early once it has taken long enough to tell). Null when it cannot be measured. */
export function measurePredictionRate(file: ClassicalModelFile, rows: readonly (readonly EncodedCell[])[], budgetMs = 250, limit = 400): number | null {
  const sample = rows.slice(0, limit);
  if (sample.length === 0) return null;
  try {
    scoreEncodedRows(file, sample.slice(0, Math.min(8, sample.length)));
    let scored = 0;
    const started = performance.now();
    const chunk = Math.max(1, Math.min(50, Math.floor(sample.length / 4)));
    for (let at = 0; at < sample.length; at += chunk) {
      scoreEncodedRows(file, sample.slice(at, at + chunk));
      scored += Math.min(chunk, sample.length - at);
      if (performance.now() - started >= budgetMs) break;
    }
    const seconds = (performance.now() - started) / 1000;
    return seconds > 0 ? scored / seconds : null;
  } catch {
    return null;
  }
}

export interface ClassicalEstimateInput {
  file: ClassicalModelFile;
  preset: ShapPreset;
  /** Rows there are to explain, and train rows to draw the background from. */
  rowsAvailable: number;
  trainRows: number;
  /** Predictions per second, from `measurePredictionRate`. */
  rate: number | null;
}

export function estimateClassical(input: ClassicalEstimateInput): ExplainEstimate {
  const { file, preset } = input;
  const p = SHAP_PRESETS[preset];
  const rows = Math.min(p.rows, input.rowsAvailable);
  const background = Math.min(p.background, input.trainRows);
  const method = methodOfClassical(file);
  if (method !== "kernel-shap") {
    return { method, rows, background, predictions: null, seconds: Math.max(0.2, (rows * file.encoding.headers.length) / 2e5), measured: false, text: `Exact: no sampling and no waiting beyond a second or so for ${rows.toLocaleString()} rows.` };
  }
  const features = file.encoding.headers.length;
  const subsets = features > 1 ? defaultSamples(features) : 0;
  const predictions = rows * subsets * background;
  const rate = input.rate ?? 2e4;
  const seconds = predictions / rate;
  const model = file.algorithm.replace(/_/g, " ");
  return {
    method,
    rows,
    background,
    predictions,
    samples: subsets,
    seconds,
    measured: input.rate !== null,
    text: `Kernel SHAP asks the ${model} model for ${count(predictions)} predictions (${rows.toLocaleString()} rows × ${subsets.toLocaleString()} subsets of features × ${background} background rows), about ${describeDuration(seconds)}${input.rate !== null ? ", measured on this computer" : ""}.`,
  };
}

export interface NeuralEstimateInput {
  preset: ShapPreset;
  method: "gradients" | "kernel";
  features: number;
  rowsAvailable: number;
  trainRows: number;
}

/** A network's cost, roughly: gradients are a forward and a backward pass per (row, point along the line); Kernel SHAP is a forward pass per prediction. */
export function estimateNeural(input: NeuralEstimateInput): ExplainEstimate {
  const p = SHAP_PRESETS[input.preset];
  const rows = Math.min(p.rows, input.rowsAvailable);
  const background = Math.min(p.background, input.trainRows);
  if (input.method === "gradients") {
    const samples = GRADIENT_SAMPLES[input.preset];
    const passes = rows * samples;
    const seconds = 3 + passes / 8000;
    return {
      method: "expected-gradients",
      rows,
      background,
      predictions: passes,
      samples,
      seconds,
      measured: false,
      text: `Expected gradients takes ${count(passes)} gradients through the network (${rows.toLocaleString()} rows × ${samples} points along each line), roughly ${describeDuration(seconds)}.`,
    };
  }
  const subsets = input.features > 1 ? defaultSamples(input.features) : 0;
  const predictions = rows * subsets * background;
  const seconds = 3 + predictions / 150_000;
  return {
    method: "kernel-shap",
    rows,
    background,
    predictions,
    samples: subsets,
    seconds,
    measured: false,
    text: `Kernel SHAP asks the network for ${count(predictions)} predictions (${rows.toLocaleString()} rows × ${subsets.toLocaleString()} subsets of features × ${background} background rows), roughly ${describeDuration(seconds)}.`,
  };
}
