// dashboard/chartGenerators/shared/trendFit.ts
// Trend lines as a spreadsheet draws them: linear, polynomial (2–6), exponential, logarithmic and power fits of the values against 1, 2, 3 … (the position of
// each category), with an optional fixed intercept, the equation and R², and the fitted curve extended forwards and backwards by whole periods.
import type { ChartDataRow } from "../types";

export type TrendModel = "linear" | "polynomial2" | "polynomial3" | "polynomial4" | "polynomial5" | "polynomial6" | "exponential" | "logarithmic" | "power";

export interface TrendOptions {
  /** Force the curve through (0, intercept): Excel's "Set intercept". The fit is then made for the remaining terms only. */
  intercept?: number;
  /** Whole periods to carry the fitted curve past the last point, and before the first. */
  forward?: number;
  backward?: number;
}

export interface TrendFit {
  model: TrendModel;
  /** Coefficients, lowest power first for a polynomial: [c0, c1, c2 …]. Exponential: [a, b] for a·e^(b·x). Logarithmic: [a, b] for a + b·ln x. Power: [a, b] for a·x^b. */
  coefficients: number[];
  /** R², as Excel gives it: for an exponential or power line it is the R² of the straight line fitted to the logarithms. */
  r2: number;
  equation: string;
  /** The value of the curve at x (x = 1 is the first category). */
  at: (x: number) => number;
  /** Fitted values at x = 1 … n, then the `forward` periods after them, and the `backward` periods before the first (in order, nearest first). */
  fitted: number[];
  forward: number[];
  backward: number[];
  /** False when the data cannot support the model (a logarithm of zero or a negative); the line is then drawn flat at the mean. */
  supported: boolean;
}

/** Solves A·c = b by Gaussian elimination with partial pivoting; a singular system gives zeros for the free terms. */
export function solveSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    if (Math.abs(M[col][col]) < 1e-14) continue;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col] / M[col][col];
      for (let c = col; c <= n; c++) M[row][c] -= factor * M[col][c];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-14 ? 0 : row[n] / row[i]));
}

/** Least squares of y on the powers `powers` of x. With `fixed` (an intercept), the constant term is held and only the other powers are fitted. */
function polyFit(xs: number[], ys: number[], degree: number, fixed?: number): number[] {
  const first = fixed === undefined ? 0 : 1;
  const terms = degree + 1 - first;
  if (terms <= 0) return [fixed ?? 0];
  const XtX = Array.from({ length: terms }, () => new Array(terms).fill(0));
  const XtY = new Array(terms).fill(0);
  // centre and scale x so high powers stay well conditioned, then map the coefficients back
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  const scale = Math.max(...xs.map((v) => Math.abs(v - mean))) || 1;
  const t = fixed === undefined ? xs.map((v) => (v - mean) / scale) : xs.map((v) => v / Math.max(...xs.map(Math.abs)));
  const tScale = fixed === undefined ? scale : Math.max(...xs.map(Math.abs));
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i] - (fixed ?? 0);
    const powers = Array.from({ length: terms }, (_, p) => t[i] ** (p + first));
    for (let r = 0; r < terms; r++) {
      for (let c = 0; c < terms; c++) XtX[r][c] += powers[r] * powers[c];
      XtY[r] += powers[r] * y;
    }
  }
  const solved = solveSystem(XtX, XtY);
  // coefficients of the polynomial in t, lowest power first
  const inT = fixed === undefined ? solved : [fixed, ...solved];
  // t = (x − shift) / tScale  →  expand into powers of x
  const shift = fixed === undefined ? mean : 0;
  const out = new Array(inT.length).fill(0);
  for (let p = 0; p < inT.length; p++) {
    // inT[p] · ((x − shift) / tScale)^p = inT[p] / tScale^p · Σ_k C(p,k) x^k (−shift)^(p−k)
    let binom = 1;
    for (let k = 0; k <= p; k++) {
      out[k] += (inT[p] / tScale ** p) * binom * (-shift) ** (p - k);
      binom = (binom * (p - k)) / (k + 1);
    }
  }
  return out;
}

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / (v.length || 1);

function r2Of(ys: number[], predicted: number[], about: number): number {
  const sse = ys.reduce((s, y, i) => s + (y - predicted[i]) ** 2, 0);
  const sst = ys.reduce((s, y) => s + (y - about) ** 2, 0);
  return sst === 0 ? 1 : 1 - sse / sst;
}

const sig = (v: number): string => {
  if (!Number.isFinite(v)) return "0";
  if (v === 0) return "0";
  const a = Math.abs(v);
  return a >= 1e5 || a < 1e-3 ? v.toExponential(3).replace(/e\+?/, "e") : String(Number(v.toPrecision(5)));
};

const SUPERSCRIPT = ["", "", "²", "³", "⁴", "⁵", "⁶"];

function polynomialEquation(c: number[]): string {
  const terms: string[] = [];
  for (let p = c.length - 1; p >= 0; p--) {
    if (c[p] === 0 && c.length > 1) continue;
    const magnitude = sig(Math.abs(c[p]));
    const body = p === 0 ? magnitude : `${magnitude === "1" ? "" : magnitude}x${SUPERSCRIPT[p]}`;
    terms.push(`${terms.length === 0 ? (c[p] < 0 ? "−" : "") : c[p] < 0 ? " − " : " + "}${body}`);
  }
  return `y = ${terms.join("") || "0"}`;
}

