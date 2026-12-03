// The overview of an evaluation: headline numbers and a per-class table with the worst classes first. Every rate comes with the number of rows behind it
// and, for a recall, a Wilson interval; a class with fewer than `FEW_ROWS` rows says so, since its recall can move a great deal on a few rows.

import { classificationMetrics, regressionMetrics } from "../metrics";
import { cohenKappa, mape, matthews, specificityPerClass } from "../evaluation";
import { wilsonInterval } from "@/lib/stats/nonparametric";
import type { RowPredictions } from "./types";

/** A class with fewer test rows than this is marked "few rows: wide interval". */
export const FEW_ROWS = 20;

export interface ClassOverview {
  index: number;
  label: string;
  /** Rows whose true class this is. */
  support: number;
  /** Rows the model called this class. */
  predicted: number;
  precision: number;
  recall: number;
  f1: number;
  specificity: number | null;
  /** Wilson 95% interval of the recall, or null for a class with no rows. */
  recallInterval: [number, number] | null;
  fewRows: boolean;
}

export interface ClassificationOverview {
  kind: "classification";
  total: number;
  accuracy: number | null;
  accuracyInterval: [number, number] | null;
  macroF1: number;
  weightedF1: number;
  kappa: number | null;
  mcc: number | null;
  /** The worst classes (lowest F1) first; a class with no rows last. */
  classes: ClassOverview[];
  confusion: number[][];
}

export interface RegressionOverview {
  kind: "regression";
  total: number;
  mae: number | null;
  rmse: number | null;
  r2: number | null;
  /** Mean absolute percentage error (a fraction); rows whose true value is 0 are left out. */
  mape: number | null;
  /** Mean of predicted − actual: above 0 means the model tends to over-predict. */
  bias: number | null;
}

const interval = (hits: number, n: number): [number, number] | null => (n > 0 ? wilsonInterval(hits, n) : null);

export function classificationOverview(p: RowPredictions): ClassificationOverview {
  const metrics = classificationMetrics(p.actual, p.predicted, p.classes);
  const specificity = specificityPerClass(metrics.confusion);
  const predictedTotals = p.classes.map((_, c) => metrics.confusion.reduce((s, row) => s + row[c], 0));
  const classes: ClassOverview[] = metrics.perClass.map((row, index) => ({
    index,
    label: row.label,
    support: row.support,
    predicted: predictedTotals[index],
    precision: row.precision,
    recall: row.recall,
    f1: row.f1,
    specificity: specificity[index],
    recallInterval: interval(metrics.confusion[index][index], row.support),
    fewRows: row.support < FEW_ROWS,
  }));
  classes.sort((a, b) => (a.support === 0 ? 1 : 0) - (b.support === 0 ? 1 : 0) || a.f1 - b.f1 || b.support - a.support || a.index - b.index);
  const correct = metrics.confusion.reduce((s, row, c) => s + row[c], 0);
  return {
    kind: "classification",
    total: metrics.total,
    accuracy: metrics.accuracy,
    accuracyInterval: interval(correct, metrics.total),
    macroF1: metrics.macro.f1,
    weightedF1: metrics.weighted.f1,
    kappa: cohenKappa(metrics.confusion),
    mcc: matthews(metrics.confusion),
    classes,
    confusion: metrics.confusion,
  };
}

export function regressionOverview(p: RowPredictions): RegressionOverview {
  const metrics = regressionMetrics(p.actual, p.predicted);
  return {
    kind: "regression",
    total: metrics.total,
    mae: metrics.mae,
    rmse: metrics.rmse,
    r2: metrics.r2,
    mape: mape(p.actual, p.predicted),
    bias: p.actual.length === 0 ? null : p.predicted.reduce((s, v, i) => s + (v - p.actual[i]), 0) / p.actual.length,
  };
}
