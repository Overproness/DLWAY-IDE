// dashboard/chartGenerators/shared/trend.ts
// Trend line (linear regression), moving average, and a naive linear forecast
// with a ± stdev confidence band — all computed at generation time (TS side,
// plain least-squares over the already-aggregated `data`), matching how
// applySortOrder pre-computes rather than emitting runtime stats logic.
import type { ChartDataRow } from "../types";
import { TEXT_DIM } from "./theme";
import type { TrendModel } from "./trendFit";

export type TrendLineModel = TrendModel;
export type ForecastModel = "linear" | "exponential-smoothing" | "moving-average";

function linearRegression(values: number[]): { slope: number; intercept: number } {
  const n = values.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  const xMean = (n - 1) / 2;
  const yMean = values.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (values[i] - yMean);
    den += (i - xMean) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = yMean - slope * xMean;
  return { slope, intercept };
}

/** Solves a small (n x n, n <= 4) linear system via Gaussian elimination with partial pivoting —
 *  used for polynomial least-squares, where the "system" is the normal equations. */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    if (Math.abs(M[col][col]) < 1e-12) continue;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col] / M[col][col];
      for (let c = col; c <= n; c++) M[row][c] -= factor * M[col][c];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]));
}

/** Least-squares polynomial fit of `values` (y) against index (x = 0..n-1), degree 2 or 3.
 *  Builds and solves the normal equations XtX * coeffs = XtY directly (small, fixed-size
 *  system — a full SVD/QR solver would be overkill for a degree-2/3 fit over a chart's points). */
function polynomialRegression(values: number[], degree: 2 | 3): number[] {
  const n = values.length;
  const terms = degree + 1;
  const XtX: number[][] = Array.from({ length: terms }, () => new Array(terms).fill(0));
  const XtY: number[] = new Array(terms).fill(0);
  for (let i = 0; i < n; i++) {
    const powers = Array.from({ length: terms }, (_, p) => i ** p);
    for (let r = 0; r < terms; r++) {
      for (let c = 0; c < terms; c++) XtX[r][c] += powers[r] * powers[c];
      XtY[r] += powers[r] * values[i];
    }
  }
  return solveLinearSystem(XtX, XtY); // [c0, c1, c2, ...] for c0 + c1*x + c2*x^2 + ...
}

/** Trend-line values, one per data point, aligned to the same x positions. Non-linear models
 *  fall back to a flat line at the series mean when the data can't support them (e.g. log/exp
 *  need positive values), rather than producing NaN/Infinity points. */
export function computeTrendLine(data: ChartDataRow[], measureKey: string, model: TrendLineModel = "linear"): number[] {
  const values = data.map((d) => Number(d[measureKey]) || 0);
  const n = values.length;
  const mean = values.reduce((s, v) => s + v, 0) / (n || 1);

  if (model === "polynomial2" || model === "polynomial3") {
    const coeffs = polynomialRegression(values, model === "polynomial2" ? 2 : 3);
    return values.map((_, i) => coeffs.reduce((s, c, p) => s + c * i ** p, 0));
  }
  if (model === "exponential") {
    if (values.some((v) => v <= 0)) return values.map(() => mean);
    const { slope, intercept } = linearRegression(values.map((v) => Math.log(v)));
    return values.map((_, i) => Math.exp(intercept + slope * i));
  }
  if (model === "logarithmic") {
    const logX = values.map((_, i) => Math.log(i + 1));
    const xMean = logX.reduce((s, v) => s + v, 0) / (n || 1);
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) { num += (logX[i] - xMean) * (values[i] - mean); den += (logX[i] - xMean) ** 2; }
    const slope = den === 0 ? 0 : num / den;
    const intercept = mean - slope * xMean;
    return values.map((_, i) => intercept + slope * Math.log(i + 1));
  }
  const { slope, intercept } = linearRegression(values);
  return values.map((_, i) => slope * i + intercept);
}

/** Rolling-window mean, one per data point (window shrinks at the start). */
export function computeMovingAverage(data: ChartDataRow[], measureKey: string, window: number): number[] {
  const values = data.map((d) => Number(d[measureKey]) || 0);
  return values.map((_, i) => {
    const start = Math.max(0, i - window + 1);
    const slice = values.slice(start, i + 1);
    return slice.reduce((s, v) => s + v, 0) / slice.length;
  });
}

export interface ForecastResult {
  values: number[]; // one per forecast period
  lo: number[];
  hi: number[];
}

/** Projects `periods` values past the end of the series, plus a ± band scaled by
 *  `confidenceMultiplier` × the residual stdev (1 = ~68% band, ~2 = ~95%, matching how
 *  Tableau's forecast prediction-interval widths are commonly described).
 *  - "linear": least-squares extrapolation (the original/default behavior).
 *  - "moving-average": flat projection at the mean of the last min(5, n) points.
 *  - "exponential-smoothing": simple (single) exponential smoothing, alpha = 0.3 — the
 *    smoothed level is a flat forecast, which is standard SES behavior (no trend component). */
