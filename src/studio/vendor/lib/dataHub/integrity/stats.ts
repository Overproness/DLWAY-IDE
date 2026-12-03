// The small numerics the checks share: ranks and AUC, correlation, quantile bins, the population stability index and a seeded sample. No dependency, no state.

import { mulberry32 } from "@/lib/repro/seed";

/** Average ranks (ties share the mean of their positions), 1-based. */
export function ranks(values: readonly number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const mean = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]] = mean;
    i = j + 1;
  }
  return out;
}

/** The area under the ROC curve of `scores` for the positive rows (the Mann-Whitney statistic). NaN when a class is empty. */
export function auc(scores: readonly number[], positive: readonly boolean[]): number {
  let p = 0;
  for (const flag of positive) if (flag) p++;
  const q = positive.length - p;
  if (p === 0 || q === 0) return Number.NaN;
  const r = ranks(scores);
  let sum = 0;
  positive.forEach((flag, i) => {
    if (flag) sum += r[i];
  });
  return (sum - (p * (p + 1)) / 2) / (p * q);
}

/** Pearson's r; 0 when either side does not vary. */
export function pearson(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  if (n < 3) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

/** The cut points of up to `bins` quantile bins of the values (distinct, ascending). */
export function quantileEdges(values: readonly number[], bins: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const edges: number[] = [];
  for (let b = 1; b < bins; b++) {
    const edge = sorted[Math.min(sorted.length - 1, Math.floor((b * sorted.length) / bins))];
    if (edges.length === 0 || edge > edges[edges.length - 1]) edges.push(edge);
  }
  return edges;
}

/** Which bin a value falls in, for the edges above. */
export function binOf(value: number, edges: readonly number[]): number {
  let lo = 0;
  let hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (value < edges[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The population stability index between two samples, on the quantile bins of the first. */
export function psi(reference: readonly number[], other: readonly number[], bins = 10): number {
  if (reference.length < 20 || other.length < 20) return 0;
  const edges = quantileEdges(reference, bins);
  const count = (values: readonly number[]) => {
    const c = new Array<number>(edges.length + 1).fill(0);
    for (const v of values) c[binOf(v, edges)]++;
    return c.map((n) => Math.max(n / values.length, 1e-4));
  };
  const a = count(reference);
  const b = count(other);
  let total = 0;
  for (let i = 0; i < a.length; i++) total += (b[i] - a[i]) * Math.log(b[i] / a[i]);
  return total;
}

/** The PSI above what two samples of the same distribution would show by chance alone, about (bins - 1)(1/n + 1/m). A value near 0 is no shift. */
export function psiAdjusted(reference: readonly number[], other: readonly number[], bins = 10): number {
  if (reference.length < 20 || other.length < 20) return 0;
  const edges = quantileEdges(reference, bins);
  return psi(reference, other, bins) - edges.length * (1 / reference.length + 1 / other.length);
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
}

/** At most `limit` of the items, chosen the same way every time. */
export function sampleOf<T>(items: readonly T[], limit: number, seed = 7): T[] {
  if (items.length <= limit) return [...items];
  const random = mulberry32(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > copy.length - 1 - limit; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(copy.length - limit);
}

export const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
export const percent = (value: number) => (value >= 0.1 ? `${Math.round(value * 100)}%` : `${(Math.round(value * 1000) / 10).toString()}%`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
