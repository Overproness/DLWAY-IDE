// Descriptive statistics of a list of numbers, defined the way Excel defines them (the sample forms by default, QUARTILE.INC and .EXC, PERCENTRANK truncated, RANK.AVG). Every
// function takes plain numbers with the empty cells already left out. A function that is undefined for its input (a variance of one number) gives NaN rather than 0, so the caller
// can turn it into an empty cell.

export const sum = (xs: readonly number[]): number => xs.reduce((s, v) => s + v, 0);
export const mean = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : sum(xs) / xs.length);

const squares = (xs: readonly number[], about: number): number => xs.reduce((s, v) => s + (v - about) ** 2, 0);
export const variance = (xs: readonly number[], population = false): number => {
  const n = xs.length;
  if (n === 0 || (!population && n < 2)) return Number.NaN;
  return squares(xs, mean(xs)) / (population ? n : n - 1);
};
export const stdev = (xs: readonly number[], population = false): number => Math.sqrt(variance(xs, population));
export const standardError = (xs: readonly number[]): number => stdev(xs) / Math.sqrt(xs.length);

export const sortedCopy = (xs: readonly number[]): number[] => [...xs].sort((a, b) => a - b);

/** The value `p` of the way through the sorted numbers, interpolating (PERCENTILE.INC, QUARTILE.INC). */
export function percentileInc(sorted: readonly number[], p: number): number {
  if (sorted.length === 0 || p < 0 || p > 1) return Number.NaN;
  const position = p * (sorted.length - 1);
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/** PERCENTILE.EXC / QUARTILE.EXC: the position is p(n+1), so p must lie between 1/(n+1) and n/(n+1). */
export function percentileExc(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0 || p < 1 / (n + 1) - 1e-12 || p > n / (n + 1) + 1e-12) return Number.NaN;
  const position = p * (n + 1) - 1;
  const low = Math.max(0, Math.floor(position));
  const high = Math.min(n - 1, Math.ceil(position));
  return sorted[low] + (sorted[high] - sorted[low]) * (position - Math.floor(position));
}

export const quartileInc = (sorted: readonly number[], q: number): number => (Number.isInteger(q) && q >= 0 && q <= 4 ? percentileInc(sorted, q / 4) : Number.NaN);
export const quartileExc = (sorted: readonly number[], q: number): number => (Number.isInteger(q) && q >= 1 && q <= 3 ? percentileExc(sorted, q / 4) : Number.NaN);

/** The k-th largest (LARGE) or smallest (SMALL) number; k counts from 1. */
export function kth(xs: readonly number[], k: number, largest: boolean): number {
  if (!Number.isInteger(k) || k < 1 || k > xs.length) return Number.NaN;
  const sorted = sortedCopy(xs);
  return largest ? sorted[sorted.length - k] : sorted[k - 1];
}

/** PERCENTRANK.INC and .EXC: where a value stands among the numbers, between them when it falls between two, cut (not rounded) to `digits` significant digits as Excel does. */
export function percentRank(xs: readonly number[], x: number, exclusive = false, digits = 3): number {
  const sorted = sortedCopy(xs);
  const n = sorted.length;
  if (n === 0 || x < sorted[0] || x > sorted[n - 1]) return Number.NaN;
  let rank: number;
  const first = sorted.indexOf(x);
  if (first >= 0) rank = first;
  else {
    let i = 0;
    while (sorted[i + 1] < x) i++;
    rank = i + (x - sorted[i]) / (sorted[i + 1] - sorted[i]);
  }
  const value = exclusive ? (rank + 1) / (n + 1) : rank / (n - 1);
  const scale = 10 ** digits;
  return Math.floor(value * scale + 1e-9) / scale;
}

/** RANK.EQ: 1 + how many numbers are above (descending, the default) or below (ascending). Equal numbers share the best rank. */
export function rankEq(xs: readonly number[], x: number, ascending = false): number {
  return 1 + xs.filter((v) => (ascending ? v < x : v > x)).length;
}
/** RANK.AVG: equal numbers share the average of the ranks they would take. */
export function rankAvg(xs: readonly number[], x: number, ascending = false): number {
  const ties = xs.filter((v) => v === x).length;
  return rankEq(xs, x, ascending) + (ties - 1) / 2;
}

export const geometricMean = (xs: readonly number[]): number => (xs.length === 0 || xs.some((v) => v <= 0) ? Number.NaN : Math.exp(sum(xs.map(Math.log)) / xs.length));
export const harmonicMean = (xs: readonly number[]): number => (xs.length === 0 || xs.some((v) => v <= 0) ? Number.NaN : xs.length / sum(xs.map((v) => 1 / v)));

