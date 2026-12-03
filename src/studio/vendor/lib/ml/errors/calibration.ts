// Calibration: when the model says 90%, is it right nine times in ten? Top-label reliability for any classifier (confidence against accuracy), the
// positive-class curve for a two-class one, per-class curves on request; expected calibration error, Brier score and log loss; and for two classes a
// threshold explorer (precision, recall, F1 and the counts at every cut-off, with the cut-off that is best for F1, Youden's J or a cost ratio).

import { bestThreshold, brierScore, calibrationCurve, confusionAt, type CalibrationBin, type ThresholdChoice, type ThresholdCriterion } from "../evaluation";
import { logLoss } from "../scoreMetrics";
import type { RowPredictions } from "./types";

export interface CalibrationResult {
  kind: "top-label" | "positive-class" | "class";
  /** The class a positive-class or per-class curve is about. */
  label: string | null;
  bins: CalibrationBin[];
  /** Expected calibration error: the mean gap between confidence and accuracy, weighted by rows per bin. */
  ece: number;
  /** Binary Brier score for a curve about one class; the multi-class form (summed over classes) for top-label. */
  brier: number | null;
  logLoss: number | null;
  rows: number;
  /** One plain sentence about what the curve shows. */
  reading: string;
}

/** Bins with fewer rows than this are too thin to call over- or under-confident. */
const THIN_BIN = 20;

/** A sentence about a reliability curve: where the model claims more (or less) than it delivers. */
export function describeCalibration(bins: readonly CalibrationBin[], ece: number): string {
  const solid = bins.filter((b) => b.rows >= THIN_BIN);
  const over = solid.filter((b) => b.predicted - b.observed > 0.05 && b.predicted >= 0.5);
  const under = solid.filter((b) => b.observed - b.predicted > 0.05 && b.predicted >= 0.5);
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  if (over.length > 0 && over.length >= under.length) {
    const worst = over.reduce((a, b) => (b.predicted - b.observed > a.predicted - a.observed ? b : a));
    const from = Math.min(...over.map((b) => b.predicted));
    return `Over-confident from about ${pct(from)}: when the model says ${pct(worst.predicted)} it is right ${pct(worst.observed)} of the time (calibration error ${ece.toFixed(3)}).`;
  }
  if (under.length > 0) {
    const worst = under.reduce((a, b) => (b.observed - b.predicted > a.observed - a.predicted ? b : a));
    return `Under-confident: when the model says ${pct(worst.predicted)} it is right ${pct(worst.observed)} of the time (calibration error ${ece.toFixed(3)}).`;
  }
  return solid.length === 0 ? "Too few rows in any confidence range to judge calibration." : `Well calibrated: confidence matches how often the model is right (calibration error ${ece.toFixed(3)}).`;
}

function multiclassBrier(p: RowPredictions): number | null {
  if (!p.scores || p.scores.length === 0) return null;
  let total = 0;
  p.scores.forEach((row, i) => {
    row.forEach((prob, c) => {
      total += (prob - (p.actual[i] === c ? 1 : 0)) ** 2;
    });
  });
  return total / p.scores.length;
}

/** Confidence against accuracy for the class the model called, for any classifier. */
export function topLabelCalibration(p: RowPredictions, bins = 10): CalibrationResult | null {
  if (p.task !== "classification" || !p.scores) return null;
  const confidence: number[] = [];
  const right: boolean[] = [];
  p.scores.forEach((row, i) => {
    const c = row[p.predicted[i]];
    if (!Number.isFinite(c)) return;
    confidence.push(c);
    right.push(p.actual[i] === p.predicted[i]);
  });
  if (confidence.length === 0) return null;
  const curve = calibrationCurve(confidence, right, bins);
  return { kind: "top-label", label: null, bins: curve.bins, ece: curve.expectedCalibrationError, brier: multiclassBrier(p), logLoss: logLoss(p.scores, p.actual), rows: confidence.length, reading: describeCalibration(curve.bins, curve.expectedCalibrationError) };
}

