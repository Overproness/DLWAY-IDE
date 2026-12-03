// dashboard/chartGenerators/shared/referenceLines.ts
// Tableau/Power BI-style reference lines (constant/average/median/min/max/percentile, with a label template), reference bands (shaded region between two
// computed values, or a distribution band: mean ± k standard deviations, a confidence interval of the mean, or a pair of percentiles), a box-plot overlay and a
// quadrant (an X and a Y line that cut a scatter into four) for cartesian charts. Values are resolved at generation time (TS side, from the already-aggregated
// `data`) so the emitted D3 just draws pre-computed positions — no runtime stats logic duplicated per chart type.
import { mean, percentileInc, sortedCopy, stdev } from "@/lib/stats/descriptive";
import { tInverseTwoTail } from "@/lib/stats/distributions";
import type { ChartDataRow } from "../types";
import { TEXT_DIM, TEXT_BRIGHT } from "./theme";

export type ReferenceStatType = "constant" | "average" | "median" | "min" | "max" | "percentile";
export type BandMode = "stat" | "stdev" | "ci" | "quantile";

export interface ReferenceLineSpec {
  id: string;
  /** A line, a shaded band, a box-plot overlay at the edge of the plot, or (scatter only) a quadrant. */
  kind: "line" | "band" | "box" | "quadrant";
  // line
  type?: ReferenceStatType;
  value?: number;
  /** 0–100, for type "percentile". */
  percentile?: number;
  /** Which axis the line stands on: y (a horizontal line, the default) or x (a vertical line; scatter only). */
  axis?: "x" | "y";
  /** The id of a number parameter that gives the value of a constant line (the line moves when the parameter does), and the same for the ends of a band and a quadrant's lines. */
  valueParam?: string;
  fromParam?: string;
  toParam?: string;
  xParam?: string;
  yParam?: string;
  // band
  fromType?: ReferenceStatType;
  fromValue?: number;
  fromPercentile?: number;
  toType?: ReferenceStatType;
  toValue?: number;
  toPercentile?: number;
  /** "stat": between two statistics (the default). "stdev": mean ± k standard deviations. "ci": a confidence interval of the mean. "quantile": between two percentiles. */
  bandMode?: BandMode;
  /** Standard deviations either side of the mean for bandMode "stdev" (default 1). */
  k?: number;
  /** Confidence for bandMode "ci", 0–1 (default 0.95). */
  confidence?: number;
  /** Percentiles for bandMode "quantile" (default 25 and 75). */
  lowQuantile?: number;
  highQuantile?: number;
  // quadrant: where the vertical (X) and horizontal (Y) line stand, and what each corner is called (top-left, top-right, bottom-left, bottom-right)
  xType?: ReferenceStatType;
  xValue?: number;
  xPercentile?: number;
  yType?: ReferenceStatType;
  yValue?: number;
  yPercentile?: number;
  quadrantLabels?: [string, string, string, string];
  // shared
  measureKey?: string;
  /** Label template — "{value}" is replaced with the resolved number. Lines only. */
  label?: string;
  color?: string;
}

interface ResolvedLine {
  id: string;
  kind: "line";
  value: number;
  axis: "x" | "y";
  color?: string;
  label?: string;
}
interface ResolvedBand {
  id: string;
  kind: "band";
  from: number;
  to: number;
  color?: string;
  label?: string;
}
interface ResolvedBox {
  id: string;
  kind: "box";
  q1: number;
  median: number;
  q3: number;
  /** The whiskers: the lowest and highest values within 1.5 × the interquartile range of the box. */
  low: number;
  high: number;
  outliers: number[];
  color?: string;
  label?: string;
}
interface ResolvedQuadrant {
  id: string;
  kind: "quadrant";
  x: number;
  y: number;
  labels: [string, string, string, string];
  color?: string;
}
export type ResolvedMark = ResolvedLine | ResolvedBand | ResolvedBox | ResolvedQuadrant;

