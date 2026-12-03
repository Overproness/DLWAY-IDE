// Tests that do not assume a normal distribution (Mann–Whitney, Wilcoxon, Kruskal–Wallis, Kolmogorov–Smirnov, Shapiro–Wilk), tests of counts and proportions (Fisher's exact test,
// McNemar, the proportion z-tests), the corrections for running many tests at once, sample-size and power calculations, and the bootstrap. P-values follow scipy's conventions
// (stated at each function), so a result can be checked against it.
import { binomialCdf, binomialPmf, chiSquareRightTail, hypergeometricPmf, normalCdf, normalInverse, tCdf } from "./distributions";
import { normalInv } from "./special";
import { mean, percentileInc, sortedCopy, stdev, sum } from "./descriptive";
import { seededRandom } from "./optimize";

/** Midranks (ties share the average of the ranks they cover) and the sizes of the groups of ties. */
export function ranks(values: readonly number[]): { ranks: number[]; tieSizes: number[] } {
  const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length);
  const tieSizes: number[] = [];
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]] = rank;
    tieSizes.push(j - i + 1);
    i = j + 1;
  }
  return { ranks: out, tieSizes };
}

export interface RankTestResult {
  statistic: number;
  p: number;
  method: "exact" | "asymptotic";
  /** The z of the normal approximation, when it was used. */
  z?: number;
}