/** TRIMMEAN: the mean without the lowest and highest `fraction` of the numbers, half of that fraction from each end (rounded down to a whole number of numbers). */
export function trimmedMean(xs: readonly number[], fraction: number): number {
  if (xs.length === 0 || fraction < 0 || fraction >= 1) return Number.NaN;
  const each = Math.floor((xs.length * fraction) / 2);
  const sorted = sortedCopy(xs);
  return mean(sorted.slice(each, sorted.length - each));
}

export const averageDeviation = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : sum(xs.map((v) => Math.abs(v - mean(xs)))) / xs.length);
export const sumOfSquaredDeviations = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : squares(xs, mean(xs)));
export const sumOfSquares = (xs: readonly number[]): number => xs.reduce((s, v) => s + v * v, 0);

/** SKEW: the sample skewness, corrected for bias. */
export function skewness(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 3) return Number.NaN;
  const s = stdev(xs);
  if (s === 0) return Number.NaN;
  const m = mean(xs);
  return (n / ((n - 1) * (n - 2))) * sum(xs.map((v) => ((v - m) / s) ** 3));
}
/** SKEW.P: the skewness of a whole population. */
export function skewnessPopulation(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 1) return Number.NaN;
  const s = stdev(xs, true);
  if (s === 0) return Number.NaN;
  const m = mean(xs);
  return sum(xs.map((v) => ((v - m) / s) ** 3)) / n;
}
/** KURT: the excess kurtosis of a sample, corrected for bias. */
export function kurtosis(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 4) return Number.NaN;
  const s = stdev(xs);
  if (s === 0) return Number.NaN;
  const m = mean(xs);
  return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * sum(xs.map((v) => ((v - m) / s) ** 4)) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
}

/** MODE.SNGL: the number that occurs most often; of several that tie, the one met first. */
export function modeFirst(xs: readonly number[]): number {
  if (xs.length === 0) return Number.NaN;
  const counts = new Map<number, number>();
  for (const v of xs) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = Number.NaN;
  let bestCount = 1;
  for (const v of xs) {
    const c = counts.get(v)!;
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

export interface Pairs {
  x: number[];
  y: number[];
}
/** The rows where both cells hold a number. */
export function pairsOf(ys: readonly (number | null)[], xs: readonly (number | null)[]): Pairs {
  const out: Pairs = { x: [], y: [] };
  const n = Math.min(ys.length, xs.length);
  for (let i = 0; i < n; i++) {
    const a = xs[i];
    const b = ys[i];
    if (a !== null && b !== null) {
      out.x.push(a);
      out.y.push(b);
    }
  }
  return out;
}

export function covariance(p: Pairs, population = false): number {
  const n = p.x.length;
  if (n === 0 || (!population && n < 2)) return Number.NaN;
  const mx = mean(p.x);
  const my = mean(p.y);
  return sum(p.x.map((x, i) => (x - mx) * (p.y[i] - my))) / (population ? n : n - 1);
}
export function pearson(p: Pairs): number {
  if (p.x.length < 2) return Number.NaN;
  const sx = stdev(p.x);
  const sy = stdev(p.y);
  return sx === 0 || sy === 0 ? Number.NaN : covariance(p) / (sx * sy);
}
export const rSquared = (p: Pairs): number => pearson(p) ** 2;
export function slope(p: Pairs): number {
  const sxx = sumOfSquaredDeviations(p.x);
  return p.x.length < 2 || sxx === 0 ? Number.NaN : (covariance(p) * (p.x.length - 1)) / sxx;
}
export const intercept = (p: Pairs): number => mean(p.y) - slope(p) * mean(p.x);
/** STEYX: the standard error of the predicted y for each x. */
export function standardErrorOfEstimate(p: Pairs): number {
  const n = p.x.length;
  if (n < 3) return Number.NaN;
  const b = slope(p);
  const a = intercept(p);
  return Math.sqrt(sum(p.x.map((x, i) => (p.y[i] - (a + b * x)) ** 2)) / (n - 2));
}
export const forecastLinear = (x: number, p: Pairs): number => intercept(p) + slope(p) * x;

/** STANDARDIZE: how many deviations a value is from a mean. */
export const standardize = (x: number, mean_: number, sd: number): number => (sd <= 0 ? Number.NaN : (x - mean_) / sd);
