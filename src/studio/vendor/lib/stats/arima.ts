// ARIMA(p, d, q) forecasting, with an optional seasonal difference, and an automatic choice of the orders (auto-ARIMA). The series is differenced d times (and once per season when asked),
// the AR and MA coefficients are found by minimising the conditional sum of squares (Nelder–Mead on the partial autocorrelations, which keeps every candidate stationary and invertible),
// and the forecast is the model run forward, undifferenced, with a band from the model's own ψ-weights.
import { normalInverse } from "./distributions";
import { nelderMead } from "./optimize";

export interface ArimaOrder {
  p: number;
  d: number;
  q: number;
}

export interface ArimaOptions {
  /** Length of the season for a seasonal difference (0 or 1: none). */
  seasonalPeriod?: number;
  /** Seasonal differences (default 1 when a period is given). */
  seasonalDifferences?: number;
}

export interface ArimaFit extends ArimaOrder {
  /** The AR coefficients φ1…φp. */
  ar: number[];
  /** The MA coefficients θ1…θq. */
  ma: number[];
  /** The mean of the differenced series (only fitted when nothing is differenced). */
  mean: number;
  sigma2: number;
  /** Rows the model could use (after differencing). */
  n: number;
  logLikelihood: number;
  aic: number;
  bic: number;
  seasonalPeriod: number;
  seasonalDifferences: number;
  /** Fitted values (one-step-ahead) for the original series; the first rows have none. */
  fitted: (number | null)[];
  residuals: (number | null)[];
  forecast: (horizon: number, confidence?: number) => { value: number; lower: number; upper: number }[];
}

const mean = (x: readonly number[]): number => (x.length === 0 ? 0 : x.reduce((s, v) => s + v, 0) / x.length);

/** A series differenced `lag` apart, once. */
const difference = (x: readonly number[], lag: number): number[] => x.slice(lag).map((v, i) => v - x[i]);

/** The coefficients of a stationary (or invertible) polynomial from values in (−1, 1) — Jones' partial-autocorrelation transform. */
function fromPartials(r: readonly number[]): number[] {
  const a: number[] = [];
  for (let j = 0; j < r.length; j++) {
    const prev = [...a];
    a[j] = r[j];
    for (let k = 0; k < j; k++) a[k] = prev[k] - r[j] * prev[j - 1 - k];
  }
  return a;
}

/** KPSS test of level stationarity: the statistic (the 5% critical value is 0.463). Large values mean the series still trends or wanders. */
export function kpss(x: readonly number[]): number {
  const n = x.length;
  const m = mean(x);
  const e = x.map((v) => v - m);
  let s = 0;
  let sumS2 = 0;
  for (const v of e) {
    s += v;
    sumS2 += s * s;
  }
  const lags = Math.max(1, Math.floor(12 * (n / 100) ** 0.25));
  let variance = e.reduce((a, v) => a + v * v, 0) / n;
  for (let l = 1; l <= lags; l++) {
    let cov = 0;
    for (let t = l; t < n; t++) cov += e[t] * e[t - l];
    variance += (2 * (1 - l / (lags + 1)) * cov) / n;
  }
  return sumS2 / (n * n * Math.max(variance, 1e-300));
}

/** How many times to difference the series (0, 1 or 2) so that it looks stationary. */
export function chooseDifferences(x: readonly number[], max = 2): number {
  let series = [...x];
  for (let d = 0; d < max; d++) {
    if (series.length < 8 || kpss(series) < 0.463) return d;
    series = difference(series, 1);
  }
  return max;
}

/** The residuals of an ARMA model on a (differenced, centred) series, conditioned on the first values. */
function armaResiduals(w: readonly number[], ar: readonly number[], ma: readonly number[]): number[] {
  const e = new Array<number>(w.length).fill(0);
  const p = ar.length;
  for (let t = p; t < w.length; t++) {
    let pred = 0;
    for (let i = 0; i < p; i++) pred += ar[i] * w[t - 1 - i];
    for (let j = 0; j < ma.length && t - 1 - j >= p; j++) pred += ma[j] * e[t - 1 - j];
    e[t] = w[t] - pred;
  }
  return e;
}

