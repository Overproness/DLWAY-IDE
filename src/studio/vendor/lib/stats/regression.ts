// Regression: ordinary least squares with the full output of Excel's Regression tool (coefficients with standard errors, t, p and intervals; R², adjusted R², the ANOVA of the fit, fitted
// values and residuals) plus the diagnostics (leverage, standardized residuals, Cook's distance, variance inflation, Durbin–Watson), polynomial and ridge regression, the lasso and
// elastic net by coordinate descent, and logistic regression by iteratively re-weighted least squares with odds ratios.
import { fRightTail, normalCdf, tCdf, tInverse } from "./distributions";
import { backSubstitute, choleskySolve, invert, multiplyVector, qrSolve, xtxInverse, type Matrix } from "./linalg";
import { mean, sum } from "./descriptive";

export interface OlsOptions {
  /** Fit a constant. Default true. Without one R² is the uncentered one, as Excel's LINEST gives with const = FALSE. */
  intercept?: boolean;
  /** Names of the predictors, in the order of the columns of x. */
  names?: string[];
  /** Confidence level of the intervals. Default 0.95. */
  confidence?: number;
}

export interface OlsResult {
  /** "Intercept" first (when there is one), then the predictors. */
  names: string[];
  coefficients: number[];
  standardErrors: number[];
  tStats: number[];
  pValues: number[];
  ciLow: number[];
  ciHigh: number[];
  n: number;
  /** The number of fitted coefficients, the intercept included. */
  p: number;
  dfModel: number;
  dfResidual: number;
  r2: number;
  adjustedR2: number;
  /** The standard error of the regression: √(SSE / residual df). */
  standardError: number;
  f: number;
  fP: number;
  ssRegression: number;
  ssResidual: number;
  ssTotal: number;
  fitted: number[];
  residuals: number[];
  /** Residual / standard error (what Excel's "Standard Residuals" are). */
  standardizedResiduals: number[];
  /** Residual / (s √(1 − leverage)). */
  studentizedResiduals: number[];
  leverage: number[];
  cooksDistance: number[];
  durbinWatson: number;
  /** One per predictor (not the intercept). Empty with a single predictor. */
  vif: number[];
  logLikelihood: number;
  aic: number;
  bic: number;
  hasIntercept: boolean;
}

function withIntercept(x: Matrix, intercept: boolean): Matrix {
  return intercept ? x.map((row) => [1, ...row]) : x.map((row) => [...row]);
}

export function ols(x: Matrix, y: readonly number[], options: OlsOptions = {}): OlsResult {
  const intercept = options.intercept !== false;
  const n = y.length;
  const design = withIntercept(x, intercept);
  const p = design[0]?.length ?? 0;
  if (n <= p) throw new Error(`Regression needs more rows (${n}) than coefficients (${p}).`);
  const qr = qrSolve(design, y);
  if (qr.rankDeficient) throw new Error("Two or more predictors move together exactly, so the regression has no single answer. Remove one of them.");
  const coefficients = backSubstitute(qr.r, qr.qty.slice(0, p));
  const fitted = multiplyVector(design, coefficients);
  const residuals = y.map((v, i) => v - fitted[i]);
  const ssResidual = sum(residuals.map((r) => r * r));
  const center = intercept ? mean(y) : 0;
  const ssTotal = sum(y.map((v) => (v - center) ** 2));
  const ssRegression = ssTotal - ssResidual;
  const dfResidual = n - p;
  const dfModel = intercept ? p - 1 : p;
  const mse = ssResidual / dfResidual;
  const standardError = Math.sqrt(mse);
  const cov = xtxInverse(qr.r);
  const standardErrors = coefficients.map((_, i) => Math.sqrt(mse * cov[i][i]));
  const tStats = coefficients.map((c, i) => c / standardErrors[i]);
  const pValues = tStats.map((t) => 2 * tCdf(-Math.abs(t), dfResidual));
  const confidence = options.confidence ?? 0.95;
  const critical = -tInverse((1 - confidence) / 2, dfResidual);
  const r2 = ssTotal === 0 ? Number.NaN : 1 - ssResidual / ssTotal;
  const f = dfModel > 0 ? ssRegression / dfModel / mse : Number.NaN;
  const names = [...(intercept ? ["Intercept"] : []), ...(options.names ?? x[0]?.map((_, j) => `X${j + 1}`) ?? [])];
  const standardized = residuals.map((r) => r / standardError);
  const studentized = residuals.map((r, i) => r / (standardError * Math.sqrt(Math.max(1e-12, 1 - qr.leverage[i]))));
  const cooks = residuals.map((r, i) => ((r * r) / (p * mse)) * (qr.leverage[i] / (1 - qr.leverage[i]) ** 2));
  const dw = sum(residuals.slice(1).map((r, i) => (r - residuals[i]) ** 2)) / ssResidual;
  const logLikelihood = (-n / 2) * (Math.log(2 * Math.PI) + Math.log(ssResidual / n) + 1);
  return {
    names,
    coefficients,
    standardErrors,
    tStats,
    pValues,
    ciLow: coefficients.map((c, i) => c - critical * standardErrors[i]),
    ciHigh: coefficients.map((c, i) => c + critical * standardErrors[i]),
    n,
    p,
    dfModel,
    dfResidual,
    r2,
    adjustedR2: 1 - (1 - r2) * ((n - (intercept ? 1 : 0)) / dfResidual),
    standardError,
    f,
    fP: Number.isNaN(f) ? Number.NaN : fRightTail(f, dfModel, dfResidual),
    ssRegression,
    ssResidual,
    ssTotal,
    fitted,
    residuals,
    standardizedResiduals: standardized,
    studentizedResiduals: studentized,
    leverage: qr.leverage,
    cooksDistance: cooks,
    durbinWatson: dw,
    vif: x[0] && x[0].length > 1 ? varianceInflation(x) : [],
    logLikelihood,
    aic: 2 * (p + 1) - 2 * logLikelihood,
    bic: Math.log(n) * (p + 1) - 2 * logLikelihood,
    hasIntercept: intercept,
  };
}

