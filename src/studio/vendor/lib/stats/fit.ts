// Fitting a distribution to a column (maximum likelihood) and the quantile–quantile table that shows how well it fits. The candidates are the ones Excel add-ins and
// Tableau/Power BI extensions offer: normal, lognormal, exponential, gamma, Weibull and Poisson. Each is ranked by AIC (smaller is better) and its Kolmogorov–Smirnov distance.
import { lgamma } from "./special";
import { exponentialCdf, gammaCdf, gammaInverse, lognormalCdf, normalDist, normalInverse, poissonCdf, poissonPmf, weibullCdf } from "./distributions";
import { ksOneSample } from "./nonparametric";

export type DistributionName = "normal" | "lognormal" | "exponential" | "gamma" | "weibull" | "poisson";

export const DISTRIBUTIONS: { value: DistributionName; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "lognormal", label: "Lognormal" },
  { value: "exponential", label: "Exponential" },
  { value: "gamma", label: "Gamma" },
  { value: "weibull", label: "Weibull" },
  { value: "poisson", label: "Poisson" },
];

export interface DistributionFit {
  distribution: DistributionName;
  /** The fitted parameters by name (normal: mean, sd; gamma: shape, scale …). */
  parameters: Record<string, number>;
  logLikelihood: number;
  aic: number;
  bic: number;
  /** The largest gap between the data's cumulative share and the fitted curve. */
  ksDistance: number;
  ksP: number;
  n: number;
}

const mean = (xs: readonly number[]): number => xs.reduce((s, v) => s + v, 0) / xs.length;

/** ψ(x), the derivative of ln Γ: the recurrence up to 6, then the asymptotic series. */
function digamma(x: number): number {
  let r = 0;
  let v = x;
  while (v < 6) {
    r -= 1 / v;
    v += 1;
  }
  const f = 1 / (v * v);
  return r + Math.log(v) - 0.5 / v - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f / 132))));
}

/** ψ'(x). */
function trigamma(x: number): number {
  let r = 0;
  let v = x;
  while (v < 6) {
    r += 1 / (v * v);
    v += 1;
  }
  const f = 1 / (v * v);
  return r + 1 / v + f / 2 + (f / v) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f / 30)));
}

/** The Weibull shape k from the likelihood equation, by Newton's method from the moment start. */
function weibullShape(x: readonly number[]): number {
  const logs = x.map(Math.log);
  const meanLog = mean(logs);
  const sd = Math.sqrt(mean(logs.map((l) => (l - meanLog) ** 2)));
  let k = sd > 0 ? 1.2 / sd : 1;
  for (let i = 0; i < 100; i++) {
    const xk = x.map((v) => v ** k);
    const s0 = xk.reduce((a, b) => a + b, 0);
    const s1 = xk.reduce((a, b, j) => a + b * logs[j], 0);
    const s2 = xk.reduce((a, b, j) => a + b * logs[j] * logs[j], 0);
    const g = s1 / s0 - 1 / k - meanLog;
    const dg = (s2 * s0 - s1 * s1) / (s0 * s0) + 1 / (k * k);
    const next = k - g / dg;
    if (!Number.isFinite(next) || next <= 0) break;
    if (Math.abs(next - k) < 1e-10 * k) return next;
    k = next;
  }
  return k;
}

interface Candidate {
  /** Whether the data can come from the distribution at all. */
  fits: (x: readonly number[]) => string | null;
  fit: (x: readonly number[]) => Record<string, number>;
  logPdf: (x: number, p: Record<string, number>) => number;
  cdf: (x: number, p: Record<string, number>) => number;
  /** The value that has a share p of the distribution below it. */
  inverse: (p: number, params: Record<string, number>) => number;
}