/** The marks with every value that is taken from a parameter replaced by the parameter's value now (a parameter that is gone leaves the number the mark has). */
export function withParameterValues(specs: ReferenceLineSpec[] | undefined, parameters: readonly { id: string; currentValue: number | string }[]): ReferenceLineSpec[] | undefined {
  if (!specs || specs.length === 0 || parameters.length === 0) return specs;
  const valueOf = (id: string | undefined): number | undefined => {
    if (!id) return undefined;
    const n = Number(parameters.find((p) => p.id === id)?.currentValue);
    return Number.isFinite(n) ? n : undefined;
  };
  return specs.map((s) => {
    const value = valueOf(s.valueParam), from = valueOf(s.fromParam), to = valueOf(s.toParam), x = valueOf(s.xParam), y = valueOf(s.yParam);
    if ([value, from, to, x, y].every((v) => v === undefined)) return s;
    return {
      ...s,
      ...(value !== undefined ? { type: "constant" as const, value } : {}),
      ...(from !== undefined ? { fromType: "constant" as const, fromValue: from } : {}),
      ...(to !== undefined ? { toType: "constant" as const, toValue: to } : {}),
      ...(x !== undefined ? { xType: "constant" as const, xValue: x } : {}),
      ...(y !== undefined ? { yType: "constant" as const, yValue: y } : {}),
    };
  });
}

const valuesOf = (data: readonly ChartDataRow[], measureKey: string): number[] => data.map((d) => Number(d[measureKey]) || 0);

/** One statistic of some numbers: the constant given, or their average, median, minimum, maximum or a percentile (0–100, interpolated like PERCENTILE.INC). */
export function referenceStat(values: readonly number[], type: ReferenceStatType | undefined, constant?: number, percentile?: number): number {
  if (type === "constant" || !type) return constant ?? 0;
  if (values.length === 0) return 0;
  switch (type) {
    case "average":
      return mean(values);
    case "median":
      return percentileInc(sortedCopy(values), 0.5);
    case "min":
      return Math.min(...values);
    case "max":
      return Math.max(...values);
    case "percentile":
      return percentileInc(sortedCopy(values), Math.min(100, Math.max(0, percentile ?? 50)) / 100);
    default:
      return 0;
  }
}

/** The interval a band mode covers: mean ± k standard deviations, a confidence interval for the mean, or between two percentiles. */
export function distributionBand(values: readonly number[], mode: BandMode, spec: Pick<ReferenceLineSpec, "k" | "confidence" | "lowQuantile" | "highQuantile">): [number, number] {
  if (values.length === 0) return [0, 0];
  const m = mean(values);
  if (mode === "stdev") {
    const half = (spec.k ?? 1) * (stdev(values) || 0);
    return [m - half, m + half];
  }
  if (mode === "ci") {
    const n = values.length;
    if (n < 2) return [m, m];
    const half = tInverseTwoTail(1 - (spec.confidence ?? 0.95), n - 1) * (stdev(values) / Math.sqrt(n));
    return [m - half, m + half];
  }
  const sorted = sortedCopy(values);
  return [percentileInc(sorted, (spec.lowQuantile ?? 25) / 100), percentileInc(sorted, (spec.highQuantile ?? 75) / 100)];
}

/** The box of a box plot over some numbers: the quartiles, the whiskers (the furthest values within 1.5 × the interquartile range) and what lies beyond them. */
export function boxOf(values: readonly number[]): { q1: number; median: number; q3: number; low: number; high: number; outliers: number[] } {
  const sorted = sortedCopy(values);
  if (sorted.length === 0) return { q1: 0, median: 0, q3: 0, low: 0, high: 0, outliers: [] };
  const q1 = percentileInc(sorted, 0.25), median = percentileInc(sorted, 0.5), q3 = percentileInc(sorted, 0.75);
  const fence = 1.5 * (q3 - q1);
  const inside = sorted.filter((v) => v >= q1 - fence && v <= q3 + fence);
  return { q1, median, q3, low: inside[0], high: inside[inside.length - 1], outliers: sorted.filter((v) => v < q1 - fence || v > q3 + fence) };
}

