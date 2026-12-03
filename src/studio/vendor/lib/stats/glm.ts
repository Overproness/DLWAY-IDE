// Generalized linear models by iteratively re-weighted least squares: the outcome has a distribution from an exponential family (normal, binomial, Poisson, gamma, inverse Gaussian) and a
// link ties its mean to a straight line in the predictors. The "quasi" families keep the mean and variance of the binomial and Poisson but estimate the spread from the data, for counts and
// shares that vary more than those distributions allow. Held to R's glm() on its own documentation examples in __tests__/stats/glm.test.ts.
import { chiSquareRightTail, normalCdf, normalInverse, tCdf, tInverse } from "./distributions";
import { choleskySolve, invert, type Matrix } from "./linalg";
import { lgamma } from "./special";

export type GlmFamily = "gaussian" | "binomial" | "quasibinomial" | "poisson" | "quasipoisson" | "gamma" | "inverse-gaussian";
export type GlmLink = "identity" | "log" | "logit" | "inverse" | "sqrt" | "probit";

export const GLM_FAMILIES: { value: GlmFamily; label: string; links: GlmLink[]; description: string }[] = [
  { value: "gaussian", label: "Normal", links: ["identity", "log", "inverse"], description: "A number with an even spread (ordinary regression)" },
  { value: "binomial", label: "Binomial", links: ["logit", "probit", "log"], description: "A yes/no outcome, or a share between 0 and 1" },
  { value: "quasibinomial", label: "Quasi-binomial", links: ["logit", "probit", "log"], description: "A share that varies more than the binomial allows" },
  { value: "poisson", label: "Poisson", links: ["log", "identity", "sqrt"], description: "A count of events" },
  { value: "quasipoisson", label: "Quasi-Poisson", links: ["log", "identity", "sqrt"], description: "A count that varies more than the Poisson allows" },
  { value: "gamma", label: "Gamma", links: ["inverse", "log", "identity"], description: "A positive number that is skewed, whose spread grows with its size (costs, times)" },
  { value: "inverse-gaussian", label: "Inverse Gaussian", links: ["log", "identity", "inverse"], description: "A positive, strongly skewed number" },
];

export const defaultLink = (family: GlmFamily): GlmLink => GLM_FAMILIES.find((f) => f.value === family)!.links[0];

interface LinkFunctions {
  link: (mu: number) => number;
  inverse: (eta: number) => number;
  /** dμ/dη */
  derivative: (eta: number) => number;
}

function probitInverse(p: number): number {
  // Acklam's rational approximation, refined by one Newton step.
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  let x: number;
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p > 1 - 0.02425) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const e = normalCdf(x) - p;
  const u = (e * Math.sqrt(2 * Math.PI)) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

function linkFunctions(link: GlmLink): LinkFunctions {
  switch (link) {
    case "identity":
      return { link: (m) => m, inverse: (e) => e, derivative: () => 1 };
    case "log":
      return { link: Math.log, inverse: Math.exp, derivative: Math.exp };
    case "logit":
      return { link: (m) => Math.log(m / (1 - m)), inverse: (e) => 1 / (1 + Math.exp(-e)), derivative: (e) => { const p = 1 / (1 + Math.exp(-e)); return Math.max(p * (1 - p), 1e-12); } };
    case "inverse":
      return { link: (m) => 1 / m, inverse: (e) => 1 / e, derivative: (e) => -1 / (e * e) };
    case "sqrt":
      return { link: Math.sqrt, inverse: (e) => e * e, derivative: (e) => 2 * e };
    case "probit":
      return { link: probitInverse, inverse: (e) => normalCdf(e), derivative: (e) => Math.max(Math.exp((-e * e) / 2) / Math.sqrt(2 * Math.PI), 1e-12) };
  }
}

interface FamilyFunctions {
  variance: (mu: number) => number;
  /** The deviance of one observation. */
  deviance: (y: number, mu: number) => number;
  /** Whether the spread is estimated from the data (otherwise it is 1). */
  estimatedDispersion: boolean;
  start: (y: number) => number;
  valid: (y: number) => string | null;
}

const xlogy = (y: number, mu: number): number => (y === 0 ? 0 : y * Math.log(y / mu));

function familyFunctions(family: GlmFamily): FamilyFunctions {
  switch (family) {
    case "gaussian":
      return { variance: () => 1, deviance: (y, m) => (y - m) ** 2, estimatedDispersion: true, start: (y) => y, valid: () => null };
    case "binomial":
    case "quasibinomial":
      return {
        variance: (m) => m * (1 - m),
        deviance: (y, m) => 2 * (xlogy(y, m) + xlogy(1 - y, 1 - m)),
        estimatedDispersion: family === "quasibinomial",
        start: (y) => (y + 0.5) / 2,
        valid: (y) => (y < 0 || y > 1 ? "needs outcomes between 0 and 1" : null),
      };
    case "poisson":
    case "quasipoisson":
      return {
        variance: (m) => m,
        deviance: (y, m) => 2 * (xlogy(y, m) - (y - m)),
        estimatedDispersion: family === "quasipoisson",
        start: (y) => y + 0.1,
        valid: (y) => (y < 0 ? "needs counts of 0 or more" : null),
      };
    case "gamma":
      return { variance: (m) => m * m, deviance: (y, m) => -2 * (Math.log(y / m) - (y - m) / m), estimatedDispersion: true, start: (y) => y, valid: (y) => (y <= 0 ? "needs outcomes above 0" : null) };
    case "inverse-gaussian":
      return { variance: (m) => m ** 3, deviance: (y, m) => (y - m) ** 2 / (y * m * m), estimatedDispersion: true, start: (y) => y, valid: (y) => (y <= 0 ? "needs outcomes above 0" : null) };
  }
}

