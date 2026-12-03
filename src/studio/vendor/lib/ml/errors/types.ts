// Shared shapes for error analysis (module M13). Everything under lib/ml/errors is a pure function over `RowPredictions`: what one evaluation of one
// partition predicted for each row, kept so the rows a model got wrong can be listed, grouped and opened (the evaluation record alone only has counts).

export type ErrorTask = "classification" | "regression";

/** What an evaluation predicted for each of the rows it scored. Arrays are parallel: index `i` is one row. */
export interface RowPredictions {
  task: ErrorTask;
  /** Class names, in the order `actual`, `predicted` and each row of `scores` index them. Empty for regression. */
  classes: string[];
  /** How a row is found again: its value in the dataset's id column, or its position in the dataset version the evaluation read. */
  keyKind: "position" | "id";
  /** One per row: the position (number) or the id (string) it came from. */
  keys: (number | string)[];
  /** Classification: the true class index. Regression: the true value. */
  actual: number[];
  /** Classification: the predicted class index. Regression: the predicted value. */
  predicted: number[];
  /** Classification only: one probability per class for each row (half precision when read back from a blob). */
  scores: number[][] | null;
  /** How many rows the evaluation scored. More than `keys.length` when a sample was kept. */
  rowsEvaluated: number;
}

/** Most rows an analysis keeps. An evaluation of more rows keeps a sample stratified by class (classification) or by decile of the actual value (regression). */
export const MAX_PREDICTION_ROWS = 200_000;

/** Features of the same rows, in the same order as the predictions, for the analyses that look at where a model errs (slices, clusters). */
export interface FeatureColumn {
  name: string;
  kind: "categorical" | "numeric";
  /** Null for a missing value. Categorical values are text, numeric ones numbers. */
  values: (string | number | null)[];
}

/** True for a row the model got wrong. For regression there is no right or wrong, so callers use the absolute residual instead. */
export function isWrong(p: RowPredictions, i: number): boolean {
  return p.task === "classification" && p.actual[i] !== p.predicted[i];
}

/** The probability the model gave the class it predicted for a row; null for regression or a row with no scores. */
export function confidenceOf(p: RowPredictions, i: number): number | null {
  const row = p.scores?.[i];
  if (!row) return null;
  const value = row[p.predicted[i]];
  return Number.isFinite(value) ? value : null;
}

/** The gap between the top two probabilities of a row (how sure the model was); null with fewer than two classes of scores. */
export function marginOf(p: RowPredictions, i: number): number | null {
  const row = p.scores?.[i];
  if (!row || row.length < 2) return null;
  let top = -Infinity;
  let second = -Infinity;
  for (const v of row) {
    if (v > top) {
      second = top;
      top = v;
    } else if (v > second) second = v;
  }
  return Number.isFinite(top - second) ? top - second : null;
}
