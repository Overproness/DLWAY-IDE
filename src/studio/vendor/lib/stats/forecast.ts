// Forecasting: trendlines (linear, exponential, logarithmic, power, polynomial) with their equations and R², exponential smoothing (simple, Holt's trend, Holt–Winters with an additive or
// multiplicative season, optionally damped) with parameters chosen by minimizing the squared one-step errors, automatic detection of the length of a season, classical decomposition,
// prediction intervals, the usual accuracy measures, and a hold-out / rolling-origin back-test.
import { normalInv } from "./special";
import { mean, stdev, sum } from "./descriptive";
import { nelderMead } from "./optimize";
import { ols, polynomialDesign } from "./regression";

// ---- trendlines -------------------------------------------------------------------------------------------------------------------------------------------
export type TrendModel = "linear" | "exponential" | "logarithmic" | "power" | "polynomial";

export interface Trendline {
  model: TrendModel;
  degree: number;
  /** The coefficients in the form of the model: linear [intercept, slope]; exponential [a, b] for a·e^(bx); logarithmic [a, b] for a + b·ln x; power [a, b] for a·x^b; polynomial [c0, c1, …]. */
  coefficients: number[];
  /** As Excel shows it on a chart: the fit of the straight line to the transformed data for exponential, logarithmic and power. */
  r2: number;
  equation: string;
  predict: (x: number) => number;
}

const fmt = (n: number): string => (Math.abs(n) >= 1e5 || (Math.abs(n) < 1e-3 && n !== 0) ? n.toExponential(4) : String(Math.round(n * 1e6) / 1e6));

export function fitTrendline(xs: readonly number[], ys: readonly number[], model: TrendModel, degree = 2): Trendline {
  const n = Math.min(xs.length, ys.length);
  const x = xs.slice(0, n);
  const y = ys.slice(0, n);
  switch (model) {
    case "linear": {
      const fit = ols(x.map((v) => [v]), y);
      const [a, b] = fit.coefficients;
      return { model, degree: 1, coefficients: [a, b], r2: fit.r2, equation: `y = ${fmt(b)}x ${a < 0 ? "-" : "+"} ${fmt(Math.abs(a))}`, predict: (v) => a + b * v };
    }
    case "exponential": {
      if (y.some((v) => v <= 0)) throw new Error("An exponential trendline needs every value above 0.");
      const fit = ols(x.map((v) => [v]), y.map(Math.log));
      const [lnA, b] = fit.coefficients;
      const a = Math.exp(lnA);
      return { model, degree: 1, coefficients: [a, b], r2: fit.r2, equation: `y = ${fmt(a)}e^(${fmt(b)}x)`, predict: (v) => a * Math.exp(b * v) };
    }
    case "logarithmic": {
      if (x.some((v) => v <= 0)) throw new Error("A logarithmic trendline needs every x above 0.");
      const fit = ols(x.map((v) => [Math.log(v)]), y);
      const [a, b] = fit.coefficients;
      return { model, degree: 1, coefficients: [a, b], r2: fit.r2, equation: `y = ${fmt(b)}ln(x) ${a < 0 ? "-" : "+"} ${fmt(Math.abs(a))}`, predict: (v) => a + b * Math.log(v) };
    }
    case "power": {
      if (x.some((v) => v <= 0) || y.some((v) => v <= 0)) throw new Error("A power trendline needs every x and y above 0.");
      const fit = ols(x.map((v) => [Math.log(v)]), y.map(Math.log));
      const [lnA, b] = fit.coefficients;
      const a = Math.exp(lnA);
      return { model, degree: 1, coefficients: [a, b], r2: fit.r2, equation: `y = ${fmt(a)}x^${fmt(b)}`, predict: (v) => a * v ** b };
    }
    default: {
      const d = Math.min(6, Math.max(2, Math.trunc(degree)));
      const fit = ols(polynomialDesign(x, d), y);
      const c = fit.coefficients;
      const terms = c.map((v, i) => `${i === 0 ? "" : v < 0 ? " - " : " + "}${fmt(i === 0 ? v : Math.abs(v))}${i === 0 ? "" : i === 1 ? "x" : `x^${i}`}`).reverse();
      return { model: "polynomial", degree: d, coefficients: c, r2: fit.r2, equation: `y = ${terms.join("")}`, predict: (v) => c.reduce((acc, k, i) => acc + k * v ** i, 0) };
    }
  }
}