export interface GlmOptions {
  family: GlmFamily;
  link?: GlmLink;
  names?: string[];
  /** Added to the linear predictor and not fitted: log(exposure) for a rate (cases per person-year). */
  offset?: readonly number[];
  /** How many observations each row stands for (a share's trials, a case weight). */
  weights?: readonly number[];
  maxIterations?: number;
  confidence?: number;
}

export interface GlmResult {
  family: GlmFamily;
  link: GlmLink;
  /** "Intercept" first, then the predictors. */
  names: string[];
  coefficients: number[];
  standardErrors: number[];
  /** z for a family with a fixed spread, t for one that estimates it. */
  statistics: number[];
  statisticKind: "z" | "t";
  pValues: number[];
  ciLow: number[];
  ciHigh: number[];
  n: number;
  dfResidual: number;
  dfNull: number;
  deviance: number;
  nullDeviance: number;
  dispersion: number;
  /** Null for the quasi families, which have no likelihood. */
  aic: number | null;
  logLikelihood: number | null;
  iterations: number;
  converged: boolean;
  /** Fitted means (on the scale of the outcome). */
  fitted: number[];
  linearPredictor: number[];
  devianceResiduals: number[];
  pearsonResiduals: number[];
  /** 1 − deviance / null deviance. */
  pseudoR2: number;
  /** The p-value of the deviance drop from the intercept-only model (chi-square, or F for an estimated spread is not reported here). */
  modelP: number;
}

