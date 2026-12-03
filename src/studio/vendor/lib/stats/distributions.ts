// The distributions a spreadsheet's statistical functions ask about, as plain functions: density or mass, cumulative probability and the inverse. Parameters are written the
// way Excel writes them (a gamma distribution's `beta` is its scale, a lognormal's mean and deviation are those of the logarithm), so a formula's arguments pass straight through.
import { betaI, erf, gammaP, gammaQ, invertIncreasing, lchoose, lgamma, normalCdf, normalInv, normalPdf } from "./special";

// ---- normal ----------------------------------------------------------------------------------------------------------------------------
export const normalDist = (x: number, mean: number, sd: number, cumulative: boolean): number => (cumulative ? normalCdf((x - mean) / sd) : normalPdf((x - mean) / sd) / sd);
export const normalInverse = (p: number, mean: number, sd: number): number => mean + sd * normalInv(p);

// ---- Student's t -------------------------------------------------------------------------------------------------------------------------
export function tCdf(t: number, df: number): number {
  if (t === 0) return 0.5;
  const x = df / (df + t * t);
  const tail = 0.5 * betaI(x, df / 2, 0.5);
  return t > 0 ? 1 - tail : tail;
}
export function tPdf(t: number, df: number): number {
  return Math.exp(lgamma((df + 1) / 2) - lgamma(df / 2)) / Math.sqrt(df * Math.PI) * (1 + (t * t) / df) ** (-(df + 1) / 2);
}
export const tTwoTail = (t: number, df: number): number => 2 * tCdf(-Math.abs(t), df);
export const tRightTail = (t: number, df: number): number => 1 - tCdf(t, df);
export function tInverse(p: number, df: number): number {
  if (p <= 0 || p >= 1) return Number.NaN;
  if (p === 0.5) return 0;
  return invertIncreasing((x) => tCdf(x, df), p, -10, 10);
}
/** The positive t that leaves `p` of the probability in both tails together. */
export const tInverseTwoTail = (p: number, df: number): number => (p <= 0 || p > 1 ? Number.NaN : -tInverse(p / 2, df));

// ---- chi-square ------------------------------------------------------------------------------------------------------------------------
export const chiSquareCdf = (x: number, df: number): number => (x <= 0 ? 0 : gammaP(df / 2, x / 2));
export const chiSquareRightTail = (x: number, df: number): number => (x <= 0 ? 1 : gammaQ(df / 2, x / 2));
export function chiSquarePdf(x: number, df: number): number {
  if (x < 0) return 0;
  if (x === 0) return df === 2 ? 0.5 : df < 2 ? Infinity : 0;
  return Math.exp((df / 2 - 1) * Math.log(x) - x / 2 - (df / 2) * Math.LN2 - lgamma(df / 2));
}
export const chiSquareInverse = (p: number, df: number): number => (p <= 0 || p >= 1 ? Number.NaN : invertIncreasing((x) => chiSquareCdf(x, df), p, 0, Math.max(10, df * 4)));
export const chiSquareInverseRightTail = (p: number, df: number): number => chiSquareInverse(1 - p, df);