/** A moving average with the window ending at each point (the first window − 1 points are missing). */
export function movingAverage(ys: readonly number[], window: number): (number | null)[] {
  return ys.map((_, i) => (i + 1 < window ? null : mean(ys.slice(i + 1 - window, i + 1))));
}

// ---- accuracy ----------------------------------------------------------------------------------------------------------------------------------------------
export const rmse = (actual: readonly number[], predicted: readonly number[]): number => Math.sqrt(mean(actual.map((a, i) => (a - predicted[i]) ** 2)));
export const mae = (actual: readonly number[], predicted: readonly number[]): number => mean(actual.map((a, i) => Math.abs(a - predicted[i])));
export const mape = (actual: readonly number[], predicted: readonly number[]): number => {
  const rows = actual.map((a, i) => ({ a, p: predicted[i] })).filter((r) => r.a !== 0);
  return rows.length === 0 ? Number.NaN : mean(rows.map((r) => Math.abs((r.a - r.p) / r.a)));
};
export const smape = (actual: readonly number[], predicted: readonly number[]): number => mean(actual.map((a, i) => (a === 0 && predicted[i] === 0 ? 0 : (2 * Math.abs(a - predicted[i])) / (Math.abs(a) + Math.abs(predicted[i])))));
/** Mean absolute scaled error: the error against that of the naive forecast (the previous value, or the value one season ago) on the training data. */
export function mase(actual: readonly number[], predicted: readonly number[], training: readonly number[], season = 1): number {
  const scale = mean(training.slice(season).map((v, i) => Math.abs(v - training[i])));
  return scale === 0 ? Number.NaN : mae(actual, predicted) / scale;
}

// ---- seasonality ---------------------------------------------------------------------------------------------------------------------------------------
/** The autocorrelation of a series at a lag. */
export function autocorrelation(ys: readonly number[], lag: number): number {
  const m = mean(ys);
  const denominator = sum(ys.map((v) => (v - m) ** 2));
  if (denominator === 0 || lag >= ys.length) return 0;
  let num = 0;
  for (let i = lag; i < ys.length; i++) num += (ys[i] - m) * (ys[i - lag] - m);
  return num / denominator;
}

/** The length of the season of a series, by the strongest autocorrelation of what is left once a straight trend is taken out. 1 when there is no season (fewer than two full seasons, or no peak). */
export function detectSeasonality(ys: readonly number[], maxPeriod = Math.floor(ys.length / 2)): number {
  const n = ys.length;
  if (n < 6) return 1;
  const fit = ols(ys.map((_, i) => [i]), ys);
  const detrended = ys.map((v, i) => v - (fit.coefficients[0] + fit.coefficients[1] * i));
  let best = 1;
  let bestScore = 0.3;
  const limit = Math.min(maxPeriod, Math.floor(n / 2));
  for (let period = 2; period <= limit; period++) {
    const r = autocorrelation(detrended, period);
    // a peak: higher than its neighbours, so a multiple of the true period does not win
    const left = autocorrelation(detrended, period - 1);
    const right = autocorrelation(detrended, period + 1);
    // the season also repeats at twice its length when the series is long enough to show it
    const double = period * 2 < n - 1 ? autocorrelation(detrended, period * 2) : r;
    const score = Math.min(r, (r + double) / 2 + 0.1);
    if (r > left && r >= right && score > bestScore + 1e-9) {
      best = period;
      bestScore = score;
    }
  }
  return best;
}

// ---- exponential smoothing (ETS) ---------------------------------------------------------------------------------------------------------------------
export interface EtsOptions {
  /** 1 is no season. */
  period?: number;
  trend?: "none" | "additive" | "damped";
  seasonal?: "none" | "additive" | "multiplicative";
  alpha?: number;
  beta?: number;
  gamma?: number;
  phi?: number;
}

