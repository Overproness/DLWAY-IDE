// dashboard/chartGenerators/shared/errorBars.ts
// Error bars and confidence bands on column, bar and line charts. The size of the bar comes from the spread of the rows behind each mark (standard deviation,
// standard error, a confidence interval of the mean), from a fixed amount or a percentage of the value, or from another measure of the same row. The numbers are
// worked out here, at generation time, from the raw records; the emitted D3 draws them.
import { standardError, stdev } from "@/lib/stats/descriptive";
import { tInverseTwoTail } from "@/lib/stats/distributions";
import type { ChartDataRow } from "../types";
import { TEXT_BRIGHT } from "./theme";

export type ErrorBarKind = "stdev" | "stderr" | "ci" | "percent" | "fixed" | "field";

export interface ErrorBarSpec {
  kind: ErrorBarKind;
  /** stdev: how many standard deviations (default 1). stderr: how many standard errors (default 1). percent: the percentage. fixed: the amount. */
  value?: number;
  /** ci: 0–1 (default 0.95). */
  confidence?: number;
  /** field: the measure, in the same row, that holds the size of the bar. */
  field?: string;
  /** Bars with caps (the default), or a shaded band (lines only). */
  style?: "bars" | "band";
  /** Which measure it belongs to; the chart's first measure when not set. */
  measureKey?: string;
  color?: string;
}

export interface ResolvedErrorBar {
  name: string;
  value: number;
  low: number;
  high: number;
}

/** The rows' values of one measure for each category: the numbers an error bar's spread is worked out from. */
function groupValues(raw: readonly Record<string, unknown>[], groupField: string | null | undefined, key: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!groupField) return out;
  for (const row of raw) {
    const v = Number(row[key]);
    if (row[key] === null || row[key] === undefined || row[key] === "" || !Number.isFinite(v)) continue;
    const name = String(row[groupField] ?? "");
    const list = out.get(name);
    if (list) list.push(v); else out.set(name, [v]);
  }
  return out;
}

/** The half-width of the bar around one mark. */
export function errorHalfWidth(spec: ErrorBarSpec, mark: number, rows: readonly number[], row: Record<string, unknown>): number {
  switch (spec.kind) {
    case "fixed":
      return Math.abs(spec.value ?? 0);
    case "percent":
      return Math.abs(mark) * Math.abs(spec.value ?? 0) / 100;
    case "field":
      return spec.field ? Math.abs(Number(row[spec.field]) || 0) : 0;
    case "stdev":
      return rows.length > 1 ? (spec.value ?? 1) * stdev(rows) : 0;
    case "stderr":
      return rows.length > 1 ? (spec.value ?? 1) * standardError(rows) : 0;
    case "ci":
      return rows.length > 1 ? tInverseTwoTail(1 - (spec.confidence ?? 0.95), rows.length - 1) * standardError(rows) : 0;
    default:
      return 0;
  }
}

export function resolveErrorBars(
  data: readonly ChartDataRow[],
  raw: readonly Record<string, unknown>[],
  groupField: string | null | undefined,
  defaultKey: string,
  spec: ErrorBarSpec,
): ResolvedErrorBar[] {
  const key = spec.measureKey || defaultKey;
  const needsRows = spec.kind === "stdev" || spec.kind === "stderr" || spec.kind === "ci";
  const grouped = needsRows ? groupValues(raw, groupField, key) : new Map<string, number[]>();
  return data.map((d) => {
    const value = Number(d[key]) || 0;
    const half = errorHalfWidth(spec, value, grouped.get(String(d.name)) ?? [], d);
    return { name: String(d.name), value, low: value - half, high: value + half };
  });
}

/** Emits D3 code drawing the bars (or the band) on a cartesian chart. `pos` is code for a function from a category name to its position along the category axis;
 *  `valScale`, `horizontal` and `seriesG` must be in scope. */
export function errorBarsSnippet(resolved: ResolvedErrorBar[], spec: ErrorBarSpec, pos: string): string {
  if (resolved.length === 0) return "";
  const color = spec.color || TEXT_BRIGHT;
  return `
(function () {
  const errBars = ${JSON.stringify(resolved)};
  const at = ${pos};
  const errG = seriesG.append("g").attr("class", "error-bars");
  ${spec.style === "band" ? `
  const area = horizontal
    ? d3.area().y(e => at(e.name)).x0(e => valScale(e.low)).x1(e => valScale(e.high))
    : d3.area().x(e => at(e.name)).y0(e => valScale(e.low)).y1(e => valScale(e.high));
  errG.append("path").attr("class", "error-band").datum(errBars.filter(e => e.high !== e.low)).attr("d", area).attr("fill", "${color}").attr("opacity", 0.2);` : `
  const cap = 4;
  errBars.filter(e => e.high !== e.low).forEach(e => {
    const p = at(e.name), a = valScale(e.low), b = valScale(e.high);
    errG.append("line").attr("class", "error-bar").attr("x1", horizontal ? a : p).attr("x2", horizontal ? b : p).attr("y1", horizontal ? p : a).attr("y2", horizontal ? p : b)
      .attr("stroke", "${color}").attr("stroke-width", 1.5);
    [a, b].forEach(q => errG.append("line").attr("class", "error-cap")
      .attr("x1", horizontal ? q : p - cap).attr("x2", horizontal ? q : p + cap).attr("y1", horizontal ? p - cap : q).attr("y2", horizontal ? p + cap : q)
      .attr("stroke", "${color}").attr("stroke-width", 1.5));
  });`}
})();`.trim();
}
