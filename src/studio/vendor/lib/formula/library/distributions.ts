// The distribution functions of the formula language (NORM.DIST, T.INV.2T, BINOM.DIST, …) in Excel's argument order, over the numbers in lib/stats/distributions.ts.
import * as d from "../../stats/distributions";
import { erf, erfc, gamma, lgamma } from "../../stats/special";
import { isBlank, toBoolean, toNumber } from "../values";
import { Fn, finite } from "./shared";

/** A function of numbers (the last `flags` of them true/false), an empty cell when an argument is missing or the result is not a number. `defaults` fills trailing arguments left out. */
function dist(count: number, f: (...x: number[]) => number, options: { cumulativeAt?: number; defaults?: Record<number, number> } = {}): Fn {
  return (a) => {
    const xs: number[] = [];
    for (let i = 0; i < count; i++) {
      let v = a[i];
      if ((v === undefined || isBlank(v)) && options.defaults && i in options.defaults) v = options.defaults[i];
      if (i === options.cumulativeAt) xs.push(v === undefined ? 1 : toBoolean(v) ? 1 : 0);
      else {
        const x = toNumber(v);
        if (x === null) return null;
        xs.push(x);
      }
    }
    const out = f(...xs);
    return finite(out);
  };
}

const valid = (ok: boolean, f: () => number): number => (ok ? f() : Number.NaN);

