// Two ways of explaining one row of a model that SHAP does not offer:
//   LIME             a local surrogate: draw many rows around this one, ask the model about each, and fit a small weighted linear model to the answers; its weights say which features moved the answer
//                    near this row, and its R² says how well a straight line describes the model there.
//   counterfactuals  "what would change this answer?": the smallest changes to the row, a few features at a time, that take the model's chance of the wanted class to the wanted level.
// Both work through a function that gives the chance of the class asked about for a batch of encoded rows (see ../classical/score.ts), so they apply to any saved classical model.

import type { EncodedCell } from "../classical/types";
import { seededRandom } from "../../stats/optimize";
import { normalInv } from "../../stats/special";

type Row = EncodedCell[];
export type Predict = (rows: Row[]) => number[];

export interface FeatureSummary {
  numeric: boolean;
  mean: number;
  sd: number;
  min: number;
  max: number;
  /** For a number: sorted values (a sample of them); for a category: its values, each as often as it occurs (a sample). */
  sample: (number | string)[];
  categories: string[];
}

/** What each feature looks like in the background rows. */
export function summarize(background: readonly Row[], numeric: readonly boolean[]): FeatureSummary[] {
  return numeric.map((isNumber, j) => {
    const values = background.map((r) => r[j]).filter((v): v is number | string => v !== null && v !== undefined);
    if (isNumber) {
      const xs = (values as number[]).filter((v) => Number.isFinite(v));
      const n = xs.length || 1;
      const mean = xs.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, n - 1)) || 1;
      const sorted = [...xs].sort((a, b) => a - b);
      return { numeric: true, mean, sd, min: sorted[0] ?? 0, max: sorted[sorted.length - 1] ?? 0, sample: sorted, categories: [] };
    }
    const names = values.map(String);
    return { numeric: false, mean: 0, sd: 1, min: 0, max: 0, sample: names, categories: [...new Set(names)].sort() };
  });
}

const gaussian = (rand: () => number): number => normalInv(Math.min(Math.max(rand(), 1e-12), 1 - 1e-12));

// ---- LIME -------------------------------------------------------------------------------------------------------------------------------

export interface LimeOptions {
  samples?: number;
  seed?: number;
  /** The width of the kernel that makes nearby draws count more (default 0.75 × √features, as the lime package). */
  kernelWidth?: number;
}

export interface LimeWeight {
  feature: number;
  /** The surrogate's weight: the change in the model's answer for one standard deviation of the feature (a number), or for the feature taking this row's value (a category). */
  weight: number;
}

export interface LimeResult {
  /** What the model says for this row. */
  prediction: number;
  /** What the surrogate says for this row (close to it when the surrogate is good). */
  surrogate: number;
  intercept: number;
  weights: LimeWeight[];
  /** The weighted R² of the surrogate on the draws: 1 means the model is a straight line around this row. */
  r2: number;
  samples: number;
}

/** Weighted ridge regression with an intercept (penalty 1 on the coefficients, as the lime package). */
function weightedRidge(x: number[][], y: number[], w: number[], alpha = 1): { intercept: number; coefficients: number[]; r2: number } {
  const n = x.length;
  const p = x[0]?.length ?? 0;
  const total = w.reduce((a, b) => a + b, 0) || 1;
  const mx = Array.from({ length: p }, (_, j) => x.reduce((s, r, i) => s + w[i] * r[j], 0) / total);
  const my = y.reduce((s, v, i) => s + w[i] * v, 0) / total;
  const A = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => x.reduce((s, r, i) => s + w[i] * (r[a] - mx[a]) * (r[b] - mx[b]), 0) + (a === b ? alpha : 0)));
  const bvec = Array.from({ length: p }, (_, a) => x.reduce((s, r, i) => s + w[i] * (r[a] - mx[a]) * (y[i] - my), 0));
  // Gaussian elimination with partial pivoting.
  const M = A.map((row, i) => [...row, bvec[i]]);
  for (let c = 0; c < p; c++) {
    let pivot = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
    [M[c], M[pivot]] = [M[pivot], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < p; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= p; k++) M[r][k] -= f * M[c][k];
    }
  }
  const coefficients = M.map((row, i) => row[p] / (row[i] || 1e-12));
  const intercept = my - coefficients.reduce((s, c, j) => s + c * mx[j], 0);
  const fitted = x.map((r) => intercept + r.reduce((s, v, j) => s + coefficients[j] * v, 0));
  const ssRes = y.reduce((s, v, i) => s + w[i] * (v - fitted[i]) ** 2, 0);
  const ssTot = y.reduce((s, v, i) => s + w[i] * (v - my) ** 2, 0);
  void n;
  return { intercept, coefficients, r2: ssTot > 0 ? 1 - ssRes / ssTot : 1 };
}

