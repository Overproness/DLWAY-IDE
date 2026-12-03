// What an explanation says, in plain data. SHAP values answer: for this row, how much did each feature push the prediction away from the average one?
// The values and the base value add up to the prediction: base + sum of a row's values = what the model gave that row, on the scale named in `target`.

export type ExplainMethod = "tree-shap" | "linear" | "naive-bayes" | "adaboost" | "kernel-shap" | "expected-gradients" | "python-shap";

/** What was explained, and the units it is in. */
export interface ExplainTarget {
  /** In words: "the chance of Yes", "the log-odds of Yes", "the predicted price". */
  label: string;
  /** probability: 0 to 1. log-odds: log(p / (1 - p)). vote: AdaBoost's weighted vote, positive for the second class. score: an SVM's distance from its boundary. value: a number. */
  scale: "probability" | "log-odds" | "vote" | "score" | "value";
  /** The class a classifier's number is about. */
  positiveClass?: string;
}

export interface ExplainedRow {
  /** The row's position in the rows explained. */
  index: number;
  /** Where the row sits among the rows it was drawn from (the test rows, say), so it can be found again. Absent in an explanation saved before this was recorded. */
  source?: number;
  /** The feature values, as the model read them (for the plots). */
  values: (number | string | null)[];
  /** One value per feature, in `features` order. */
  shap: number[];
  /** What the model gave this row on the scale above: base + the sum of `shap`. */
  prediction: number;
}

export interface ShapExplanation {
  method: ExplainMethod;
  /** True when the values are exactly the Shapley values of the model; false for an estimate (Kernel SHAP, expected gradients), which improves with more samples. */
  exact: boolean;
  target: ExplainTarget;
  features: string[];
  /** What the model gives when nothing is known about a row: the average prediction over the background rows. */
  baseValue: number;
  rows: ExplainedRow[];
  /** How the numbers were reached: the rows and background rows used, and for an estimate the number of samples. */
  settings: {
    rowsExplained: number;
    backgroundRows: number;
    /** The groups the background rows were drawn from by clustering the train rows (absent when every row was used). */
    backgroundClusters?: number;
    /** The Detail setting it was made with, so a row asked for later is compared against the same background rows. */
    preset?: ShapPreset;
    samples?: number;
    seed: number;
    /** Expected gradients: how far, on average, the estimate was from adding up before it was made to (smaller is better; more samples shrink it). */
    gap?: number;
    /** Something the person should know about how this was reached (a method that was swapped for another, and why). */
    note?: string;
  };
}

/** The mean absolute value of each feature's SHAP values: how much it matters on average. */
export function meanAbsShap(explanation: Pick<ShapExplanation, "features" | "rows">): { feature: string; impact: number }[] {
  const n = explanation.rows.length || 1;
  return explanation.features.map((feature, j) => ({ feature, impact: explanation.rows.reduce((s, r) => s + Math.abs(r.shap[j]), 0) / n }));
}

export interface PermutationResult {
  /** The score being protected: higher is better, so a drop is how much the feature mattered (for an error such as RMSE the rise is used). */
  metric: string;
  baseline: number;
  features: { feature: string; mean: number; std: number; runs: number[] }[];
  settings: { rows: number; repeats: number; seed: number };
}

/** Presets: how many rows are explained and how many background rows stand for the data. */
export const SHAP_PRESETS = {
  quick: { rows: 50, background: 20, label: "Quick" },
  standard: { rows: 200, background: 50, label: "Standard" },
  thorough: { rows: 1000, background: 100, label: "Thorough" },
} as const;
export type ShapPreset = keyof typeof SHAP_PRESETS;