/** Fit an ARIMA model of the given order. */
export function fitArima(y: readonly number[], order: ArimaOrder, options: ArimaOptions = {}): ArimaFit {
  const { p, d, q } = order;
  const m = options.seasonalPeriod && options.seasonalPeriod > 1 ? Math.trunc(options.seasonalPeriod) : 0;
  const seasonalDifferences = m ? Math.max(0, Math.trunc(options.seasonalDifferences ?? 1)) : 0;
  if (y.some((v) => !Number.isFinite(v))) throw new Error("ARIMA needs every value of the series to be a number.");
  // The differencing, remembering what each level started from so the forecast can be undone.
  const levels: { lag: number; tail: number[] }[] = [];
  let w = [...y];
  for (let i = 0; i < seasonalDifferences; i++) {
    levels.push({ lag: m, tail: w.slice(-m) });
    w = difference(w, m);
  }
  for (let i = 0; i < d; i++) {
    levels.push({ lag: 1, tail: w.slice(-1) });
    w = difference(w, 1);
  }
  if (w.length < p + q + 5) throw new Error(`The series is too short for an ARIMA(${p},${d},${q}) model: it has ${w.length} values left after differencing.`);
  const centre = d === 0 && seasonalDifferences === 0 ? mean(w) : 0;
  const z = w.map((v) => v - centre);
  const k = p + q;
  const unpack = (theta: readonly number[]): { ar: number[]; ma: number[] } => ({
    ar: fromPartials(theta.slice(0, p).map(Math.tanh)),
    ma: fromPartials(theta.slice(p).map(Math.tanh)).map((c) => -c),
  });
  const css = (theta: number[]): number => {
    const { ar, ma } = unpack(theta);
    const e = armaResiduals(z, ar, ma);
    let s = 0;
    for (let t = p; t < e.length; t++) s += e[t] * e[t];
    return s;
  };
  let ar: number[] = [];
  let ma: number[] = [];
  if (k > 0) {
    // Start from a small value for each coefficient; a second start from the opposite side avoids a poor local minimum.
    const starts = [new Array<number>(k).fill(0.1), new Array<number>(k).fill(-0.1)];
    const best = starts.map((s) => nelderMead(css, s, { maxIterations: 600 * k, tolerance: 1e-12, step: 0.3 })).sort((a, b) => a.value - b.value)[0];
    ({ ar, ma } = unpack(best.x));
  }
  const e = armaResiduals(z, ar, ma);
  const used = e.slice(p);
  const sigma2 = Math.max(used.reduce((s, v) => s + v * v, 0) / Math.max(1, used.length), 1e-300);
  const nUsed = used.length;
  const logLikelihood = (-nUsed / 2) * (Math.log(2 * Math.PI * sigma2) + 1);
  const params = k + 1 + (d === 0 && seasonalDifferences === 0 ? 1 : 0);
  const aic = -2 * logLikelihood + 2 * params;
  const bic = -2 * logLikelihood + Math.log(nUsed) * params;

  // One-step-ahead fits for the original series: the differenced prediction added back to the earlier values.
  const lost = y.length - w.length;
  const fitted: (number | null)[] = new Array<number | null>(y.length).fill(null);
  const residuals: (number | null)[] = new Array<number | null>(y.length).fill(null);
  if (levels.length === 0) {
    for (let t = p; t < y.length; t++) {
      fitted[t] = y[t] - e[t];
      residuals[t] = e[t];
    }
  } else {
    for (let t = p; t < w.length; t++) {
      const orig = t + lost;
      fitted[orig] = y[orig] - e[t];
      residuals[orig] = e[t];
    }
  }

  // ψ-weights of the whole operator φ(B)·(1−B)^d·(1−B^m)^D, for the band.
  const poly = (coef: number[]): number[] => [1, ...coef.map((c) => -c)];
  const times = (a: number[], b: number[]): number[] => {
    const out = new Array<number>(a.length + b.length - 1).fill(0);
    a.forEach((x, i) => b.forEach((v, j) => (out[i + j] += x * v)));
    return out;
  };
  let big = poly(ar);
  for (let i = 0; i < d; i++) big = times(big, [1, -1]);
  for (let i = 0; i < seasonalDifferences; i++) big = times(big, [1, ...new Array<number>(m - 1).fill(0), -1]);
  const theta = [1, ...ma];

  const forecast = (horizon: number, confidence = 0.95): { value: number; lower: number; upper: number }[] => {
    // The model on the differenced scale, run forward with future errors at 0.
    const history = z.slice();
    const errors = e.slice();
    const out: number[] = [];
    for (let h = 0; h < horizon; h++) {
      let pred = 0;
      for (let i = 0; i < p; i++) pred += ar[i] * history[history.length - 1 - i];
      for (let j = 0; j < q; j++) pred += ma[j] * (errors[errors.length - 1 - j] ?? 0);
      history.push(pred);
      errors.push(0);
      out.push(pred + centre);
    }
    // Undo the differencing, last difference first.
    let series = out;
    for (let li = levels.length - 1; li >= 0; li--) {
      const { lag, tail } = levels[li];
      const restored: number[] = [];
      const base = [...tail];
      for (let h = 0; h < series.length; h++) {
        const prev = h < lag ? base[base.length - lag + h] : restored[h - lag];
        restored.push(prev + series[h]);
      }
      series = restored;
    }
    // ψ-weights: ψ(B)·big(B) = θ(B).
    const psi: number[] = [];
    for (let j = 0; j < horizon; j++) {
      let v = j < theta.length ? theta[j] : 0;
      for (let i = 1; i < big.length && i <= j; i++) v -= big[i] * psi[j - i];
      psi.push(v);
    }
    const z95 = normalInverse(1 - (1 - confidence) / 2, 0, 1);
    return series.map((value, h) => {
      const half = z95 * Math.sqrt(sigma2 * psi.slice(0, h + 1).reduce((s, v) => s + v * v, 0));
      return { value, lower: value - half, upper: value + half };
    });
  };

  return { p, d, q, ar, ma, mean: centre, sigma2, n: nUsed, logLikelihood, aic, bic, seasonalPeriod: m, seasonalDifferences, fitted, residuals, forecast };
}