export function glm(x: Matrix, y: readonly number[], options: GlmOptions): GlmResult {
  const family = options.family;
  const linkName = options.link ?? defaultLink(family);
  const known = GLM_FAMILIES.find((f) => f.value === family);
  if (!known) throw new Error(`Unknown family "${family}".`);
  if (!known.links.includes(linkName)) throw new Error(`The ${known.label} family does not use the ${linkName} link. Use ${known.links.join(", ")}.`);
  const fam = familyFunctions(family);
  const lnk = linkFunctions(linkName);
  const n = y.length;
  const weights = options.weights ?? new Array<number>(n).fill(1);
  const offset = options.offset ?? new Array<number>(n).fill(0);
  for (const v of y) {
    const why = fam.valid(v);
    if (why) throw new Error(`The ${known.label} family ${why}.`);
  }
  const design: Matrix = x.map((r) => [1, ...r]);
  const p = design[0]?.length ?? 1;
  if (n <= p) throw new Error(`The model needs more rows (${n}) than coefficients (${p}).`);

  const fitIteratively = (columns: Matrix): { beta: number[]; mu: number[]; eta: number[]; deviance: number; iterations: number; converged: boolean; cov: Matrix | null; pearson: number } => {
    const width = columns[0].length;
    let mu = y.map((v) => fam.start(v));
    let eta = mu.map((m) => lnk.link(m));
    let beta = new Array<number>(width).fill(0);
    let deviance = Number.POSITIVE_INFINITY;
    let cov: Matrix | null = null;
    let iterations = 0;
    let converged = false;
    for (; iterations < (options.maxIterations ?? 50); iterations++) {
      const d = eta.map((e) => lnk.derivative(e));
      const w = mu.map((m, i) => (weights[i] * d[i] * d[i]) / Math.max(fam.variance(m), 1e-300));
      const z = eta.map((e, i) => e - offset[i] + (y[i] - mu[i]) / d[i]);
      const xtx = Array.from({ length: width }, (_, a) => Array.from({ length: width }, (_, b) => columns.reduce((s, row, i) => s + w[i] * row[a] * row[b], 0)));
      const xtz = Array.from({ length: width }, (_, a) => columns.reduce((s, row, i) => s + w[i] * row[a] * z[i], 0));
      const next = choleskySolve(xtx, xtz);
      if (!next) throw new Error("The predictors move together exactly (or separate the outcome perfectly), so the model has no single answer. Remove one of them.");
      beta = next;
      cov = invert(xtx);
      eta = columns.map((row, i) => row.reduce((s, v, j) => s + v * beta[j], 0) + offset[i]);
      mu = eta.map((e) => lnk.inverse(e));
      if (family === "binomial" || family === "quasibinomial") mu = mu.map((m) => Math.min(1 - 1e-12, Math.max(1e-12, m)));
      if (family === "poisson" || family === "quasipoisson") mu = mu.map((m) => Math.max(m, 1e-12));
      const dev = y.reduce((s, v, i) => s + weights[i] * fam.deviance(v, mu[i]), 0);
      if (Math.abs(dev - deviance) / (Math.abs(dev) + 0.1) < 1e-10) {
        deviance = dev;
        converged = true;
        iterations++;
        break;
      }
      deviance = dev;
    }
    const pearson = y.reduce((s, v, i) => s + (weights[i] * (v - mu[i]) ** 2) / fam.variance(mu[i]), 0);
    return { beta, mu, eta, deviance, iterations, converged, cov, pearson };
  };

  const full = fitIteratively(design);
  // The intercept-only model: its deviance is the null deviance (with an offset it has to be fitted).
  const nullFit = fitIteratively(design.map(() => [1]));
  const dfResidual = n - p;
  const dispersion = fam.estimatedDispersion ? full.pearson / dfResidual : 1;
  const se = full.beta.map((_, j) => Math.sqrt(dispersion * (full.cov?.[j][j] ?? Number.NaN)));
  const stats = full.beta.map((b, j) => b / se[j]);
  const estimated = fam.estimatedDispersion;
  const pValues = stats.map((s) => (estimated ? 2 * tCdf(-Math.abs(s), dfResidual) : 2 * normalCdf(-Math.abs(s))));
  const confidence = options.confidence ?? 0.95;
  const crit = estimated ? -tInverse((1 - confidence) / 2, dfResidual) : normalInverse(1 - (1 - confidence) / 2, 0, 1);
  let logLikelihood: number | null = null;
  if (family === "poisson") logLikelihood = y.reduce((s, v, i) => s + weights[i] * (v * Math.log(full.mu[i]) - full.mu[i] - lgamma(v + 1)), 0);
  // For 0/1 outcomes; a share with many trials per row would also need the binomial coefficient, which AIC comparisons between models of the same data do not need.
  else if (family === "binomial") logLikelihood = y.reduce((s, v, i) => s + weights[i] * (v * Math.log(full.mu[i]) + (1 - v) * Math.log(1 - full.mu[i])), 0);
  else if (family === "gaussian") logLikelihood = (-n / 2) * (Math.log((2 * Math.PI * full.deviance) / n) + 1);
  else if (family === "gamma") {
    const disp = full.deviance / n;
    logLikelihood = y.reduce((s, v, i) => s + weights[i] * ((1 / disp) * Math.log(v / (full.mu[i] * disp)) - v / (full.mu[i] * disp) - Math.log(v) - lgamma(1 / disp)), 0);
  } else if (family === "inverse-gaussian") {
    const disp = full.deviance / n;
    logLikelihood = y.reduce((s, v, i) => s + weights[i] * (-0.5 * (Math.log(2 * Math.PI * disp * v ** 3) + (v - full.mu[i]) ** 2 / (disp * v * full.mu[i] ** 2))), 0);
  }
  // R counts the dispersion as a parameter of the families that estimate it by maximum likelihood (normal, gamma, inverse Gaussian).
  const extra = family === "gaussian" || family === "gamma" || family === "inverse-gaussian" ? 1 : 0;
  const aic = logLikelihood === null ? null : -2 * logLikelihood + 2 * (p + extra);
  const dfNull = n - 1;
  const deviance = full.deviance;
  const devianceResiduals = y.map((v, i) => Math.sign(v - full.mu[i]) * Math.sqrt(Math.max(0, weights[i] * fam.deviance(v, full.mu[i]))));
  const pearsonResiduals = y.map((v, i) => (Math.sqrt(weights[i]) * (v - full.mu[i])) / Math.sqrt(fam.variance(full.mu[i])));
  return {
    family,
    link: linkName,
    names: ["Intercept", ...(options.names ?? x[0]?.map((_, j) => `X${j + 1}`) ?? [])],
    coefficients: full.beta,
    standardErrors: se,
    statistics: stats,
    statisticKind: estimated ? "t" : "z",
    pValues,
    ciLow: full.beta.map((b, j) => b - crit * se[j]),
    ciHigh: full.beta.map((b, j) => b + crit * se[j]),
    n,
    dfResidual,
    dfNull,
    deviance,
    nullDeviance: nullFit.deviance,
    dispersion,
    aic,
    logLikelihood,
    iterations: full.iterations,
    converged: full.converged,
    fitted: full.mu,
    linearPredictor: full.eta,
    devianceResiduals,
    pearsonResiduals,
    pseudoR2: nullFit.deviance > 0 ? 1 - deviance / nullFit.deviance : Number.NaN,
    modelP: chiSquareRightTail(Math.max(0, (nullFit.deviance - deviance) / dispersion), p - 1),
  };
}

/** The mean of the outcome for new rows. */
export function predictGlm(result: Pick<GlmResult, "coefficients" | "link">, x: Matrix, offset?: readonly number[]): number[] {
  const lnk = linkFunctions(result.link);
  return x.map((row, i) => lnk.inverse(result.coefficients[0] + row.reduce((s, v, j) => s + v * result.coefficients[j + 1], 0) + (offset?.[i] ?? 0)));
}