export function lime(predict: Predict, row: Row, summaries: readonly FeatureSummary[], options: LimeOptions = {}): LimeResult {
  const samples = Math.max(50, Math.trunc(options.samples ?? 1000));
  const rand = seededRandom(options.seed ?? 1);
  const p = summaries.length;
  const kernelWidth = options.kernelWidth ?? 0.75 * Math.sqrt(p);
  // The draws: a number is drawn from the background's own normal curve, a category from the background's own shares; the first draw is the row itself.
  const draws: Row[] = [row];
  for (let s = 1; s < samples; s++) {
    draws.push(
      summaries.map((f) => {
        if (f.numeric) return f.mean + gaussian(rand) * f.sd;
        return f.sample.length === 0 ? null : (f.sample[Math.min(f.sample.length - 1, Math.floor(rand() * f.sample.length))] as string);
      }),
    );
  }
  const answers = predict(draws);
  // The surrogate's inputs: a number in standard deviations from the background mean, a category as 1 when it is the row's own and 0 when not.
  const encoded = draws.map((d) => d.map((v, j) => (summaries[j].numeric ? ((v === null ? summaries[j].mean : (v as number)) - summaries[j].mean) / summaries[j].sd : v === row[j] ? 1 : 0)));
  const own = encoded[0];
  const distance = encoded.map((e) => Math.sqrt(e.reduce((s, v, j) => s + (summaries[j].numeric ? (v - own[j]) ** 2 : v === own[j] ? 0 : 1), 0)));
  const weights = distance.map((d) => Math.sqrt(Math.exp(-(d * d) / (kernelWidth * kernelWidth))));
  const fit = weightedRidge(encoded, answers, weights);
  return {
    prediction: answers[0],
    surrogate: fit.intercept + own.reduce((s, v, j) => s + fit.coefficients[j] * v, 0),
    intercept: fit.intercept,
    weights: fit.coefficients.map((weight, feature) => ({ feature, weight })),
    r2: fit.r2,
    samples,
  };
}

// ---- counterfactuals --------------------------------------------------------------------------------------------------------------------

export interface CounterfactualChange {
  feature: number;
  from: EncodedCell;
  to: number | string;
}

export interface Counterfactual {
  changes: CounterfactualChange[];
  row: Row;
  /** The model's chance of the wanted class for the changed row. */
  probability: number;
  /** How far the changed row is from the original: each changed number counts as its change over the feature's range, each changed category as 1. */
  distance: number;
}

export interface CounterfactualOptions {
  /** The chance of the wanted class to reach (default 0.5). */
  threshold?: number;
  /** The most features that may change at once (default 3). */
  maxChanges?: number;
  /** How many different answers to return (default 3). */
  count?: number;
  /** The features that may change (default: all of them). */
  mutable?: readonly number[];
}

/** The values a feature may be changed to: 21 spread through the background's numbers, or each category. */
function candidatesOf(f: FeatureSummary): (number | string)[] {
  if (!f.numeric) return f.categories;
  const values = f.sample as number[];
  if (values.length === 0) return [];
  const picks = Array.from({ length: 21 }, (_, i) => values[Math.min(values.length - 1, Math.round((i / 20) * (values.length - 1)))]);
  return [...new Set(picks)];
}