export const DISTRIBUTION_FUNCTIONS: Record<string, Fn> = {
  "NORM.DIST": dist(4, (x, m, s, c) => valid(s > 0, () => d.normalDist(x, m, s, c === 1)), { cumulativeAt: 3 }),
  "NORM.INV": dist(3, (p, m, s) => valid(p > 0 && p < 1 && s > 0, () => d.normalInverse(p, m, s))),
  "NORM.S.DIST": dist(2, (z, c) => (c === 1 ? d.normalCdf(z) : d.normalPdf(z)), { cumulativeAt: 1 }),
  "NORM.S.INV": dist(1, (p) => valid(p > 0 && p < 1, () => d.normalInv(p))),
  NORMSDIST: dist(1, (z) => d.normalCdf(z)),
  GAUSS: dist(1, (z) => d.normalCdf(z) - 0.5),
  PHI: dist(1, (z) => d.normalPdf(z)),
  "LOGNORM.DIST": dist(4, (x, m, s, c) => valid(s > 0 && x > 0, () => (c === 1 ? d.lognormalCdf(x, m, s) : d.lognormalPdf(x, m, s))), { cumulativeAt: 3 }),
  "LOGNORM.INV": dist(3, (p, m, s) => valid(p > 0 && p < 1 && s > 0, () => d.lognormalInverse(p, m, s))),
  "T.DIST": dist(3, (x, df, c) => valid(df >= 1, () => (c === 1 ? d.tCdf(x, Math.trunc(df)) : d.tPdf(x, Math.trunc(df)))), { cumulativeAt: 2 }),
  "T.DIST.2T": dist(2, (x, df) => valid(df >= 1 && x >= 0, () => d.tTwoTail(x, Math.trunc(df)))),
  "T.DIST.RT": dist(2, (x, df) => valid(df >= 1, () => d.tRightTail(x, Math.trunc(df)))),
  "T.INV": dist(2, (p, df) => valid(df >= 1 && p > 0 && p < 1, () => d.tInverse(p, Math.trunc(df)))),
  "T.INV.2T": dist(2, (p, df) => valid(df >= 1 && p > 0 && p <= 1, () => d.tInverseTwoTail(p, Math.trunc(df)))),
  // TDIST(x, df, tails): the old form.
  TDIST: dist(3, (x, df, tails) => valid(df >= 1 && x >= 0 && (tails === 1 || tails === 2), () => (tails === 1 ? d.tRightTail(x, Math.trunc(df)) : d.tTwoTail(x, Math.trunc(df))))),
  "CHISQ.DIST": dist(3, (x, df, c) => valid(df >= 1 && x >= 0, () => (c === 1 ? d.chiSquareCdf(x, Math.trunc(df)) : d.chiSquarePdf(x, Math.trunc(df)))), { cumulativeAt: 2 }),
  "CHISQ.DIST.RT": dist(2, (x, df) => valid(df >= 1 && x >= 0, () => d.chiSquareRightTail(x, Math.trunc(df)))),
  "CHISQ.INV": dist(2, (p, df) => valid(df >= 1 && p >= 0 && p < 1, () => d.chiSquareInverse(p, Math.trunc(df)))),
  "CHISQ.INV.RT": dist(2, (p, df) => valid(df >= 1 && p > 0 && p <= 1, () => d.chiSquareInverseRightTail(p, Math.trunc(df)))),
  "F.DIST": dist(4, (x, d1, d2, c) => valid(d1 >= 1 && d2 >= 1 && x >= 0, () => (c === 1 ? d.fCdf(x, Math.trunc(d1), Math.trunc(d2)) : d.fPdf(x, Math.trunc(d1), Math.trunc(d2)))), { cumulativeAt: 3 }),
  "F.DIST.RT": dist(3, (x, d1, d2) => valid(d1 >= 1 && d2 >= 1 && x >= 0, () => d.fRightTail(x, Math.trunc(d1), Math.trunc(d2)))),
  "F.INV": dist(3, (p, d1, d2) => valid(d1 >= 1 && d2 >= 1 && p >= 0 && p < 1, () => d.fInverse(p, Math.trunc(d1), Math.trunc(d2)))),
  "F.INV.RT": dist(3, (p, d1, d2) => valid(d1 >= 1 && d2 >= 1 && p > 0 && p <= 1, () => d.fInverseRightTail(p, Math.trunc(d1), Math.trunc(d2)))),
  "BINOM.DIST": dist(4, (k, n, p, c) => valid(n >= 0 && k >= 0 && k <= n && p >= 0 && p <= 1, () => (c === 1 ? d.binomialCdf(Math.trunc(k), Math.trunc(n), p) : d.binomialPmf(Math.trunc(k), Math.trunc(n), p))), { cumulativeAt: 3 }),
  "BINOM.INV": dist(3, (n, p, alpha) => valid(n >= 0 && p >= 0 && p <= 1 && alpha >= 0 && alpha <= 1, () => d.binomialInverse(Math.trunc(n), p, alpha))),
  // BINOM.DIST.RANGE(trials, probability, successes, [successes to]): the probability of that many (or that range of) successes.
  "BINOM.DIST.RANGE": (a) => {
    const n = toNumber(a[0]);
    const p = toNumber(a[1]);
    const s1 = toNumber(a[2]);
    const s2 = a[3] === undefined || isBlank(a[3]) ? s1 : toNumber(a[3]);
    if (n === null || p === null || s1 === null || s2 === null || s1 < 0 || s2 > n || s1 > s2) return null;
    let sum = 0;
    for (let k = Math.trunc(s1); k <= Math.trunc(s2); k++) sum += d.binomialPmf(k, Math.trunc(n), p);
    return finite(sum);
  },
  "POISSON.DIST": dist(3, (k, mean, c) => valid(k >= 0 && mean >= 0, () => (c === 1 ? d.poissonCdf(Math.trunc(k), mean) : d.poissonPmf(Math.trunc(k), mean))), { cumulativeAt: 2 }),
  "EXPON.DIST": dist(3, (x, lambda, c) => valid(x >= 0 && lambda > 0, () => (c === 1 ? d.exponentialCdf(x, lambda) : d.exponentialPdf(x, lambda))), { cumulativeAt: 2 }),
  "GAMMA.DIST": dist(4, (x, alpha, beta, c) => valid(x >= 0 && alpha > 0 && beta > 0, () => (c === 1 ? d.gammaCdf(x, alpha, beta) : d.gammaPdf(x, alpha, beta))), { cumulativeAt: 3 }),
  "GAMMA.INV": dist(3, (p, alpha, beta) => valid(p >= 0 && p < 1 && alpha > 0 && beta > 0, () => d.gammaInverse(p, alpha, beta))),
  GAMMALN: dist(1, (x) => valid(x > 0, () => lgamma(x))),
  "GAMMALN.PRECISE": dist(1, (x) => valid(x > 0, () => lgamma(x))),
  GAMMA: dist(1, (x) => gamma(x)),
  // BETA.DIST(x, alpha, beta, cumulative, [A], [B])
  "BETA.DIST": (a) => {
    const [x, alpha, beta] = [toNumber(a[0]), toNumber(a[1]), toNumber(a[2])];
    const lo = a[4] === undefined || isBlank(a[4]) ? 0 : toNumber(a[4]);
    const hi = a[5] === undefined || isBlank(a[5]) ? 1 : toNumber(a[5]);
    if (x === null || alpha === null || beta === null || lo === null || hi === null || alpha <= 0 || beta <= 0 || x < lo || x > hi || lo >= hi) return null;
    return finite(toBoolean(a[3]) ? d.betaCdf(x, alpha, beta, lo, hi) : d.betaPdf(x, alpha, beta, lo, hi));
  },
  "BETA.INV": (a) => {
    const [p, alpha, beta] = [toNumber(a[0]), toNumber(a[1]), toNumber(a[2])];
    const lo = a[3] === undefined || isBlank(a[3]) ? 0 : toNumber(a[3]);
    const hi = a[4] === undefined || isBlank(a[4]) ? 1 : toNumber(a[4]);
    if (p === null || alpha === null || beta === null || lo === null || hi === null || alpha <= 0 || beta <= 0 || p <= 0 || p >= 1 || lo >= hi) return null;
    return finite(d.betaInverse(p, alpha, beta, lo, hi));
  },
  "WEIBULL.DIST": dist(4, (x, alpha, beta, c) => valid(x >= 0 && alpha > 0 && beta > 0, () => (c === 1 ? d.weibullCdf(x, alpha, beta) : d.weibullPdf(x, alpha, beta))), { cumulativeAt: 3 }),
  "HYPGEOM.DIST": dist(5, (k, n, K, N, c) => valid(n >= 0 && K >= 0 && N >= 1 && n <= N && K <= N && k >= 0, () => (c === 1 ? d.hypergeometricCdf(Math.trunc(k), Math.trunc(n), Math.trunc(K), Math.trunc(N)) : d.hypergeometricPmf(Math.trunc(k), Math.trunc(n), Math.trunc(K), Math.trunc(N)))), { cumulativeAt: 4 }),
  "NEGBINOM.DIST": dist(4, (f, s, p, c) => valid(f >= 0 && s >= 1 && p > 0 && p <= 1, () => (c === 1 ? d.negativeBinomialCdf(Math.trunc(f), Math.trunc(s), p) : d.negativeBinomialPmf(Math.trunc(f), Math.trunc(s), p))), { cumulativeAt: 3 }),
  "CONFIDENCE.NORM": dist(3, (alpha, sd, n) => valid(alpha > 0 && alpha < 1 && sd > 0 && n >= 1, () => d.confidenceNormal(alpha, sd, Math.trunc(n)))),
  "CONFIDENCE.T": dist(3, (alpha, sd, n) => valid(alpha > 0 && alpha < 1 && sd > 0 && n > 1, () => d.confidenceT(alpha, sd, Math.trunc(n)))),
  ERF: (a) => {
    const lo = toNumber(a[0]);
    const hi = a[1] === undefined || isBlank(a[1]) ? null : toNumber(a[1]);
    if (lo === null) return null;
    return finite(hi === null ? erf(lo) : erf(hi) - erf(lo));
  },
  "ERF.PRECISE": dist(1, (x) => erf(x)),
  ERFC: dist(1, (x) => erfc(x)),
  "ERFC.PRECISE": dist(1, (x) => erfc(x)),
  // STANDARDIZE(x, mean, standard deviation). With one argument it is ZSCORE(column), handled by the engine.
  STANDARDIZE: dist(3, (x, m, s) => valid(s > 0, () => (x - m) / s)),
};

/** Excel's older names for functions of the same arguments. */
export const DISTRIBUTION_ALIASES: Record<string, string> = {
  NORMDIST: "NORM.DIST",
  NORMINV: "NORM.INV",
  NORMSINV: "NORM.S.INV",
  LOGINV: "LOGNORM.INV",
  TINV: "T.INV.2T",
  CHIDIST: "CHISQ.DIST.RT",
  CHIINV: "CHISQ.INV.RT",
  FDIST: "F.DIST.RT",
  FINV: "F.INV.RT",
  BINOMDIST: "BINOM.DIST",
  CRITBINOM: "BINOM.INV",
  POISSON: "POISSON.DIST",
  EXPONDIST: "EXPON.DIST",
  GAMMADIST: "GAMMA.DIST",
  GAMMAINV: "GAMMA.INV",
  WEIBULL: "WEIBULL.DIST",
  CONFIDENCE: "CONFIDENCE.NORM",
  NEGBINOMDIST: "NEGBINOM.DIST",
  GAMMALN_PRECISE: "GAMMALN.PRECISE",
};