export interface EtsFit {
  options: Required<Pick<EtsOptions, "period" | "trend" | "seasonal">>;
  alpha: number;
  beta: number;
  gamma: number;
  phi: number;
  fitted: number[];
  residuals: number[];
  sse: number;
  /** The standard deviation of the one-step errors. */
  sigma: number;
  aic: number;
  rmse: number;
  mae: number;
  mape: number;
  mase: number;
  level: number;
  slope: number;
  seasonIndices: number[];
  forecast: (steps: number, confidence?: number) => { value: number; lower: number; upper: number }[];
}

interface Run {
  fitted: number[];
  level: number;
  slope: number;
  seasonal: number[];
  sse: number;
}

function run(y: readonly number[], o: Required<EtsOptions>): Run {
  const n = y.length;
  const m = o.period;
  const seasonalKind = o.seasonal;
  const trendKind = o.trend;
  // starting level, slope and season from the first season (or the first two values)
  const season = seasonalKind !== "none" && m > 1;
  const firstBlock = season ? y.slice(0, m) : y.slice(0, Math.min(n, 2));
  let level = season ? mean(firstBlock) : y[0];
  let slope = 0;
  if (trendKind !== "none") {
    if (season && n >= 2 * m) slope = (mean(y.slice(m, 2 * m)) - mean(y.slice(0, m))) / m;
    else if (n >= 2) slope = y[1] - y[0];
  }
  const seasonal = new Array<number>(season ? m : 0).fill(seasonalKind === "multiplicative" ? 1 : 0);
  if (season) for (let i = 0; i < m; i++) seasonal[i] = seasonalKind === "multiplicative" ? (level === 0 ? 1 : y[i] / level) : y[i] - level;
  const fitted: number[] = [];
  let sse = 0;
  const phi = trendKind === "damped" ? o.phi : 1;
  for (let t = 0; t < n; t++) {
    const s = season ? seasonal[t % m] : seasonalKind === "multiplicative" ? 1 : 0;
    const base = level + (trendKind === "none" ? 0 : phi * slope);
    const prediction = seasonalKind === "multiplicative" && season ? base * s : base + s;
    fitted.push(prediction);
    if (t >= (season ? m : 1)) sse += (y[t] - prediction) ** 2;
    // update
    const previousLevel = level;
    let deseasonalised = y[t];
    if (season) deseasonalised = seasonalKind === "multiplicative" ? y[t] / (s === 0 ? 1 : s) : y[t] - s;
    level = o.alpha * deseasonalised + (1 - o.alpha) * base;
    if (trendKind !== "none") slope = o.beta * (level - previousLevel) + (1 - o.beta) * phi * slope;
    if (season) seasonal[t % m] = seasonalKind === "multiplicative" ? o.gamma * (y[t] / (level === 0 ? 1 : level)) + (1 - o.gamma) * s : o.gamma * (y[t] - level) + (1 - o.gamma) * s;
  }
  return { fitted, level, slope, seasonal, sse };
}