export function computeForecast(
  data: ChartDataRow[],
  measureKey: string,
  periods: number,
  model: ForecastModel = "linear",
  confidenceMultiplier = 1,
): ForecastResult {
  const values = data.map((d) => Number(d[measureKey]) || 0);
  const n = values.length;

  let project: (stepsAhead: number) => number;
  let residuals: number[];

  if (model === "moving-average") {
    const windowSize = Math.min(5, n) || 1;
    const level = values.slice(-windowSize).reduce((s, v) => s + v, 0) / windowSize;
    project = () => level;
    residuals = values.map(() => 0);
    // Residuals against the SAME rolling window the forecast uses, so the confidence band
    // reflects how much the series actually varies within that window rather than being zero.
    for (let i = 0; i < n; i++) {
      const start = Math.max(0, i - windowSize + 1);
      const slice = values.slice(start, i + 1);
      const localMean = slice.reduce((s, v) => s + v, 0) / slice.length;
      residuals[i] = values[i] - localMean;
    }
  } else if (model === "exponential-smoothing") {
    const alpha = 0.3;
    let level = values[0] ?? 0;
    const smoothed: number[] = [level];
    for (let i = 1; i < n; i++) { level = alpha * values[i] + (1 - alpha) * level; smoothed.push(level); }
    project = () => level;
    residuals = values.map((v, i) => v - smoothed[i]);
  } else {
    const { slope, intercept } = linearRegression(values);
    project = (stepsAhead: number) => slope * (n - 1 + stepsAhead) + intercept;
    residuals = values.map((v, i) => v - (slope * i + intercept));
  }

  const variance = residuals.reduce((s, r) => s + r * r, 0) / (n || 1);
  const stdev = Math.sqrt(variance) * confidenceMultiplier;
  const fVals: number[] = [];
  const lo: number[] = [];
  const hi: number[] = [];
  for (let i = 1; i <= periods; i++) {
    const v = project(i);
    fVals.push(v);
    lo.push(v - stdev);
    hi.push(v + stdev);
  }
  return { values: fVals, lo, hi };
}

/** Emits D3 code drawing a dashed overlay line for pre-computed values aligned
 *  to the existing `x`/`y` scales and `data` array (trend line / moving avg). */
export function overlayLineSnippet(varName: string, values: number[], color: string, label: string): string {
  return `
{
  const ${varName} = ${JSON.stringify(values)};
  const pts = data.map((d, i) => ({ name: d.name, v: ${varName}[i] }));
  const gen = d3.line().x(d => x(d.name)).y(d => y(d.v)).curve(d3.curveMonotoneX);
  g.append("path").datum(pts).attr("fill", "none")
    .attr("stroke", "${color}").attr("stroke-width", 2).attr("stroke-dasharray", "6,3")
    .attr("opacity", 0.85).attr("d", gen);
  if (pts.length) {
    const last = pts[pts.length - 1];
    g.append("text").attr("x", x(last.name) + 6).attr("y", y(last.v))
      .style("font-size", "9px").style("fill", "${color}").text(${JSON.stringify(label)});
  }
}`.trim();
}

/** Emits D3 code drawing a forecast continuation (dashed line + shaded band)
 *  past the last real data point, using the point scale's step size to place
 *  synthetic positions beyond the domain — doesn't touch the real series/x
 *  domain, so it can't regress any existing line-chart behavior. Caller must
 *  have widened `w`/`svgWidth` to leave room (see line/render.ts). */
export function forecastOverlaySnippet(forecast: ForecastResult, color: string): string {
  if (forecast.values.length === 0) return "";
  return `
{
  const fVals = ${JSON.stringify(forecast.values)};
  const fLo = ${JSON.stringify(forecast.lo)};
  const fHi = ${JSON.stringify(forecast.hi)};
  const lastReal = data[data.length - 1];
  const step = x.step();
  const baseX = x(lastReal.name);
  const baseY = y(+lastReal[keys[0]] || 0);
  const fPoints = fVals.map((v, i) => ({ px: baseX + step * (i + 1), v, lo: fLo[i], hi: fHi[i] }));
  const bandArea = d3.area()
    .x(d => d.px).y0(d => y(d.lo)).y1(d => y(d.hi)).curve(d3.curveMonotoneX);
  g.append("path")
    .datum([{ px: baseX, v: +lastReal[keys[0]] || 0, lo: +lastReal[keys[0]] || 0, hi: +lastReal[keys[0]] || 0 }, ...fPoints])
    .attr("fill", "${color}").attr("opacity", 0.12).attr("d", bandArea);
  const fLine = d3.line().x(d => d.px).y(d => y(d.v)).curve(d3.curveMonotoneX);
  g.append("path")
    .datum([{ px: baseX, v: baseY !== undefined ? +lastReal[keys[0]] || 0 : 0 }, ...fPoints])
    .attr("fill", "none").attr("stroke", "${color}").attr("stroke-width", 2)
    .attr("stroke-dasharray", "4,3").attr("d", fLine);
  g.selectAll(".forecast-dot").data(fPoints).join("circle")
    .attr("class", "forecast-dot")
    .attr("cx", d => d.px).attr("cy", d => y(d.v)).attr("r", 3)
    .attr("fill", "${color}").attr("stroke", "#0f1117").attr("stroke-width", 1);
  g.append("text").attr("x", baseX).attr("y", 12)
    .style("font-size", "9px").style("fill", "${TEXT_DIM}").text("Forecast →");
}`.trim();
}