/** The variance inflation factor of each predictor: 1 / (1 − R²) of that predictor regressed on the others. */
export function varianceInflation(x: Matrix): number[] {
  const k = x[0].length;
  return Array.from({ length: k }, (_, j) => {
    const others = x.map((row) => row.filter((_, c) => c !== j));
    const target = x.map((row) => row[j]);
    try {
      const r2 = ols(others, target).r2;
      return 1 / (1 - r2);
    } catch {
      return Infinity;
    }
  });
}

/** What a fitted regression predicts for new rows of predictors. */
export function predictOls(result: Pick<OlsResult, "coefficients" | "hasIntercept">, x: Matrix): number[] {
  return multiplyVector(withIntercept(x, result.hasIntercept), result.coefficients);
}

/** The columns x, x², …, xᵈ for a polynomial regression of degree d. */
export const polynomialDesign = (x: readonly number[], degree: number): Matrix => x.map((v) => Array.from({ length: degree }, (_, k) => v ** (k + 1)));

/** Ridge regression: least squares with a penalty λ on the squared coefficients. Predictors are standardized first (so λ means the same for every column), the intercept is not penalised,
 *  and the coefficients are given back on the original scale. */
export function ridge(x: Matrix, y: readonly number[], lambda: number): { intercept: number; coefficients: number[] } {
  const n = y.length;
  const k = x[0].length;
  const means = Array.from({ length: k }, (_, j) => mean(x.map((r) => r[j])));
  const sds = Array.from({ length: k }, (_, j) => Math.sqrt(sum(x.map((r) => (r[j] - means[j]) ** 2)) / n) || 1);
  const z = x.map((r) => r.map((v, j) => (v - means[j]) / sds[j]));
  const my = mean(y);
  const xtx: Matrix = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => sum(z.map((r) => r[a] * r[b])) + (a === b ? lambda * n : 0)));
  const xty = Array.from({ length: k }, (_, a) => sum(z.map((r, i) => r[a] * (y[i] - my))));
  const beta = choleskySolve(xtx, xty) ?? Array.from({ length: k }, () => 0);
  const coefficients = beta.map((b, j) => b / sds[j]);
  return { intercept: my - sum(coefficients.map((c, j) => c * means[j])), coefficients };
}

