// The error analysis of one evaluation: everything the Errors view shows that can be worked out without opening the model again. Pure: predictions in
// (and, for slices, the features of the same rows), a plain JSON-safe record out, so it can be computed in a worker and kept with the evaluation.
//
// Failure clusters are separate (clusters.ts): they need an embedding of each row, which only the model can give.

import { classificationOverview, regressionOverview, type ClassificationOverview, type RegressionOverview } from "./overview";
import { confusionPairs, symmetricPairs, type ConfusableBoundary, type ConfusionPair } from "./confusion";
import { confidentMistakes, highestLoss, largestResiduals, uncertainRights, type HardRow } from "./hardest";
import { classCalibration, thresholdExplorer, topLabelCalibration, type CalibrationResult, type ThresholdExplorer } from "./calibration";
import { findFailureSlices, type SliceOptions, type SliceSearch } from "./slices";
import { errorByDecile, residualSpread, type ErrorByRange, type SpreadReading } from "./regression";
import { stratifiedSample } from "./rowPredictions";
import type { FeatureColumn, RowPredictions } from "./types";

export const ERROR_ANALYSIS_VERSION = 1;

export interface ErrorAnalysis {
  version: typeof ERROR_ANALYSIS_VERSION;
  task: RowPredictions["task"];
  rows: { analysed: number; evaluated: number; sampled: boolean };
  overview: ClassificationOverview | RegressionOverview;
  confusion: { pairs: ConfusionPair[]; boundaries: ConfusableBoundary[] } | null;
  hardest: {
    /** Classification. */
    confidentMistakes: HardRow[];
    uncertainRights: HardRow[];
    /** Regression. */
    largestResiduals: HardRow[];
    largestRelative: HardRow[];
    highestLoss: HardRow[];
  };
  calibration: { topLabel: CalibrationResult | null; positive: CalibrationResult | null } | null;
  threshold: ThresholdExplorer | null;
  /** Null when no features were given to look through. */
  slices: SliceSearch | null;
  /** Whether the slices looked through sensitive columns (lib/ml/errors/sensitive.ts): "none" when there were none. Absent on analyses made before this was recorded. */
  sensitiveSlices?: "included" | "left-out" | "none";
  regression: { byDecile: ErrorByRange[]; spread: SpreadReading | null } | null;
}

export interface AnalyseOptions {
  slices?: SliceOptions;
  /** How many rows each hardest list keeps. Default 50. */
  listLimit?: number;
  /** Rows the slice search looks through at most; a larger evaluation is sampled (stratified by right and wrong, seeded) so it stays quick. Default 50,000. */
  sliceRows?: number;
  /** For two classes: which class the threshold explorer and the positive-class curve are about (default the second, as the model's single sigmoid output is). */
  positiveIndex?: number;
}

/** The light analysis: overview, confusion pairs, hardest rows, calibration, threshold explorer and failure slices. `features` are the model's input
 *  columns for the same rows, in the same order, when the slices are wanted. */
export function analyseErrors(p: RowPredictions, features: readonly FeatureColumn[] = [], options: AnalyseOptions = {}): ErrorAnalysis {
  const limit = options.listLimit ?? 50;
  const classification = p.task === "classification";
  const overview = classification ? classificationOverview(p) : regressionOverview(p);
  const positiveIndex = options.positiveIndex ?? 1;
  const usable = features.filter((f) => f.values.length === p.actual.length);
  let slices: SliceSearch | null = null;
  if (usable.length > 0) {
    const errorOf = (i: number): number => (classification ? (p.actual[i] === p.predicted[i] ? 0 : 1) : Math.abs(p.predicted[i] - p.actual[i]));
    const all = Array.from({ length: p.actual.length }, (_, i) => i);
    const cap = options.sliceRows ?? 50_000;
    const chosen = all.length > cap ? stratifiedSample(classification ? all.map(errorOf) : all.map((i) => (errorOf(i) > 0 ? 1 : 0)), cap) : all;
    const sampled = chosen.length < all.length;
    slices = findFailureSlices(
      chosen.map(errorOf),
      sampled ? usable.map((f) => ({ ...f, values: chosen.map((i) => f.values[i]) })) : usable,
      classification ? "error-rate" : "mean-absolute-residual",
      options.slices,
    );
    if (sampled) slices = { ...slices, sampledFrom: all.length };
  }
  return {
    version: ERROR_ANALYSIS_VERSION,
    task: p.task,
    rows: { analysed: p.keys.length, evaluated: p.rowsEvaluated, sampled: p.keys.length < p.rowsEvaluated },
    overview,
    confusion: classification ? { pairs: confusionPairs((overview as ClassificationOverview).confusion, p.classes), boundaries: symmetricPairs((overview as ClassificationOverview).confusion, p.classes) } : null,
    hardest: {
      confidentMistakes: confidentMistakes(p, limit),
      uncertainRights: uncertainRights(p, limit),
      largestResiduals: largestResiduals(p, "absolute", limit),
      largestRelative: largestResiduals(p, "relative", limit),
      highestLoss: highestLoss(p, limit),
    },
    calibration: classification && p.scores ? { topLabel: topLabelCalibration(p), positive: p.classes.length === 2 ? classCalibration(p, positiveIndex, 10, "positive-class") : null } : null,
    threshold: classification && p.classes.length === 2 ? thresholdExplorer(p, positiveIndex) : null,
    slices,
    regression: classification ? null : { byDecile: errorByDecile(p), spread: residualSpread(p) },
  };
}

/** What is worth a look, as short phrases for a badge on the run: "2 failure slices", "a confusable pair: Shirt ↔ T-shirt". Empty when nothing stands out. */
export function analysisHighlights(a: ErrorAnalysis): string[] {
  const out: string[] = [];
  const count = a.slices?.slices.length ?? 0;
  if (count > 0) out.push(`${count} failure slice${count === 1 ? "" : "s"}`);
  const boundary = a.confusion?.boundaries[0];
  if (boundary && boundary.shareOfBoth >= 0.05) out.push(`${boundary.a} ↔ ${boundary.b} mixed up ${boundary.total} times`);
  const topLabel = a.calibration?.topLabel;
  if (topLabel && topLabel.ece >= 0.05) out.push(`calibration error ${topLabel.ece.toFixed(2)}`);
  if (a.regression?.spread?.changes) out.push("errors change with the size of the prediction");
  return out;
}