export interface AutoArimaResult {
  best: ArimaFit;
  /** Every order tried, best AIC first. */
  tried: { order: ArimaOrder; aic: number }[];
}

/** Choose the orders: d from the KPSS test, then the p and q (0…maxP, 0…maxQ) with the smallest AIC. */
export function autoArima(y: readonly number[], options: ArimaOptions & { maxP?: number; maxQ?: number; d?: number } = {}): AutoArimaResult {
  const m = options.seasonalPeriod && options.seasonalPeriod > 1 ? Math.trunc(options.seasonalPeriod) : 0;
  let base = [...y];
  if (m && (options.seasonalDifferences ?? 1) > 0) base = difference(base, m);
  const d = options.d ?? chooseDifferences(base);
  const tried: { order: ArimaOrder; aic: number; fit: ArimaFit }[] = [];
  for (let p = 0; p <= (options.maxP ?? 3); p++) {
    for (let q = 0; q <= (options.maxQ ?? 3); q++) {
      try {
        const fit = fitArima(y, { p, d, q }, options);
        if (Number.isFinite(fit.aic)) tried.push({ order: { p, d, q }, aic: fit.aic, fit });
      } catch {
        // an order the series is too short for is skipped
      }
    }
  }
  if (tried.length === 0) throw new Error("No ARIMA model could be fitted: the series is too short.");
  tried.sort((a, b) => a.aic - b.aic);
  return { best: tried[0].fit, tried: tried.map(({ order, aic }) => ({ order, aic })) };
}