export function resolveReferenceMarks(
  data: ChartDataRow[],
  specs: ReferenceLineSpec[] | undefined,
  defaultMeasureKey: string,
  /** The measure on a scatter's X axis: what a vertical line, and a quadrant's X, are worked out from. */
  xMeasureKey?: string,
): ResolvedMark[] {
  if (!specs || specs.length === 0) return [];
  return specs.map((spec): ResolvedMark => {
    const measureKey = spec.measureKey || defaultMeasureKey;
    const values = valuesOf(data, measureKey);
    if (spec.kind === "band") {
      const mode = spec.bandMode ?? "stat";
      const [from, to] = mode === "stat"
        ? [referenceStat(values, spec.fromType ?? "min", spec.fromValue, spec.fromPercentile), referenceStat(values, spec.toType ?? "average", spec.toValue, spec.toPercentile)]
        : distributionBand(values, mode, spec);
      return { id: spec.id, kind: "band", from, to, color: spec.color, label: spec.label };
    }
    if (spec.kind === "box") return { id: spec.id, kind: "box", ...boxOf(values), color: spec.color, label: spec.label };
    if (spec.kind === "quadrant") {
      const xValues = valuesOf(data, xMeasureKey ?? defaultMeasureKey);
      const labels = spec.quadrantLabels ?? ["Top left", "Top right", "Bottom left", "Bottom right"];
      return {
        id: spec.id, kind: "quadrant", color: spec.color, labels,
        x: referenceStat(xValues, spec.xType ?? "average", spec.xValue, spec.xPercentile),
        y: referenceStat(values, spec.yType ?? "average", spec.yValue, spec.yPercentile),
      };
    }
    const axis = spec.axis === "x" ? "x" : "y";
    const value = referenceStat(axis === "x" ? valuesOf(data, xMeasureKey ?? defaultMeasureKey) : values, spec.type ?? "average", spec.value, spec.percentile);
    const rounded = Math.round(value * 100) / 100;
    // toLocaleString adds thousands separators (e.g. 71599 -> "71,599") so a label template
    // like "Average Profit: {value}" reads the way Tableau/Power BI render it, not as a raw digit run.
    const label = spec.label ? spec.label.replace("{value}", rounded.toLocaleString("en-US")) : undefined;
    return { id: spec.id, kind: "line", value, axis, color: spec.color, label };
  });
}

/** Emits D3 code drawing resolved lines/bands/boxes/quadrants. Assumes `g`, `valScale`, `w`,
 *  `h`, and `horizontal` are already in scope — call this right after
 *  cartesianFrameSnippet's frame setup and before the series marks are drawn,
 *  so bars/lines paint on top of (not under) the reference marks. A vertical line on the
 *  X axis and a quadrant also need `x`, a linear scale (a scatter's). */
