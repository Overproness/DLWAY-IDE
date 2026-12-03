// Evaluation metrics for the pipeline's Evaluate step — pure functions over already-decoded
// predictions, so they run (and are tested) without TF.js. Conventions follow scikit-learn:
// precision/recall/F1 are 0 (not NaN) for a class with no predictions or no support, and R² is
// undefined (null) for a constant target.

export interface ClassMetricRow {
  label: string;
  precision: number;
  recall: number;
  f1: number;
  /** Rows whose actual class is this one. */
  support: number;
}

export interface ClassAverages {
  precision: number;
  recall: number;
  f1: number;
}

export interface ClassificationMetrics {
  kind: "classification";
  /** Rows scored. */
  total: number;
  accuracy: number | null;
  perClass: ClassMetricRow[];
  /** Unweighted mean over the classes that appear in the actuals or the predictions. */
  macro: ClassAverages;
  /** Mean weighted by each class's support. */
  weighted: ClassAverages;
  /** `confusion[actual][predicted]`, in `perClass` order. */
  confusion: number[][];
}

export interface RegressionMetrics {
  kind: "regression";
  total: number;
  mae: number | null;
  mse: number | null;
  rmse: number | null;
  /** null when the target is constant (or there are fewer than two rows): R² is undefined then. */
  r2: number | null;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function f1Of(precision: number, recall: number): number {
  return precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
}

/** `actual` and `predicted` are class indexes into `classNames`. Every index must be in range. */
export function classificationMetrics(actual: number[], predicted: number[], classNames: string[]): ClassificationMetrics {
  if (actual.length !== predicted.length) throw new Error("classificationMetrics: actual and predicted differ in length.");
  const k = classNames.length;
  const confusion = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i];
    const p = predicted[i];
    if (!(a >= 0 && a < k && p >= 0 && p < k)) throw new Error(`classificationMetrics: class index out of range at row ${i}.`);
    confusion[a][p]++;
  }
  return classificationMetricsFromConfusion(confusion, classNames);
}

/** The same metrics from a finished confusion matrix — `confusion[actual][predicted]`, in `classNames` order — for
 *  a model that reports its matrix rather than its predictions. */
export function classificationMetricsFromConfusion(confusion: number[][], classNames: string[]): ClassificationMetrics {
  const k = classNames.length;
  if (confusion.length !== k || confusion.some((row) => row.length !== k)) throw new Error("classificationMetricsFromConfusion: the matrix must be square, one row and column per class.");
  if (confusion.some((row) => row.some((n) => !Number.isFinite(n) || n < 0))) throw new Error("classificationMetricsFromConfusion: counts must be non-negative numbers.");
  const total = confusion.reduce((sum, row) => sum + row.reduce((s, n) => s + n, 0), 0);
  const correct = confusion.reduce((sum, row, c) => sum + row[c], 0);

  const perClass: ClassMetricRow[] = classNames.map((label, c) => {
    const support = confusion[c].reduce((sum, n) => sum + n, 0);
    const predictedCount = confusion.reduce((sum, row) => sum + row[c], 0);
    const precision = ratio(confusion[c][c], predictedCount);
    const recall = ratio(confusion[c][c], support);
    return { label, precision, recall, f1: f1Of(precision, recall), support };
  });

  const predictedTotals = classNames.map((_, c) => confusion.reduce((sum, row) => sum + row[c], 0));
  const present = perClass.filter((row, c) => row.support > 0 || predictedTotals[c] > 0);
  const mean = (pick: (row: ClassMetricRow) => number): number => ratio(present.reduce((sum, row) => sum + pick(row), 0), present.length);
  const totalSupport = perClass.reduce((sum, row) => sum + row.support, 0);
  const weightedMean = (pick: (row: ClassMetricRow) => number): number => ratio(perClass.reduce((sum, row) => sum + pick(row) * row.support, 0), totalSupport);

  return {
    kind: "classification",
    total,
    accuracy: total === 0 ? null : correct / total,
    perClass,
    macro: { precision: mean((r) => r.precision), recall: mean((r) => r.recall), f1: mean((r) => r.f1) },
    weighted: { precision: weightedMean((r) => r.precision), recall: weightedMean((r) => r.recall), f1: weightedMean((r) => r.f1) },
    confusion,
  };
}

export function regressionMetrics(actual: number[], predicted: number[]): RegressionMetrics {
  if (actual.length !== predicted.length) throw new Error("regressionMetrics: actual and predicted differ in length.");
  const n = actual.length;
  if (n === 0) return { kind: "regression", total: 0, mae: null, mse: null, rmse: null, r2: null };

  let absSum = 0;
  let squaredSum = 0;
  let actualSum = 0;
  for (let i = 0; i < n; i++) {
    const error = predicted[i] - actual[i];
    absSum += Math.abs(error);
    squaredSum += error * error;
    actualSum += actual[i];
  }
  const actualMean = actualSum / n;
  let totalVariance = 0;
  for (let i = 0; i < n; i++) totalVariance += (actual[i] - actualMean) ** 2;

  const mse = squaredSum / n;
  return {
    kind: "regression",
    total: n,
    mae: absSum / n,
    mse,
    rmse: Math.sqrt(mse),
    r2: n < 2 || totalVariance === 0 ? null : 1 - squaredSum / totalVariance,
  };
}