// ---- Mann–Whitney U ------------------------------------------------------------------------------------------------------------------------------------
/** The number of ways each U (0 … n1·n2) can arise from n1 and n2 observations with no ties. */
function mannWhitneyCounts(n1: number, n2: number): number[] {
  // counts[k] of subsets: the standard recurrence on (n1, n2) built up row by row
  const memo = new Map<string, number[]>();
  const f = (a: number, b: number): number[] => {
    if (a === 0 || b === 0) return [1];
    const key = `${a},${b}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const x = f(a - 1, b);
    const y = f(a, b - 1);
    const out = new Array<number>(a * b + 1).fill(0);
    // the largest value is from sample 1 (it beats all b of sample 2) or from sample 2
    x.forEach((c, k) => (out[k + b] += c));
    y.forEach((c, k) => (out[k] += c));
    memo.set(key, out);
    return out;
  };
  return f(n1, n2);
}

/** Two-sided Mann–Whitney U test, as scipy.stats.mannwhitneyu(alternative="two-sided"): exact for samples of 8 or fewer with no ties, otherwise the normal approximation with tie and continuity corrections. */
export function mannWhitney(a: readonly number[], b: readonly number[], method: "auto" | "exact" | "asymptotic" = "auto"): RankTestResult & { u1: number; u2: number } {
  const n1 = a.length;
  const n2 = b.length;
  const { ranks: r, tieSizes } = ranks([...a, ...b]);
  const r1 = sum(r.slice(0, n1));
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const u2 = n1 * n2 - u1;
  const hasTies = tieSizes.some((t) => t > 1);
  const exact = method === "exact" || (method === "auto" && n1 <= 8 && n2 <= 8 && !hasTies);
  const u = Math.max(u1, u2);
  if (exact) {
    if (hasTies) throw new Error("The exact Mann–Whitney test needs values with no ties.");
    const counts = mannWhitneyCounts(n1, n2);
    const total = counts.reduce((s, c) => s + c, 0);
    // P(U ≥ u) doubled, capped at 1
    let tail = 0;
    for (let k = Math.ceil(u); k < counts.length; k++) tail += counts[k];
    return { statistic: u1, u1, u2, p: Math.min(1, (2 * tail) / total), method: "exact" };
  }
  const n = n1 + n2;
  const tieTerm = sum(tieSizes.map((t) => t ** 3 - t)) / (n * (n - 1));
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm));
  const mu = (n1 * n2) / 2;
  // continuity correction of 0.5, as scipy's use_continuity
  const z = (u - mu - 0.5) / sigma;
  return { statistic: u1, u1, u2, z, p: Math.min(1, 2 * normalCdf(-Math.abs(z))), method: "asymptotic" };
}

// ---- Wilcoxon signed-rank ------------------------------------------------------------------------------------------------------------------------------
/** The number of subsets of {1…n} with each sum, for the exact signed-rank distribution. */
function signedRankCounts(n: number): number[] {
  const max = (n * (n + 1)) / 2;
  const counts = new Array<number>(max + 1).fill(0);
  counts[0] = 1;
  for (let k = 1; k <= n; k++) for (let s = max; s >= k; s--) counts[s] += counts[s - k];
  return counts;
}

/** Wilcoxon signed-rank test of paired differences (or one sample against 0), zeros dropped ("wilcox"), two-sided. Exact for 50 or fewer with no ties; else normal approximation without continuity correction (scipy's default). */
export function wilcoxonSignedRank(differences: readonly number[], method: "auto" | "exact" | "asymptotic" = "auto"): RankTestResult & { wPlus: number; wMinus: number; n: number } {
  const d = differences.filter((v) => v !== 0);
  const n = d.length;
  const { ranks: r, tieSizes } = ranks(d.map(Math.abs));
  const wPlus = sum(r.filter((_, i) => d[i] > 0));
  const wMinus = sum(r.filter((_, i) => d[i] < 0));
  const hasTies = tieSizes.some((t) => t > 1) || n !== differences.length;
  const exact = method === "exact" || (method === "auto" && n <= 50 && !hasTies);
  const w = Math.min(wPlus, wMinus);
  if (exact) {
    const counts = signedRankCounts(n);
    const total = 2 ** n;
    let lower = 0;
    for (let k = 0; k <= w; k++) lower += counts[k];
    return { statistic: w, p: Math.min(1, (2 * lower) / total), method: "exact", wPlus, wMinus, n };
  }
  const mu = (n * (n + 1)) / 4;
  const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - sum(tieSizes.map((t) => t ** 3 - t)) / 48);
  const z = (w - mu) / sigma;
  return { statistic: w, z, p: Math.min(1, 2 * normalCdf(-Math.abs(z))), method: "asymptotic", wPlus, wMinus, n };
}

// ---- Kruskal–Wallis ----------------------------------------------------------------------------------------------------------------------------------------
export function kruskalWallis(groups: readonly (readonly number[])[]): { h: number; df: number; p: number } {
  const all = groups.flatMap((g) => [...g]);
  const n = all.length;
  const { ranks: r, tieSizes } = ranks(all);
  let offset = 0;
  let h = 0;
  for (const g of groups) {
    const rs = sum(r.slice(offset, offset + g.length));
    h += (rs * rs) / g.length;
    offset += g.length;
  }
  h = (12 / (n * (n + 1))) * h - 3 * (n + 1);
  const correction = 1 - sum(tieSizes.map((t) => t ** 3 - t)) / (n ** 3 - n);
  const corrected = h / correction;
  const df = groups.length - 1;
  return { h: corrected, df, p: chiSquareRightTail(corrected, df) };
}

// ---- Kolmogorov–Smirnov ----------------------------------------------------------------------------------------------------------------------------------
/** The Kolmogorov distribution's upper tail: P(√n·D ≥ x). */
function kolmogorovTail(x: number): number {
  if (x <= 0) return 1;
  if (x < 0.2) return 1;
  let s = 0;
  for (let k = 1; k <= 100; k++) {
    const term = 2 * (k % 2 === 1 ? 1 : -1) * Math.exp(-2 * k * k * x * x);
    s += term;
    if (Math.abs(term) < 1e-16) break;
  }
  return Math.min(1, Math.max(0, s));
}

/** P(D ≥ d) for two samples of m and n with no ties, exactly: the share of the equally likely orderings whose empirical distributions come as far apart as d (lattice paths that leave the band). */
function ksExactTail(m: number, n: number, d: number): number {
  const inside = (i: number, j: number): boolean => Math.abs(i / m - j / n) < d - 1e-12;
  // v[i][j]: the probability that the path to (i, j) has stayed inside the band, the path being a uniformly random ordering
  let previous = new Array<number>(n + 1).fill(0);
  for (let i = 0; i <= m; i++) {
    const row = new Array<number>(n + 1).fill(0);
    for (let j = 0; j <= n; j++) {
      if (!inside(i, j)) continue;
      if (i === 0 && j === 0) row[j] = 1;
      else row[j] = ((i > 0 ? previous[j] * i : 0) + (j > 0 ? row[j - 1] * j : 0)) / (i + j);
    }
    previous = row;
  }
  return Math.min(1, Math.max(0, 1 - previous[n]));
}

/** Two-sample KS test: D is the largest gap between the two empirical distributions. The p-value is exact when the samples are small (m·n ≤ 10 000) and there are no ties, and the asymptotic one otherwise. */
export function ksTwoSample(a: readonly number[], b: readonly number[]): { d: number; p: number; method: "exact" | "asymptotic" } {
  const xs = sortedCopy(a);
  const ys = sortedCopy(b);
  const all = [...new Set([...xs, ...ys])].sort((p, q) => p - q);
  let d = 0;
  let i = 0;
  let j = 0;
  for (const v of all) {
    while (i < xs.length && xs[i] <= v) i++;
    while (j < ys.length && ys[j] <= v) j++;
    d = Math.max(d, Math.abs(i / xs.length - j / ys.length));
  }
  const tied = all.length < xs.length + ys.length;
  if (!tied && xs.length * ys.length <= 10_000) return { d, p: ksExactTail(xs.length, ys.length, d), method: "exact" };
  const en = Math.sqrt((xs.length * ys.length) / (xs.length + ys.length));
  return { d, p: kolmogorovTail(en * d), method: "asymptotic" };
}

/** One-sample KS test against a distribution given by its CDF. */
export function ksOneSample(a: readonly number[], cdf: (x: number) => number): { d: number; p: number } {
  const xs = sortedCopy(a);
  const n = xs.length;
  let d = 0;
  xs.forEach((v, i) => {
    const f = cdf(v);
    d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f));
  });
  const en = Math.sqrt(n);
  return { d, p: kolmogorovTail((en + 0.12 + 0.11 / en) * d) };
}

// ---- Shapiro–Wilk (Royston's AS R94) --------------------------------------------------------------------------------------------------------------------------
const poly = (cc: readonly number[], x: number): number => cc.reduce((s, c, j) => s + c * x ** j, 0);

export function shapiroWilk(values: readonly number[]): { w: number; p: number } {
  const x = sortedCopy(values);
  const n = x.length;
  if (n < 3) throw new Error("The Shapiro–Wilk test needs at least 3 values.");
  if (n > 5000) throw new Error("The Shapiro–Wilk test is defined up to 5000 values.");
  const range = x[n - 1] - x[0];
  if (range < 1e-19) throw new Error("Every value is the same, so there is nothing to test.");
  const nn2 = Math.floor(n / 2);
  const a = new Array<number>(nn2 + 1).fill(0);
  if (n === 3) a[1] = Math.SQRT1_2;
  else {
    const an25 = n + 0.25;
    const m = [0, ...Array.from({ length: nn2 }, (_, i) => normalInv((i + 1 - 0.375) / an25))];
    const summ2 = 2 * sum(m.slice(1).map((v) => v * v));
    const ssumm2 = Math.sqrt(summ2);
    const rsn = 1 / Math.sqrt(n);
    const a1 = poly([0, 0.221157, -0.147981, -2.07119, 4.434685, -2.706056], rsn) - m[1] / ssumm2;
    let i1: number;
    let fac: number;
    if (n > 5) {
      i1 = 3;
      const a2 = -m[2] / ssumm2 + poly([0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633], rsn);
      fac = Math.sqrt((summ2 - 2 * m[1] ** 2 - 2 * m[2] ** 2) / (1 - 2 * a1 ** 2 - 2 * a2 ** 2));
      a[2] = a2;
    } else {
      i1 = 2;
      fac = Math.sqrt((summ2 - 2 * m[1] ** 2) / (1 - 2 * a1 ** 2));
    }
    a[1] = a1;
    for (let i = i1; i <= nn2; i++) a[i] = -m[i] / fac;
  }
  const coefficient = (i: number): number => (i < nn2 ? -a[i + 1] : n % 2 === 1 && i === nn2 ? 0 : a[n - i]);
  const m0 = mean(x);
  const ss = sum(x.map((v) => (v - m0) ** 2));
  let num = 0;
  for (let i = 0; i < n; i++) num += coefficient(i) * x[i];
  const w = Math.min(1, (num * num) / ss);
  let p: number;
  if (n === 3) p = Math.max(0, (6 / Math.PI) * (Math.asin(Math.sqrt(w)) - Math.PI / 3));
  else {
    const y = Math.log(1 - w);
    const xx = Math.log(n);
    let mu: number;
    let sigma: number;
    if (n <= 11) {
      const gamma = poly([-2.273, 0.459], n);
      if (y >= gamma) return { w, p: 1e-99 };
      const yy = -Math.log(gamma - y);
      mu = poly([0.544, -0.39978, 0.025054, -6.714e-4], n);
      sigma = Math.exp(poly([1.3822, -0.77857, 0.062767, -0.0020322], n));
      p = 1 - normalCdf((yy - mu) / sigma);
      return { w, p };
    }
    mu = poly([-1.5861, -0.31082, -0.083751, 0.0038915], xx);
    sigma = Math.exp(poly([-0.4803, -0.082676, 0.0030302], xx));
    p = 1 - normalCdf((y - mu) / sigma);
  }
  return { w, p };
}

// ---- counts and proportions ------------------------------------------------------------------------------------------------------------------------------
/** Fisher's exact test of a 2 × 2 table [[a, b], [c, d]], two-sided: the probability of every table as unlikely as this one or less. The odds ratio is the sample one, ad / bc. */
export function fisherExact(table: readonly [readonly [number, number], readonly [number, number]]): { p: number; oddsRatio: number; pLess: number; pGreater: number } {
  const [[a, b], [c, d]] = table;
  const row1 = a + b;
  const col1 = a + c;
  const n = a + b + c + d;
  const low = Math.max(0, col1 - (n - row1));
  const high = Math.min(row1, col1);
  const prob = (k: number): number => hypergeometricPmf(k, row1, col1, n);
  const observed = prob(a);
  let p = 0;
  for (let k = low; k <= high; k++) if (prob(k) <= observed * (1 + 1e-7)) p += prob(k);
  let pLess = 0;
  let pGreater = 0;
  for (let k = low; k <= high; k++) {
    if (k <= a) pLess += prob(k);
    if (k >= a) pGreater += prob(k);
  }
  return { p: Math.min(1, p), oddsRatio: b * c === 0 ? (a * d === 0 ? Number.NaN : Infinity) : (a * d) / (b * c), pLess: Math.min(1, pLess), pGreater: Math.min(1, pGreater) };
}

/** McNemar's test of paired yes/no results: b and c are the pairs that changed each way. With the continuity correction (the usual), or the exact binomial test. */
export function mcnemar(b: number, c: number, exact = false): { statistic: number; p: number } {
  const n = b + c;
  if (n === 0) return { statistic: 0, p: 1 };
  if (exact) return { statistic: Math.min(b, c), p: Math.min(1, 2 * binomialCdf(Math.min(b, c), n, 0.5)) };
  const statistic = (Math.abs(b - c) - 1) ** 2 / n;
  return { statistic, p: chiSquareRightTail(statistic, 1) };
}

/** z-test of a proportion against p0 (one sample) or of two proportions (pooled). */
export function proportionZTest(successes: number, n: number, p0: number): { z: number; p: number; estimate: number };
export function proportionZTest(successes: number, n: number, p0: undefined, successes2: number, n2: number): { z: number; p: number; estimate: number; difference: number };
export function proportionZTest(successes: number, n: number, p0?: number, successes2?: number, n2?: number): { z: number; p: number; estimate: number; difference?: number } {
  const p1 = successes / n;
  if (successes2 !== undefined && n2 !== undefined) {
    const p2 = successes2 / n2;
    const pooled = (successes + successes2) / (n + n2);
    const z = (p1 - p2) / Math.sqrt(pooled * (1 - pooled) * (1 / n + 1 / n2));
    return { z, p: 2 * normalCdf(-Math.abs(z)), estimate: p1, difference: p1 - p2 };
  }
  const z = (p1 - (p0 as number)) / Math.sqrt(((p0 as number) * (1 - (p0 as number))) / n);
  return { z, p: 2 * normalCdf(-Math.abs(z)), estimate: p1 };
}

/** Wilson score interval for a proportion. */
export function wilsonInterval(successes: number, n: number, confidence = 0.95): [number, number] {
  const z = -normalInv((1 - confidence) / 2);
  const p = successes / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z / (1 + (z * z) / n)) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [centre - half, centre + half];
}

// ---- many tests at once ------------------------------------------------------------------------------------------------------------------------------------
export type Correction = "bonferroni" | "holm" | "benjamini-hochberg" | "benjamini-yekutieli";

/** The p-values adjusted for the number of tests, in the order given. */
export function adjustPValues(p: readonly number[], method: Correction): number[] {
  const m = p.length;
  const order = p.map((_, i) => i).sort((a, b) => p[a] - p[b]);
  const out = new Array<number>(m);
  if (method === "bonferroni") return p.map((v) => Math.min(1, v * m));
  if (method === "holm") {
    let running = 0;
    order.forEach((idx, rank) => {
      running = Math.max(running, (m - rank) * p[idx]);
      out[idx] = Math.min(1, running);
    });
    return out;
  }
  const c = method === "benjamini-yekutieli" ? sum(Array.from({ length: m }, (_, i) => 1 / (i + 1))) : 1;
  let running = 1;
  for (let rank = m - 1; rank >= 0; rank--) {
    const idx = order[rank];
    running = Math.min(running, (c * m * p[idx]) / (rank + 1));
    out[idx] = Math.min(1, running);
  }
  return out;
}

// ---- sample size and power ------------------------------------------------------------------------------------------------------------------------------
const zOf = (p: number): number => normalInv(p);

/** The number in each group to detect a difference `delta` between two means with standard deviation `sd`, two-sided. */
export function sampleSizeTwoMeans(delta: number, sd: number, alpha = 0.05, power = 0.8): number {
  const n = (2 * ((zOf(1 - alpha / 2) + zOf(power)) * sd) ** 2) / delta ** 2;
  return Math.ceil(n);
}
/** The number in each group to tell two proportions apart, two-sided. */
export function sampleSizeTwoProportions(p1: number, p2: number, alpha = 0.05, power = 0.8): number {
  const pbar = (p1 + p2) / 2;
  const n = ((zOf(1 - alpha / 2) * Math.sqrt(2 * pbar * (1 - pbar)) + zOf(power) * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2) / (p1 - p2) ** 2;
  return Math.ceil(n);
}
/** The smallest difference of means detectable with n in each group (the minimum detectable effect). */
export function minimumDetectableEffect(nPerGroup: number, sd: number, alpha = 0.05, power = 0.8): number {
  return (zOf(1 - alpha / 2) + zOf(power)) * sd * Math.sqrt(2 / nPerGroup);
}
/** The power of a two-sided two-sample z-approximation for a difference of means. */
export function powerTwoMeans(delta: number, sd: number, nPerGroup: number, alpha = 0.05): number {
  const shift = Math.abs(delta) / (sd * Math.sqrt(2 / nPerGroup));
  const z = zOf(1 - alpha / 2);
  return normalCdf(shift - z) + normalCdf(-shift - z);
}

// ---- bootstrap -------------------------------------------------------------------------------------------------------------------------------------------------
export interface BootstrapResult {
  estimate: number;
  low: number;
  high: number;
  standardError: number;
  replicates: number[];
}
/** A bootstrap confidence interval for any statistic of a sample (the percentile method, or the bias-corrected one), repeatable with a seed. */
export function bootstrapCI(data: readonly number[], statistic: (sample: number[]) => number, options: { resamples?: number; confidence?: number; seed?: number; method?: "percentile" | "basic" } = {}): BootstrapResult {
  const resamples = options.resamples ?? 2000;
  const confidence = options.confidence ?? 0.95;
  const rand = seededRandom(options.seed ?? 1);
  const n = data.length;
  const replicates: number[] = [];
  for (let b = 0; b < resamples; b++) replicates.push(statistic(Array.from({ length: n }, () => data[Math.floor(rand() * n)])));
  const sorted = sortedCopy(replicates);
  const estimate = statistic([...data]);
  const lowQ = percentileInc(sorted, (1 - confidence) / 2);
  const highQ = percentileInc(sorted, 1 - (1 - confidence) / 2);
  const [low, high] = options.method === "basic" ? [2 * estimate - highQ, 2 * estimate - lowQ] : [lowQ, highQ];
  return { estimate, low, high, standardError: stdev(replicates), replicates };
}

export { binomialPmf, normalInverse, tCdf };