export function referenceMarksSnippet(resolved: ResolvedMark[]): string {
  if (resolved.length === 0) return "";
  return `
const refMarks = ${JSON.stringify(resolved)};
const refG = g.append("g").attr("class", "reference-marks");
refMarks.forEach(m => {
  if (m.kind === "band") {
    const y1 = valScale(m.from), y2 = valScale(m.to);
    refG.append("rect").attr("class", "reference-band")
      .attr("x", horizontal ? Math.min(valScale(m.from), valScale(m.to)) : 0)
      .attr("y", horizontal ? 0 : Math.min(y1, y2))
      .attr("width", horizontal ? Math.abs(valScale(m.to) - valScale(m.from)) : w)
      .attr("height", horizontal ? h : Math.abs(y2 - y1))
      .attr("fill", m.color || "${TEXT_DIM}").attr("opacity", 0.18);
    if (m.label) {
      refG.append("text")
        .attr("x", horizontal ? (valScale(m.from) + valScale(m.to)) / 2 : w - 4)
        .attr("y", horizontal ? 10 : Math.min(y1, y2) + 10)
        .attr("text-anchor", horizontal ? "middle" : "end")
        .style("font-size", "9px").style("fill", m.color || "${TEXT_DIM}")
        .text(m.label);
    }
  } else if (m.kind === "box") {
    // a box plot of the values of every mark, drawn in a strip along the end of the value axis
    const color = m.color || "${TEXT_BRIGHT}", along = (horizontal ? h : w) - 18, size = 12;
    const at = v => valScale(v);
    const box = refG.append("g").attr("class", "reference-box");
    if (horizontal) {
      box.append("line").attr("x1", at(m.low)).attr("x2", at(m.high)).attr("y1", along + size / 2).attr("y2", along + size / 2).attr("stroke", color);
      box.append("rect").attr("x", Math.min(at(m.q1), at(m.q3))).attr("width", Math.abs(at(m.q3) - at(m.q1))).attr("y", along).attr("height", size).attr("fill", color).attr("fill-opacity", 0.25).attr("stroke", color);
      box.append("line").attr("x1", at(m.median)).attr("x2", at(m.median)).attr("y1", along).attr("y2", along + size).attr("stroke", color).attr("stroke-width", 2);
      [m.low, m.high].forEach(v => box.append("line").attr("x1", at(v)).attr("x2", at(v)).attr("y1", along + 2).attr("y2", along + size - 2).attr("stroke", color));
      m.outliers.forEach(v => box.append("circle").attr("cx", at(v)).attr("cy", along + size / 2).attr("r", 2.5).attr("fill", "none").attr("stroke", color));
    } else {
      box.append("line").attr("x1", along + size / 2).attr("x2", along + size / 2).attr("y1", at(m.low)).attr("y2", at(m.high)).attr("stroke", color);
      box.append("rect").attr("x", along).attr("width", size).attr("y", Math.min(at(m.q1), at(m.q3))).attr("height", Math.abs(at(m.q3) - at(m.q1))).attr("fill", color).attr("fill-opacity", 0.25).attr("stroke", color);
      box.append("line").attr("x1", along).attr("x2", along + size).attr("y1", at(m.median)).attr("y2", at(m.median)).attr("stroke", color).attr("stroke-width", 2);
      [m.low, m.high].forEach(v => box.append("line").attr("x1", along + 2).attr("x2", along + size - 2).attr("y1", at(v)).attr("y2", at(v)).attr("stroke", color));
      m.outliers.forEach(v => box.append("circle").attr("cx", along + size / 2).attr("cy", at(v)).attr("r", 2.5).attr("fill", "none").attr("stroke", color));
    }
    if (m.label) box.append("text").attr("x", horizontal ? at(m.high) + 6 : along - 4).attr("y", horizontal ? along - 3 : at(m.high) - 4).attr("text-anchor", horizontal ? "start" : "end").style("font-size", "9px").style("fill", color).text(m.label);
  } else if (m.kind === "quadrant") {
    // the X line and the Y line cut the plot into four; each corner is named
    const color = m.color || "${TEXT_BRIGHT}", px = x(m.x), py = valScale(m.y);
    refG.append("line").attr("class", "quadrant-x").attr("x1", px).attr("x2", px).attr("y1", 0).attr("y2", h).attr("stroke", color).attr("stroke-width", 1.5).attr("stroke-dasharray", "5,3");
    refG.append("line").attr("class", "quadrant-y").attr("x1", 0).attr("x2", w).attr("y1", py).attr("y2", py).attr("stroke", color).attr("stroke-width", 1.5).attr("stroke-dasharray", "5,3");
    [[6, 12, "start", 0], [w - 6, 12, "end", 1], [6, h - 6, "start", 2], [w - 6, h - 6, "end", 3]].forEach(c =>
      refG.append("text").attr("class", "quadrant-label").attr("x", c[0]).attr("y", c[1]).attr("text-anchor", c[2]).style("font-size", "10px").style("font-weight", "600").style("opacity", 0.7).style("fill", color).text(m.labels[c[3]]));
  } else {
    const pos = m.axis === "x" ? x(m.value) : valScale(m.value);
    const vertical = m.axis === "x" || (m.axis === "y" && horizontal);
    refG.append("line").attr("class", "reference-line")
      .attr("x1", vertical ? pos : 0).attr("x2", vertical ? pos : w)
      .attr("y1", vertical ? 0 : pos).attr("y2", vertical ? h : pos)
      .attr("stroke", m.color || "${TEXT_BRIGHT}").attr("stroke-width", 1.5).attr("stroke-dasharray", "5,3");
    if (m.label) {
      refG.append("text")
        .attr("x", vertical ? pos + 4 : w - 4).attr("y", vertical ? 10 : pos - 4)
        .attr("text-anchor", vertical ? "start" : "end")
        .style("font-size", "9px").style("fill", m.color || "${TEXT_BRIGHT}")
        .text(m.label);
    }
  }
});`.trim();
}