/** The reliability curve of one class against the rest: the probability the model gave that class against how often rows of it really were. */
export function classCalibration(p: RowPredictions, classIndex: number, bins = 10, kind: "positive-class" | "class" = "class"): CalibrationResult | null {
  if (p.task !== "classification" || !p.scores) return null;
  const probabilities = p.scores.map((row) => row[classIndex]).filter((v) => Number.isFinite(v));
  if (probabilities.length === 0) return null;
  const positive = p.actual.map((a) => a === classIndex);
  const curve = calibrationCurve(probabilities, positive, bins);
  return { kind, label: p.classes[classIndex] ?? null, bins: curve.bins, ece: curve.expectedCalibrationError, brier: brierScore(probabilities, positive), logLoss: logLoss(p.scores, p.actual), rows: probabilities.length, reading: describeCalibration(curve.bins, curve.expectedCalibrationError) };
}

/** One curve per class, for the per-class view on request. */
export function perClassCalibration(p: RowPredictions, bins = 10): CalibrationResult[] {
  return p.classes.map((_, c) => classCalibration(p, c, bins)).filter((r): r is CalibrationResult => r !== null);
}

// ---- the threshold explorer (two classes) ------------------------------------------------------------------------------------------------

export interface ThresholdPoint {
  threshold: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  specificity: number | null;
  f1: number | null;
  accuracy: number;
}

export interface ThresholdExplorer {
  positiveClass: string;
  positiveIndex: number;
  /** Cut-offs from 0 to 1, with the counts and rates at each. */
  points: ThresholdPoint[];
  /** The cut-off the model uses today (0.5). */
  current: ThresholdPoint;
  best: { f1: ThresholdChoice | null; youden: ThresholdChoice | null; accuracy: ThresholdChoice | null };
}

const divide = (a: number, b: number): number | null => (b === 0 ? null : a / b);

function pointAt(scores: readonly number[], positive: readonly boolean[], threshold: number): ThresholdPoint {
  const { tp, fp, tn, fn } = confusionAt(scores, positive, threshold);
  const precision = divide(tp, tp + fp);
  const recall = divide(tp, tp + fn);
  return {
    threshold,
    tp,
    fp,
    tn,
    fn,
    precision,
    recall,
    specificity: divide(tn, tn + fp),
    f1: precision === null || recall === null || precision + recall === 0 ? (tp + fp + fn === 0 ? null : 0) : (2 * precision * recall) / (precision + recall),
    accuracy: scores.length === 0 ? 0 : (tp + tn) / scores.length,
  };
}

/** The numbers behind a threshold slider for a two-class model. `positiveIndex` is the class the slider is about (default: the second class, as the model's single sigmoid output is). */
export function thresholdExplorer(p: RowPredictions, positiveIndex = 1, steps = 100): ThresholdExplorer | null {
  if (p.task !== "classification" || p.classes.length !== 2 || !p.scores || !(positiveIndex === 0 || positiveIndex === 1)) return null;
  const scores = p.scores.map((row) => row[positiveIndex]);
  const positive = p.actual.map((a) => a === positiveIndex);
  if (!positive.some(Boolean) || positive.every(Boolean)) return null;
  const points: ThresholdPoint[] = [];
  for (let s = 0; s <= steps; s++) points.push(pointAt(scores, positive, s / steps));
  return {
    positiveClass: p.classes[positiveIndex],
    positiveIndex,
    points,
    current: pointAt(scores, positive, 0.5),
    best: { f1: bestThreshold(scores, positive, "f1"), youden: bestThreshold(scores, positive, "youden"), accuracy: bestThreshold(scores, positive, "accuracy") },
  };
}

/** The cut-off with the lowest total cost when a false positive costs `falsePositive` and a false negative `falseNegative`. */
export function costThreshold(p: RowPredictions, positiveIndex: number, costs: { falsePositive: number; falseNegative: number }): ThresholdChoice | null {
  if (p.task !== "classification" || p.classes.length !== 2 || !p.scores) return null;
  const criterion: ThresholdCriterion = "cost";
  return bestThreshold(
    p.scores.map((row) => row[positiveIndex]),
    p.actual.map((a) => a === positiveIndex),
    criterion,
    costs,
  );
}
