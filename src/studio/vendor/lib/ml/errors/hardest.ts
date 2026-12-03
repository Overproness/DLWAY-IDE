// The hardest rows: where the model was wrong and sure of itself, where it was right by a hair, and where it lost the most. For a regression model, the
// largest residuals, absolute and relative. Each list is the top `limit` (50 by default) and each entry says which row of the predictions it is, so the
// caller can fetch its values, picture or text by key.

import { confidenceOf, isWrong, marginOf, type RowPredictions } from "./types";

export interface HardRow {
  /** Index into the predictions' parallel arrays. */
  at: number;
  key: number | string;
  /** Class index (classification) or value (regression). */
  actual: number;
  predicted: number;
  /** Probability of the predicted class (classification). */
  confidence: number | null;
  /** Probability of the predicted class minus the runner-up's (classification). */
  margin: number | null;
  /** Cross-entropy of the true class (classification) or squared error (regression). */
  loss: number;
  /** predicted − actual (regression). */
  residual: number | null;
  /** |residual| / |actual| (regression, actual ≠ 0). */
  relativeError: number | null;
}

const LOG_FLOOR = 1e-15;

function describe(p: RowPredictions, i: number): HardRow {
  const classification = p.task === "classification";
  const trueProbability = classification ? (p.scores?.[i]?.[p.actual[i]] ?? null) : null;
  const residual = classification ? null : p.predicted[i] - p.actual[i];
  return {
    at: i,
    key: p.keys[i],
    actual: p.actual[i],
    predicted: p.predicted[i],
    confidence: classification ? confidenceOf(p, i) : null,
    margin: classification ? marginOf(p, i) : null,
    loss: classification ? (trueProbability === null ? Number.NaN : -Math.log(Math.max(LOG_FLOOR, Math.min(1, trueProbability)))) : (residual as number) ** 2,
    residual,
    relativeError: residual !== null && p.actual[i] !== 0 ? Math.abs(residual) / Math.abs(p.actual[i]) : null,
  };
}

function top(p: RowPredictions, candidates: number[], value: (row: HardRow) => number, direction: 1 | -1, limit: number): HardRow[] {
  const rows = candidates.map((i) => describe(p, i)).filter((row) => Number.isFinite(value(row)));
  rows.sort((a, b) => direction * (value(b) - value(a)) || a.at - b.at);
  return rows.slice(0, limit);
}

const indexes = (p: RowPredictions, keep: (i: number) => boolean): number[] => {
  const out: number[] = [];
  for (let i = 0; i < p.actual.length; i++) if (keep(i)) out.push(i);
  return out;
};

/** Rows the model got wrong, by how sure it was of its (wrong) answer, most sure first. Needs scores. */
export function confidentMistakes(p: RowPredictions, limit = 50): HardRow[] {
  if (p.task !== "classification") return [];
  return top(p, indexes(p, (i) => isWrong(p, i)), (r) => r.confidence ?? Number.NaN, 1, limit);
}

/** Rows the model got right, by the smallest margin over the runner-up: answers that could easily have gone the other way. Needs scores. */
export function uncertainRights(p: RowPredictions, limit = 50): HardRow[] {
  if (p.task !== "classification") return [];
  return top(p, indexes(p, (i) => !isWrong(p, i)), (r) => r.margin ?? Number.NaN, -1, limit);
}

/** Rows with the largest loss: cross-entropy for a classifier, squared error for a regression model. */
export function highestLoss(p: RowPredictions, limit = 50): HardRow[] {
  return top(p, indexes(p, () => true), (r) => r.loss, 1, limit);
}

/** Regression: the largest residuals, in absolute terms or relative to the true value (rows whose true value is 0 have no relative error). */
export function largestResiduals(p: RowPredictions, mode: "absolute" | "relative" = "absolute", limit = 50): HardRow[] {
  if (p.task !== "regression") return [];
  return top(p, indexes(p, () => true), (r) => (mode === "absolute" ? Math.abs(r.residual ?? Number.NaN) : (r.relativeError ?? Number.NaN)), 1, limit);
}