export function trendFit(values: number[], model: TrendModel = "linear", options: TrendOptions = {}): TrendFit {
  const n = values.length;
  const xs = values.map((_, i) => i + 1);
  const avg = mean(values);
  const flat = (): TrendFit => {
    const at = () => avg;
    return { model, coefficients: [avg], r2: 0, equation: `y = ${sig(avg)}`, at, fitted: values.map(at), forward: [], backward: [], supported: false };
  };
  if (n < 2) return flat();
  const fixed = options.intercept;
  let at: (x: number) => number;
  let coefficients: number[];
  let equation: string;
  let predictedOnFitScale: number[];
  let r2: number;

  if (model === "exponential" || model === "power") {
    if (values.some((v) => v <= 0)) return flat();
    const lx = model === "power" ? xs.map(Math.log) : xs;
    const ly = values.map(Math.log);
    // y = a·e^(bx) or y = a·x^b are straight lines in the logarithms: ln y = ln a + b·(x or ln x)
    // (a power curve has no value at x = 0, so a fixed intercept applies to the exponential only)
    const line = polyFit(lx, ly, 1, model === "exponential" && fixed !== undefined && fixed > 0 ? Math.log(fixed) : undefined);
    const a = Math.exp(line[0]), b = line[1];
    coefficients = [a, b];
    at = model === "power" ? (x) => a * x ** b : (x) => a * Math.exp(b * x);
    equation = model === "power" ? `y = ${sig(a)}x^${sig(b)}` : `y = ${sig(a)}e^(${sig(b)}x)`;
    predictedOnFitScale = lx.map((x) => line[0] + b * x);
    r2 = r2Of(ly, predictedOnFitScale, model === "exponential" && fixed !== undefined && fixed > 0 ? line[0] : mean(ly));
  } else if (model === "logarithmic") {
    if (xs.some((x) => x <= 0)) return flat();
    const lx = xs.map(Math.log);
    const line = polyFit(lx, values, 1, fixed);
    coefficients = [line[0], line[1]];
    at = (x) => line[0] + line[1] * Math.log(x);
    equation = `y = ${sig(line[1])}ln(x) ${line[0] < 0 ? "−" : "+"} ${sig(Math.abs(line[0]))}`;
    r2 = r2Of(values, xs.map(at), fixed !== undefined ? fixed : avg);
  } else {
    const degree = model === "linear" ? 1 : Number(model.slice("polynomial".length));
    if (n <= degree) return flat();
    coefficients = polyFit(xs, values, degree, fixed);
    at = (x) => coefficients.reduce((s, c, p) => s + c * x ** p, 0);
    equation = polynomialEquation(coefficients);
    r2 = r2Of(values, xs.map(at), fixed !== undefined ? fixed : avg);
  }
  const forward = Array.from({ length: Math.max(0, options.forward ?? 0) }, (_, k) => at(n + 1 + k));
  const backward = Array.from({ length: Math.max(0, options.backward ?? 0) }, (_, k) => at(0 - k));
  return { model, coefficients, r2, equation, at, fitted: xs.map(at), forward, backward, supported: true };
}

export function trendFitOfData(data: readonly ChartDataRow[], measureKey: string, model: TrendModel, options: TrendOptions): TrendFit {
  return trendFit(data.map((d) => Number(d[measureKey]) || 0), model, options);
}

/** Emits D3 code that draws a trend curve (and the label with its equation and R²) over the line chart's own `x` and `y` scales, extended by `forward` and
 *  `backward` periods using the point scale's step. `index` places its label under the previous ones. */
export function trendOverlaySnippet(fit: TrendFit, color: string, label: string, flags: { equation: boolean; r2: boolean }, index = 0): string {
  const text = [label, flags.equation ? fit.equation : "", flags.r2 ? `R² = ${Number.isFinite(fit.r2) ? fit.r2.toFixed(4) : "–"}` : ""].filter(Boolean).join("  ·  ");
  return `
{
  const fitted = ${JSON.stringify(fit.fitted)}, forward = ${JSON.stringify(fit.forward)}, backward = ${JSON.stringify(fit.backward)};
  const step = x.step ? x.step() : 0;
  const firstX = x(data[0].name), lastX = x(data[data.length - 1].name);
  const pts = [
    ...backward.map((v, k) => ({ px: firstX - step * (k + 1), v })).reverse(),
    ...data.map((d, i) => ({ px: x(d.name), v: fitted[i] })),
    ...forward.map((v, k) => ({ px: lastX + step * (k + 1), v })),
  ];
  const gen = d3.line().x(d => d.px).y(d => y(d.v)).curve(d3.curveMonotoneX);
  g.append("path").attr("class", "trend-line").datum(pts).attr("fill", "none")
    .attr("stroke", "${color}").attr("stroke-width", 2).attr("stroke-dasharray", "6,3").attr("opacity", 0.85).attr("d", gen);
  g.append("text").attr("class", "trend-label").attr("x", 6).attr("y", 12 + ${index} * 12)
    .style("font-size", "9px").style("fill", "${color}").text(${JSON.stringify(text)});
}`.trim();
}