export function counterfactuals(predict: Predict, row: Row, summaries: readonly FeatureSummary[], options: CounterfactualOptions = {}): { original: number; found: Counterfactual[] } {
  const threshold = options.threshold ?? 0.5;
  const maxChanges = Math.max(1, Math.trunc(options.maxChanges ?? 3));
  const count = Math.max(1, Math.trunc(options.count ?? 3));
  const mutable = options.mutable ?? summaries.map((_, j) => j);
  const original = predict([row])[0];
  const cands = summaries.map(candidatesOf);
  const withValue = (r: Row, j: number, v: number | string): Row => r.map((x, k) => (k === j ? v : x));
  const range = (j: number): number => (summaries[j].numeric ? summaries[j].max - summaries[j].min || 1 : 1);
  const distanceOf = (changes: readonly CounterfactualChange[]): number => changes.reduce((s, c) => s + (summaries[c.feature].numeric ? Math.abs((c.to as number) - ((c.from as number | null) ?? summaries[c.feature].mean)) / range(c.feature) : 1), 0);

  /** Every single change from `base`, with the chance it gives. */
  const singles = (base: Row, free: readonly number[]): { feature: number; to: number | string; p: number }[] => {
    const trials: { feature: number; to: number | string }[] = [];
    for (const j of free) for (const v of cands[j]) if (v !== base[j]) trials.push({ feature: j, to: v });
    if (trials.length === 0) return [];
    const answers = predict(trials.map((t) => withValue(base, t.feature, t.to)));
    return trials.map((t, i) => ({ ...t, p: answers[i] }));
  };

  const results: Counterfactual[] = [];
  const keyOf = (c: readonly CounterfactualChange[]): string => c.map((x) => `${x.feature}=${x.to}`).sort().join("|");
  const seen = new Set<string>();
  const record = (changes: CounterfactualChange[], rowNow: Row, p: number): void => {
    // Drop any change that is not needed: put it back and see whether the answer still reaches the level.
    let kept = changes;
    let current = rowNow;
    for (const c of changes) {
      if (kept.length === 1) break;
      const without = kept.filter((x) => x !== c);
      const trial = current.map((v, k) => (k === c.feature ? c.from : v));
      if (predict([trial])[0] >= threshold) {
        kept = without;
        current = trial;
      }
    }
    const key = keyOf(kept);
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ changes: kept, row: current, probability: predict([current])[0] >= threshold ? predict([current])[0] : p, distance: distanceOf(kept) });
  };

  if (original >= threshold) return { original, found: [] };
  // Start a greedy climb from each of the best first changes, so the answers differ.
  const first = singles(row, mutable).sort((a, b) => b.p - a.p);
  const starts: typeof first = [];
  const startFeatures = new Set<number>();
  for (const s of first) {
    if (startFeatures.has(s.feature)) continue;
    startFeatures.add(s.feature);
    starts.push(s);
    if (starts.length >= Math.max(count * 2, 6)) break;
  }
  for (const start of starts) {
    let current = withValue(row, start.feature, start.to);
    let p = start.p;
    const changes: CounterfactualChange[] = [{ feature: start.feature, from: row[start.feature], to: start.to }];
    const used = new Set([start.feature]);
    while (p < threshold && changes.length < maxChanges) {
      const free = mutable.filter((j) => !used.has(j));
      const best = singles(current, free).sort((a, b) => b.p - a.p)[0];
      if (!best || best.p <= p) break;
      changes.push({ feature: best.feature, from: current[best.feature], to: best.to });
      used.add(best.feature);
      current = withValue(current, best.feature, best.to);
      p = best.p;
    }
    if (p >= threshold) record(changes, current, p);
  }
  results.sort((a, b) => a.changes.length - b.changes.length || a.distance - b.distance);
  return { original, found: results.slice(0, count) };
}