/** Fits an exponential-smoothing model: the smoothing constants are those with the smallest sum of squared one-step errors, unless given. */
export function fitEts(y: readonly number[], options: EtsOptions = {}): EtsFit {
  const n = y.length;
  if (n < 4) throw new Error("Forecasting needs at least 4 values.");
  const period = Math.max(1, Math.trunc(options.period ?? 1));
  const seasonal = period > 1 ? (options.seasonal ?? "additive") : "none";
  if (seasonal !== "none" && n < 2 * period) throw new Error(`A season of ${period} needs at least ${2 * period} values; there are ${n}.`);
  if (seasonal === "multiplicative" && y.some((v) => v <= 0)) throw new Error("A multiplicative season needs every value above 0.");
  const trend = options.trend ?? "additive";
  const free: ("alpha" | "beta" | "gamma" | "phi")[] = [];
  const base: Required<EtsOptions> = { period, trend, seasonal, alpha: options.alpha ?? 0.5, beta: options.beta ?? 0.1, gamma: options.gamma ?? 0.1, phi: options.phi ?? 0.98 };
  if (options.alpha === undefined) free.push("alpha");
  if (trend !== "none" && options.beta === undefined) free.push("beta");
  if (seasonal !== "none" && options.gamma === undefined) free.push("gamma");
  if (trend === "damped" && options.phi === undefined) free.push("phi");
  const build = (x: number[]): Required<EtsOptions> => {
    const o = { ...base };
    free.forEach((key, i) => (o[key] = key === "phi" ? Math.min(0.995, Math.max(0.8, x[i])) : Math.min(1, Math.max(0, x[i]))));
    return o;
  };
  let best = base;
  if (free.length > 0) {
    let bestSse = Infinity;
    // a few starting points: the search is on a surface with flat regions and local minima
    for (const start of [0.2, 0.5, 0.8]) {
      const result = nelderMead((x) => run(y, build(x)).sse, free.map((k) => (k === "phi" ? 0.95 : k === "alpha" ? start : Math.min(0.5, start / 2))), { maxIterations: 400, tolerance: 1e-12 });
      if (result.value < bestSse) {
        bestSse = result.value;
        best = build(result.x);
      }
    }
  }
  const r = run(y, best);
  const skip = seasonal !== "none" ? period : 1;
  const residuals = y.map((v, i) => v - r.fitted[i]);
  const used = residuals.slice(skip);
  const k = free.length + 2 + (seasonal !== "none" ? period : 0);
  const sigma = Math.sqrt(sum(used.map((e) => e * e)) / Math.max(1, used.length - k));
  const logLike = (-used.length / 2) * (Math.log(2 * Math.PI) + Math.log(Math.max(r.sse, 1e-300) / used.length) + 1);
  const fcast = (steps: number, confidence = 0.95): { value: number; lower: number; upper: number }[] => {
    const z = -normalInv((1 - confidence) / 2);
    const out: { value: number; lower: number; upper: number }[] = [];
    const phi = trend === "damped" ? best.phi : 1;
    for (let h = 1; h <= steps; h++) {
      let damp = 0;
      let phiPower = 1;
      for (let j = 1; j <= h; j++) {
        phiPower *= phi;
        damp += phiPower;
      }
      const s = seasonal !== "none" ? r.seasonal[(n + h - 1) % period] : 0;
      const levelPart = r.level + (trend === "none" ? 0 : damp * r.slope);
      const value = seasonal === "multiplicative" ? levelPart * s : levelPart + s;
      // the variance of an h-step error of an additive model: 1 + Σ c_j², with c_j the weight of an older shock
      let variance = 1;
      for (let j = 1; j < h; j++) {
        let c = best.alpha;
        if (trend !== "none") {
          let d = 0;
          let p = 1;
          for (let q = 1; q <= j; q++) {
            p *= phi;
            d += p;
          }
          c += best.alpha * best.beta * d;
        }
        if (seasonal !== "none" && j % period === 0) c += best.gamma * (1 - best.alpha);
        variance += c * c;
      }
      const half = z * sigma * Math.sqrt(variance) * (seasonal === "multiplicative" ? Math.abs(s) : 1);
      out.push({ value, lower: value - half, upper: value + half });
    }
    return out;
  };
  const fittedUsed = r.fitted.slice(skip);
  const actualUsed = y.slice(skip);
  return {
    options: { period, trend, seasonal },
    alpha: best.alpha,
    beta: best.beta,
    gamma: best.gamma,
    phi: best.phi,
    fitted: r.fitted,
    residuals,
    sse: r.sse,
    sigma,
    aic: 2 * k - 2 * logLike,
    rmse: rmse(actualUsed, fittedUsed),
    mae: mae(actualUsed, fittedUsed),
    mape: mape(actualUsed, fittedUsed),
    mase: mase(actualUsed, fittedUsed, y, seasonal !== "none" ? period : 1),
    level: r.level,
    slope: r.slope,
    seasonIndices: r.seasonal,
    forecast: fcast,
  };
}