// ---- F ---------------------------------------------------------------------------------------------------------------------------------
export const fCdf = (x: number, d1: number, d2: number): number => (x <= 0 ? 0 : betaI((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2));
export const fRightTail = (x: number, d1: number, d2: number): number => (x <= 0 ? 1 : betaI(d2 / (d2 + d1 * x), d2 / 2, d1 / 2));
export function fPdf(x: number, d1: number, d2: number): number {
  if (x < 0) return 0;
  if (x === 0) return d1 === 2 ? 1 : d1 < 2 ? Infinity : 0;
  return Math.exp(0.5 * (d1 * Math.log(d1 * x) + d2 * Math.log(d2) - (d1 + d2) * Math.log(d1 * x + d2)) - Math.log(x) - (lgamma(d1 / 2) + lgamma(d2 / 2) - lgamma((d1 + d2) / 2)));
}
export const fInverse = (p: number, d1: number, d2: number): number => (p <= 0 || p >= 1 ? Number.NaN : invertIncreasing((x) => fCdf(x, d1, d2), p, 0, 10));
export const fInverseRightTail = (p: number, d1: number, d2: number): number => fInverse(1 - p, d1, d2);

// ---- gamma, exponential, beta, Weibull, lognormal ------------------------------------------------------------------------------------------
export const gammaCdf = (x: number, alpha: number, beta: number): number => (x <= 0 ? 0 : gammaP(alpha, x / beta));
export function gammaPdf(x: number, alpha: number, beta: number): number {
  if (x < 0) return 0;
  if (x === 0) return alpha === 1 ? 1 / beta : alpha < 1 ? Infinity : 0;
  return Math.exp((alpha - 1) * Math.log(x) - x / beta - alpha * Math.log(beta) - lgamma(alpha));
}
export const gammaInverse = (p: number, alpha: number, beta: number): number => (p <= 0 || p >= 1 ? Number.NaN : invertIncreasing((x) => gammaCdf(x, alpha, beta), p, 0, Math.max(10, alpha * beta * 4)));

export const exponentialCdf = (x: number, lambda: number): number => (x < 0 ? 0 : 1 - Math.exp(-lambda * x));
export const exponentialPdf = (x: number, lambda: number): number => (x < 0 ? 0 : lambda * Math.exp(-lambda * x));

export function betaCdf(x: number, alpha: number, beta: number, a = 0, b = 1): number {
  return betaI((x - a) / (b - a), alpha, beta);
}
export function betaPdf(x: number, alpha: number, beta: number, a = 0, b = 1): number {
  const u = (x - a) / (b - a);
  if (u < 0 || u > 1) return 0;
  return Math.exp((alpha - 1) * Math.log(u) + (beta - 1) * Math.log(1 - u) + lgamma(alpha + beta) - lgamma(alpha) - lgamma(beta)) / (b - a);
}
export const betaInverse = (p: number, alpha: number, beta: number, a = 0, b = 1): number => (p <= 0 || p >= 1 ? Number.NaN : a + (b - a) * invertIncreasing((x) => betaI(x, alpha, beta), p, 0, 1));

export const weibullCdf = (x: number, alpha: number, beta: number): number => (x <= 0 ? 0 : 1 - Math.exp(-((x / beta) ** alpha)));
export const weibullPdf = (x: number, alpha: number, beta: number): number => (x < 0 ? 0 : (alpha / beta) * (x / beta) ** (alpha - 1) * Math.exp(-((x / beta) ** alpha)));

export const lognormalCdf = (x: number, mean: number, sd: number): number => (x <= 0 ? 0 : normalCdf((Math.log(x) - mean) / sd));
export const lognormalPdf = (x: number, mean: number, sd: number): number => (x <= 0 ? 0 : normalPdf((Math.log(x) - mean) / sd) / (x * sd));
export const lognormalInverse = (p: number, mean: number, sd: number): number => Math.exp(mean + sd * normalInv(p));

// ---- discrete ----------------------------------------------------------------------------------------------------------------------------
export function binomialPmf(k: number, n: number, p: number): number {
  if (k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(lchoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}
export function binomialCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  return betaI(1 - p, n - k, k + 1);
}
/** The smallest k whose cumulative probability reaches `alpha` (BINOM.INV). */
export function binomialInverse(n: number, p: number, alpha: number): number {
  for (let k = 0; k <= n; k++) if (binomialCdf(k, n, p) >= alpha) return k;
  return n;
}
export const poissonPmf = (k: number, lambda: number): number => (k < 0 ? 0 : Math.exp(k * Math.log(lambda) - lambda - lgamma(k + 1)));
export const poissonCdf = (k: number, lambda: number): number => (k < 0 ? 0 : gammaQ(k + 1, lambda));
export function hypergeometricPmf(k: number, sample: number, successes: number, population: number): number {
  if (k < Math.max(0, sample - (population - successes)) || k > Math.min(sample, successes)) return 0;
  return Math.exp(lchoose(successes, k) + lchoose(population - successes, sample - k) - lchoose(population, sample));
}
export function hypergeometricCdf(k: number, sample: number, successes: number, population: number): number {
  let sum = 0;
  for (let i = Math.max(0, sample - (population - successes)); i <= Math.min(Math.floor(k), sample, successes); i++) sum += hypergeometricPmf(i, sample, successes, population);
  return Math.min(1, sum);
}
export const negativeBinomialPmf = (failures: number, successes: number, p: number): number => (failures < 0 ? 0 : Math.exp(lchoose(failures + successes - 1, failures) + successes * Math.log(p) + failures * Math.log(1 - p)));
export const negativeBinomialCdf = (failures: number, successes: number, p: number): number => (failures < 0 ? 0 : betaI(p, successes, failures + 1));

// ---- confidence intervals ------------------------------------------------------------------------------------------------------------------
/** The half-width of a normal confidence interval for a mean (CONFIDENCE.NORM). */
export const confidenceNormal = (alpha: number, sd: number, n: number): number => (-normalInv(alpha / 2) * sd) / Math.sqrt(n);
/** The half-width of a t confidence interval for a mean (CONFIDENCE.T). */
export const confidenceT = (alpha: number, sd: number, n: number): number => (tInverseTwoTail(alpha, n - 1) * sd) / Math.sqrt(n);

export { erf, normalCdf, normalInv, normalPdf };
