// The numbers behind the Explain tab's plots, kept apart from the drawing so they can be tested: which features matter most, where each dot of the
// beeswarm sits and what colour it is, and the steps of one row's waterfall.

import { meanAbsShap, type ExplainedRow, type ShapExplanation } from "./types";

/** Features from most to least important (mean absolute SHAP value), with their position in the explanation. */
export function rankFeatures(explanation: Pick<ShapExplanation, "features" | "rows">): { feature: string; index: number; impact: number }[] {
  return meanAbsShap(explanation)
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.impact - a.impact || a.index - b.index);
}

/** Each value of a column as 0 to 1 for colouring: low to high, with the extreme 2% on each side clipped so one outlier does not wash out the rest.
 *  null for a value that is not a number. */
export function colourScale(values: readonly (number | string | null)[]): (number | null)[] {
  const numbers = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (numbers.length === 0) return values.map(() => null);
  const at = (q: number): number => numbers[Math.min(numbers.length - 1, Math.max(0, Math.round(q * (numbers.length - 1))))];
  const lo = at(0.02);
  const hi = at(0.98);
  return values.map((v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    if (hi === lo) return numbers[0] === numbers[numbers.length - 1] ? 0.5 : v > lo ? 1 : 0;
    return Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  });
}

export interface BeeswarmDot {
  row: number;
  /** The SHAP value: where the dot sits along the axis. */
  shap: number;
  /** -0.5 to 0.5: where it sits across the lane, spread so dots with similar values do not hide each other. Always the same for the same row. */
  jitter: number;
  /** 0 (low) to 1 (high) for the feature's value; null when the value is not a number. */
  colour: number | null;
}

/** One lane of the beeswarm: a dot per explained row. The jitter is a fixed function of the row, so the picture does not shake when redrawn. */
export function beeswarmLane(explanation: Pick<ShapExplanation, "rows">, featureIndex: number): BeeswarmDot[] {
  const colours = colourScale(explanation.rows.map((r) => r.values[featureIndex]));
  return explanation.rows.map((row, i) => ({
    row: i,
    shap: row.shap[featureIndex],
    // A van der Corput-style sequence: evenly spread, no randomness.
    jitter: radicalInverse(i + 1) - 0.5,
    colour: colours[i],
  }));
}

function radicalInverse(n: number): number {
  let result = 0;
  let f = 0.5;
  for (let i = n; i > 0; i = Math.floor(i / 2)) {
    result += f * (i % 2);
    f /= 2;
  }
  return result;
}

export interface WaterfallStep {
  label: string;
  /** What the feature added (negative: took away). */
  delta: number;
  /** The running total before and after this step. */
  from: number;
  to: number;
  /** The row's value of the feature, for the label. */
  value?: number | string | null;
}

/** One row's journey from the base value to the prediction: the `limit` features with the largest effect, then the rest as one step. */
export function waterfallSteps(row: ExplainedRow, features: readonly string[], base: number, limit = 9): WaterfallStep[] {
  const order = row.shap.map((delta, index) => ({ delta, index })).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const shown = order.slice(0, limit);
  const rest = order.slice(limit);
  const steps: WaterfallStep[] = [];
  let total = base;
  for (const { delta, index } of shown) {
    steps.push({ label: features[index], delta, from: total, to: total + delta, value: row.values[index] });
    total += delta;
  }
  if (rest.length > 0) {
    const delta = rest.reduce((s, r) => s + r.delta, 0);
    steps.push({ label: `${rest.length} other feature${rest.length === 1 ? "" : "s"}`, delta, from: total, to: total + delta });
  }
  return steps;
}

/** Axis ticks that land on round numbers: about `count` of them between `min` and `max`. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const span = max - min;
  const rough = span / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? 10 * magnitude;
  // A hair of tolerance, because -0.3 / 0.1 is -2.9999999999999996 and the tick at -0.3 belongs on the axis.
  const first = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = first; t <= max + step * 1e-9; t += step) ticks.push(Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(12)));
  return ticks;
}

/** A SHAP value for display: four significant digits, no trailing noise. */
export function formatShap(value: number): string {
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(0);
  return Number(value.toPrecision(abs >= 1 ? 4 : 3)).toString();
}
