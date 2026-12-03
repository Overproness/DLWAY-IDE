// Error analysis for a regression model: residuals against the prediction and against each feature, error by range of the true value, and a plain
// reading of whether the errors grow with the size of the prediction (a Breusch–Pagan-style test on the model's own residuals).

import { chiSquareRightTail } from "@/lib/stats/distributions";
import { ols } from "@/lib/stats/regression";
import { makeRandom } from "../explain/random";
import type { FeatureColumn, RowPredictions } from "./types";

export interface ResidualPoint {
  /** Index into the predictions. */
  at: number;
  actual: number;
  predicted: number;
  /** predicted − actual. */
  residual: number;
}

/** Points for a residual plot: every row up to `maxPoints`, otherwise a seeded sample (the plot looks the same, the page stays light). */
export function residualPoints(p: RowPredictions, maxPoints = 2000, seed = 1): ResidualPoint[] {
  if (p.task !== "regression") return [];
  const n = p.actual.length;
  let chosen = Array.from({ length: n }, (_, i) => i);
  if (n > maxPoints) {
    const random = makeRandom(seed);
    for (let i = n - 1; i > n - 1 - maxPoints; i--) {
      const j = Math.floor(random() * (i + 1));
      [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
    }
    chosen = chosen.slice(n - maxPoints).sort((a, b) => a - b);
  }
  return chosen.map((at) => ({ at, actual: p.actual[at], predicted: p.predicted[at], residual: p.predicted[at] - p.actual[at] }));
}

export interface ErrorByRange {
  /** Range of the true value: low ≤ actual < high (the last range includes its top). */
  low: number;
  high: number;
  rows: number;
  meanAbsoluteError: number;
  /** Mean of predicted − actual in the range: below 0 means under-predicting there. */
  bias: number;
}

/** Error by tenth of the true value (deciles by rank): where on the range the model is worst. */
export function errorByDecile(p: RowPredictions, groups = 10): ErrorByRange[] {
  if (p.task !== "regression" || p.actual.length === 0) return [];
  const n = p.actual.length;
  const order = p.actual.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: ErrorByRange[] = [];
  for (let g = 0; g < groups; g++) {
    const slice = order.slice(Math.round((g * n) / groups), Math.round(((g + 1) * n) / groups));
    if (slice.length === 0) continue;
    let abs = 0;
    let bias = 0;
    for (const [, i] of slice) {
      const r = p.predicted[i] - p.actual[i];
      abs += Math.abs(r);
      bias += r;
    }
    out.push({ low: slice[0][0], high: slice[slice.length - 1][0], rows: slice.length, meanAbsoluteError: abs / slice.length, bias: bias / slice.length });
  }
  return out;
}

export interface SpreadReading {
  /** n·R² of the squared residuals regressed on the prediction. */
  statistic: number;
  p: number;
  /** How the squared residual changes per unit of prediction (its sign says whether errors grow or shrink). */
  slope: number;
  /** True when the spread of the errors changes with the prediction (p < 0.05). */
  changes: boolean;
  reading: string;
}

/** Do the errors get bigger (or smaller) as the prediction grows? A Lagrange-multiplier test on the model's residuals. Null when there is too little to test. */
export function residualSpread(p: RowPredictions): SpreadReading | null {
  if (p.task !== "regression" || p.actual.length < 30) return null;
  const squared = p.predicted.map((v, i) => (v - p.actual[i]) ** 2);
  try {
    const fit = ols(p.predicted.map((v) => [v]), squared);
    if (!Number.isFinite(fit.r2)) return null;
    const statistic = p.actual.length * fit.r2;
    const pValue = chiSquareRightTail(statistic, 1);
    const slope = fit.coefficients[1];
    const changes = pValue < 0.05;
    return {
      statistic,
      p: pValue,
      slope,
      changes,
      reading: !changes ? "The size of the errors does not change noticeably with the size of the prediction." : slope > 0 ? "The errors grow with the predicted value: the model is less exact for large predictions." : "The errors shrink as the predicted value grows: the model is less exact for small predictions.",
    };
  } catch {
    return null;
  }
}

export interface ResidualFeature {
  name: string;
  /** Correlation between the absolute residual and the feature. */
  association: number;
  points: { at: number; value: number; residual: number }[];
}

/** The numeric features whose size goes with the size of the error, strongest first, with points to plot residual against the feature. */
export function residualAgainstFeatures(p: RowPredictions, columns: readonly FeatureColumn[], top = 6, maxPoints = 1000): ResidualFeature[] {
  if (p.task !== "regression") return [];
  const abs = p.predicted.map((v, i) => Math.abs(v - p.actual[i]));
  const out: ResidualFeature[] = [];
  for (const column of columns) {
    if (column.kind !== "numeric" || column.values.length !== abs.length) continue;
    const xs: number[] = [];
    const ys: number[] = [];
    column.values.forEach((v, i) => {
      if (typeof v === "number" && Number.isFinite(v)) {
        xs.push(v);
        ys.push(abs[i]);
      }
    });
    if (xs.length < 10) continue;
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    xs.forEach((x, i) => {
      sxy += (x - mx) * (ys[i] - my);
      sxx += (x - mx) ** 2;
      syy += (ys[i] - my) ** 2;
    });
    if (!(sxx > 0 && syy > 0)) continue;
    const association = sxy / Math.sqrt(sxx * syy);
    const step = Math.max(1, Math.ceil(column.values.length / maxPoints));
    const points: ResidualFeature["points"] = [];
    for (let i = 0; i < column.values.length; i += step) {
      const v = column.values[i];
      if (typeof v === "number" && Number.isFinite(v)) points.push({ at: i, value: v, residual: p.predicted[i] - p.actual[i] });
    }
    out.push({ name: column.name, association, points });
  }
  out.sort((a, b) => Math.abs(b.association) - Math.abs(a.association) || (a.name < b.name ? -1 : 1));
  return out.slice(0, top);
}