const CANDIDATES: Record<DistributionName, Candidate> = {
  normal: {
    fits: (x) => (x.length < 2 ? "needs at least 2 values" : null),
    fit: (x) => {
      const m = mean(x);
      return { mean: m, sd: Math.sqrt(mean(x.map((v) => (v - m) ** 2))) };
    },
    logPdf: (v, p) => -Math.log(p.sd) - 0.5 * Math.log(2 * Math.PI) - 0.5 * ((v - p.mean) / p.sd) ** 2,
    cdf: (v, p) => normalDist(v, p.mean, p.sd, true),
    inverse: (q, p) => normalInverse(q, p.mean, p.sd),
  },
  lognormal: {
    fits: (x) => (x.some((v) => v <= 0) ? "needs values above 0" : null),
    fit: (x) => {
      const l = x.map(Math.log);
      const m = mean(l);
      return { meanlog: m, sdlog: Math.sqrt(mean(l.map((v) => (v - m) ** 2))) };
    },
    logPdf: (v, p) => -Math.log(v * p.sdlog) - 0.5 * Math.log(2 * Math.PI) - 0.5 * ((Math.log(v) - p.meanlog) / p.sdlog) ** 2,
    cdf: (v, p) => lognormalCdf(v, p.meanlog, p.sdlog),
    inverse: (q, p) => Math.exp(normalInverse(q, p.meanlog, p.sdlog)),
  },
  exponential: {
    fits: (x) => (x.some((v) => v < 0) ? "needs values of 0 or more" : mean(x) <= 0 ? "needs values above 0" : null),
    fit: (x) => ({ rate: 1 / mean(x) }),
    logPdf: (v, p) => Math.log(p.rate) - p.rate * v,
    cdf: (v, p) => exponentialCdf(v, p.rate),
    inverse: (q, p) => -Math.log(1 - q) / p.rate,
  },
  gamma: {
    fits: (x) => (x.some((v) => v <= 0) ? "needs values above 0" : null),
    fit: (x) => {
      const m = mean(x);
      const s = Math.log(m) - mean(x.map(Math.log));
      // Minka's start, then Newton on ln(k) − ψ(k) = s.
      let k = (3 - s + Math.sqrt((s - 3) ** 2 + 24 * s)) / (12 * s);
      for (let i = 0; i < 50 && Number.isFinite(k); i++) {
        const next = k - (Math.log(k) - digamma(k) - s) / (1 / k - trigamma(k));
        if (!Number.isFinite(next) || next <= 0) break;
        if (Math.abs(next - k) < 1e-12 * k) {
          k = next;
          break;
        }
        k = next;
      }
      return { shape: k, scale: m / k };
    },
    logPdf: (v, p) => (p.shape - 1) * Math.log(v) - v / p.scale - lgamma(p.shape) - p.shape * Math.log(p.scale),
    cdf: (v, p) => gammaCdf(v, p.shape, p.scale),
    inverse: (q, p) => gammaInverse(q, p.shape, p.scale),
  },
  weibull: {
    fits: (x) => (x.some((v) => v <= 0) ? "needs values above 0" : null),
    fit: (x) => {
      const shape = weibullShape(x);
      return { shape, scale: mean(x.map((v) => v ** shape)) ** (1 / shape) };
    },
    logPdf: (v, p) => Math.log(p.shape / p.scale) + (p.shape - 1) * Math.log(v / p.scale) - (v / p.scale) ** p.shape,
    cdf: (v, p) => weibullCdf(v, p.shape, p.scale),
    inverse: (q, p) => p.scale * (-Math.log(1 - q)) ** (1 / p.shape),
  },
  poisson: {
    fits: (x) => (x.some((v) => v < 0 || !Number.isInteger(v)) ? "needs whole numbers of 0 or more" : mean(x) <= 0 ? "needs a count above 0" : null),
    fit: (x) => ({ lambda: mean(x) }),
    logPdf: (v, p) => Math.log(poissonPmf(v, p.lambda)),
    cdf: (v, p) => poissonCdf(Math.floor(v), p.lambda),
    inverse: (q, p) => {
      let k = 0;
      while (poissonCdf(k, p.lambda) < q && k < 1e6) k++;
      return k;
    },
  },
};

/** Why the data cannot be fitted by a distribution, or null. */
export const distributionRefusal = (name: DistributionName, x: readonly number[]): string | null => CANDIDATES[name].fits(x);

export function fitDistribution(name: DistributionName, x: readonly number[]): DistributionFit {
  const c = CANDIDATES[name];
  const params = c.fit(x);
  const logLikelihood = x.reduce((s, v) => s + c.logPdf(v, params), 0);
  const k = Object.keys(params).length;
  const ks = ksOneSample(x, (v) => c.cdf(v, params));
  return { distribution: name, parameters: params, logLikelihood, aic: 2 * k - 2 * logLikelihood, bic: k * Math.log(x.length) - 2 * logLikelihood, ksDistance: ks.d, ksP: ks.p, n: x.length };
}

/** Every candidate the data can come from, best AIC first, and the ones it cannot with the reason. */
export function fitDistributions(x: readonly number[], names: readonly DistributionName[] = DISTRIBUTIONS.map((d) => d.value)): { fits: DistributionFit[]; refused: { distribution: DistributionName; reason: string }[] } {
  const fits: DistributionFit[] = [];
  const refused: { distribution: DistributionName; reason: string }[] = [];
  for (const name of names) {
    const reason = CANDIDATES[name].fits(x);
    if (reason) refused.push({ distribution: name, reason });
    else fits.push(fitDistribution(name, x));
  }
  fits.sort((a, b) => a.aic - b.aic);
  return { fits, refused };
}

export interface QqPoint {
  /** 1 for the smallest value. */
  rank: number;
  /** The share of the distribution below this point, (i − 0.5) / n. */
  probability: number;
  theoretical: number;
  sample: number;
}

/** The points of a Q-Q plot: each sorted value against the value the fitted distribution has at the same share. Points near the diagonal mean a good fit. */
export function qqPoints(x: readonly number[], name: DistributionName, params?: Record<string, number>): QqPoint[] {
  const c = CANDIDATES[name];
  const p = params ?? c.fit(x);
  const sorted = [...x].sort((a, b) => a - b);
  return sorted.map((sample, i) => {
    const probability = (i + 0.5) / sorted.length;
    return { rank: i + 1, probability, theoretical: c.inverse(probability, p), sample };
  });
}

/** How straight a Q-Q plot is: the correlation of its two columns (1 is a perfect fit). */
export function qqCorrelation(points: readonly QqPoint[]): number {
  const a = points.map((q) => q.theoretical);
  const b = points.map((q) => q.sample);
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb);
}