/** The forecast Excel's Forecast Sheet makes: an additive Holt–Winters model, with the season found automatically unless given. */
export function forecastSheet(y: readonly number[], horizon: number, options: { period?: number | "auto"; confidence?: number; trend?: EtsOptions["trend"]; seasonal?: EtsOptions["seasonal"] } = {}): { fit: EtsFit; period: number; points: { value: number; lower: number; upper: number }[] } {
  const period = options.period === undefined || options.period === "auto" ? detectSeasonality(y) : options.period;
  const fit = fitEts(y, { period, trend: options.trend ?? "additive", seasonal: options.seasonal ?? "additive" });
  return { fit, period, points: fit.forecast(horizon, options.confidence ?? 0.95) };
}

// ---- decomposition -----------------------------------------------------------------------------------------------------------------------------------------
export interface Decomposition {
  trend: (number | null)[];
  seasonal: number[];
  residual: (number | null)[];
  /** One index per position in the season. */
  indices: number[];
}

/** Classical decomposition: the trend is a centred moving average over one season, the season is the average of what is left at each position of it. */
export function decompose(y: readonly number[], period: number, model: "additive" | "multiplicative" = "additive"): Decomposition {
  const n = y.length;
  if (period < 2 || n < 2 * period) throw new Error(`Decomposition needs at least two seasons: ${2 * period} values for a season of ${period}.`);
  const trend: (number | null)[] = y.map((_, i) => {
    if (period % 2 === 1) {
      const half = (period - 1) / 2;
      return i - half < 0 || i + half >= n ? null : mean(y.slice(i - half, i + half + 1));
    }
    const half = period / 2;
    if (i - half < 0 || i + half >= n) return null;
    const window = y.slice(i - half, i + half + 1);
    return (sum(window) - window[0] / 2 - window[window.length - 1] / 2) / period;
  });
  const detrended = y.map((v, i) => (trend[i] === null ? null : model === "additive" ? v - trend[i]! : v / trend[i]!));
  const raw = Array.from({ length: period }, (_, k) => {
    const vals = detrended.filter((v, i) => i % period === k && v !== null) as number[];
    return vals.length === 0 ? 0 : mean(vals);
  });
  const centre = model === "additive" ? mean(raw) : mean(raw);
  const indices = raw.map((v) => (model === "additive" ? v - centre : v / centre));
  const seasonal = y.map((_, i) => indices[i % period]);
  const residual = y.map((v, i) => (trend[i] === null ? null : model === "additive" ? v - trend[i]! - seasonal[i] : v / (trend[i]! * seasonal[i])));
  return { trend, seasonal, residual, indices };
}

// ---- back-testing ------------------------------------------------------------------------------------------------------------------------------------------
export interface BacktestResult {
  rmse: number;
  mae: number;
  mape: number;
  mase: number;
  actual: number[];
  predicted: number[];
}

/** Hold out the last `horizon` values and forecast them from the rest. */
export function backtestHoldout(y: readonly number[], horizon: number, forecaster: (history: number[], steps: number) => number[]): BacktestResult {
  const train = y.slice(0, y.length - horizon);
  const actual = y.slice(y.length - horizon);
  const predicted = forecaster([...train], horizon);
  return { rmse: rmse(actual, predicted), mae: mae(actual, predicted), mape: mape(actual, predicted), mase: mase(actual, predicted, train), actual: [...actual], predicted };
}

/** Rolling origin: forecast `horizon` ahead from each origin from `start` on, moving by `step`, and judge all the forecasts together. */
export function backtestRolling(y: readonly number[], horizon: number, start: number, forecaster: (history: number[], steps: number) => number[], step = 1): BacktestResult {
  const actual: number[] = [];
  const predicted: number[] = [];
  for (let origin = start; origin + horizon <= y.length; origin += step) {
    const history = y.slice(0, origin);
    const pred = forecaster([...history], horizon);
    for (let h = 0; h < horizon; h++) {
      actual.push(y[origin + h]);
      predicted.push(pred[h]);
    }
  }
  const training = y.slice(0, start);
  return { rmse: rmse(actual, predicted), mae: mae(actual, predicted), mape: mape(actual, predicted), mase: mase(actual, predicted, training), actual, predicted };
}

export { stdev };