/** The lasso and the elastic net by coordinate descent on standardized predictors. `alpha` is the share of the L1 penalty (1 is the lasso, 0 is ridge). */
export function elasticNet(x: Matrix, y: readonly number[], lambda: number, alpha = 1, iterations = 2000): { intercept: number; coefficients: number[]; nonZero: number } {
  const n = y.length;
  const k = x[0].length;
  const means = Array.from({ length: k }, (_, j) => mean(x.map((r) => r[j])));
  const sds = Array.from({ length: k }, (_, j) => Math.sqrt(sum(x.map((r) => (r[j] - means[j]) ** 2)) / n) || 1);
  const z = x.map((r) => r.map((v, j) => (v - means[j]) / sds[j]));
  const my = mean(y);
  const yc = y.map((v) => v - my);
  const beta = new Array<number>(k).fill(0);
  const residual = [...yc];
  const soft = (v: number, t: number): number => Math.sign(v) * Math.max(0, Math.abs(v) - t);
  for (let it = 0; it < iterations; it++) {
    let change = 0;
    for (let j = 0; j < k; j++) {
      const rho = sum(z.map((r, i) => r[j] * (residual[i] + r[j] * beta[j]))) / n;
      const updated = soft(rho, lambda * alpha) / (1 + lambda * (1 - alpha));
      const delta = updated - beta[j];
      if (delta !== 0) {
        for (let i = 0; i < n; i++) residual[i] -= z[i][j] * delta;
        beta[j] = updated;
        change = Math.max(change, Math.abs(delta));
      }
    }
    if (change < 1e-10) break;
  }
  const coefficients = beta.map((b, j) => b / sds[j]);
  return { intercept: my - sum(coefficients.map((c, j) => c * means[j])), coefficients, nonZero: coefficients.filter((c) => c !== 0).length };
}

export interface LogisticResult {
  names: string[];
  coefficients: number[];
  standardErrors: number[];
  zStats: number[];
  pValues: number[];
  /** exp(coefficient): how many times the odds multiply for one more unit. */
  oddsRatios: number[];
  oddsRatioLow: number[];
  oddsRatioHigh: number[];
  logLikelihood: number;
  nullLogLikelihood: number;
  /** McFadden's pseudo R². */
  pseudoR2: number;
  aic: number;
  iterations: number;
  converged: boolean;
  fitted: number[];
  n: number;
}

/** Logistic regression of a 0/1 outcome (iteratively re-weighted least squares). */
export function logistic(x: Matrix, y: readonly number[], options: { names?: string[]; maxIterations?: number } = {}): LogisticResult {
  const design = withIntercept(x, true);
  const n = y.length;
  const p = design[0].length;
  let beta = new Array<number>(p).fill(0);
  const sigmoid = (t: number): number => 1 / (1 + Math.exp(-t));
  let converged = false;
  let iterations = 0;
  let information: Matrix = [];
  for (; iterations < (options.maxIterations ?? 100); iterations++) {
    const eta = multiplyVector(design, beta);
    const mu = eta.map(sigmoid);
    const w = mu.map((m) => Math.max(m * (1 - m), 1e-10));
    const grad = Array.from({ length: p }, (_, j) => sum(design.map((r, i) => r[j] * (y[i] - mu[i]))));
    information = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => sum(design.map((r, i) => r[a] * r[b] * w[i]))));
    const step = choleskySolve(information, grad);
    if (!step) throw new Error("The predictors separate the outcome perfectly or move together, so the logistic regression has no single answer.");
    beta = beta.map((b, j) => b + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) {
      converged = true;
      iterations++;
      break;
    }
  }
  const mu = multiplyVector(design, beta).map(sigmoid);
  const loglik = sum(y.map((v, i) => (v === 1 ? Math.log(Math.max(mu[i], 1e-300)) : Math.log(Math.max(1 - mu[i], 1e-300)))));
  const rate = mean(y);
  const nullLoglik = n * (rate * Math.log(rate) + (1 - rate) * Math.log(1 - rate));
  const covariance = invert(information) ?? information.map((r) => r.map(() => Number.NaN));
  const se = beta.map((_, i) => Math.sqrt(covariance[i][i]));
  const z = beta.map((b, i) => b / se[i]);
  const crit = 1.959963984540054;
  return {
    names: ["Intercept", ...(options.names ?? x[0].map((_, j) => `X${j + 1}`))],
    coefficients: beta,
    standardErrors: se,
    zStats: z,
    pValues: z.map((v) => 2 * normalCdf(-Math.abs(v))),
    oddsRatios: beta.map(Math.exp),
    oddsRatioLow: beta.map((b, i) => Math.exp(b - crit * se[i])),
    oddsRatioHigh: beta.map((b, i) => Math.exp(b + crit * se[i])),
    logLikelihood: loglik,
    nullLogLikelihood: nullLoglik,
    pseudoR2: 1 - loglik / nullLoglik,
    aic: 2 * p - 2 * loglik,
    iterations,
    converged,
    fitted: mu,
    n,
  };
}

export const predictLogistic = (result: Pick<LogisticResult, "coefficients">, x: Matrix): number[] => multiplyVector(withIntercept(x, true), result.coefficients).map((t) => 1 / (1 + Math.exp(-t)));
