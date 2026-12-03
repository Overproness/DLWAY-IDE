// dashboard/chartGenerators/shared/annotations.ts
// Tableau/Power BI-style point annotations — a marker + callout label pinned to one specific
// data point (e.g. "highest sales month", "sales dropped >20% here"), distinct from
// referenceLines.ts's whole-chart threshold lines/bands.
import type { ChartDataRow } from "../types";
import { TEXT_BRIGHT, PANEL_BG, BORDER } from "./theme";

export interface AnnotationSpec {
  id: string;
  /** The category-axis value (a data row's `name`) this annotation points at. */
  categoryValue: string;
  /** Measure whose value on that row sets the marker's position along the value axis; falls
   *  back to the chart's first measure when omitted. */
  measureKey?: string;
  text: string;
  color?: string;
}

interface ResolvedAnnotation {
  id: string;
  categoryValue: string;
  value: number;
  text: string;
  color?: string;
}

export function resolveAnnotations(
  data: ChartDataRow[],
  specs: AnnotationSpec[] | undefined,
  defaultMeasureKey: string,
): ResolvedAnnotation[] {
  if (!specs || specs.length === 0) return [];
  const out: ResolvedAnnotation[] = [];
  for (const spec of specs) {
    const row = data.find((d) => d.name === spec.categoryValue);
    if (!row) continue;
    const key = spec.measureKey || defaultMeasureKey;
    out.push({ id: spec.id, categoryValue: spec.categoryValue, value: Number(row[key]) || 0, text: spec.text, color: spec.color });
  }
  return out;
}

/** Emits D3 code drawing resolved annotations as a small ring + callout label at
 *  (categoryValue, value) on the shared cartesian frame. Assumes `g`, `catScale`, `valScale`,
 *  `horizontal` are already in scope (same contract as referenceMarksSnippet) — call it right
 *  after that so annotations layer above reference lines/bands but below the series marks. */
export function annotationsSnippet(resolved: ResolvedAnnotation[]): string {
  if (resolved.length === 0) return "";
  return `
const annotationMarks = ${JSON.stringify(resolved)};
const annoG = g.append("g").attr("class", "annotations");
annotationMarks.forEach(a => {
  const catPos = catScale(a.categoryValue);
  if (catPos === undefined) return;
  const bw = catScale.bandwidth ? catScale.bandwidth() : 0;
  const cx = horizontal ? valScale(a.value) : catPos + bw / 2;
  const cy = horizontal ? catPos + bw / 2 : valScale(a.value);
  const color = a.color || "${TEXT_BRIGHT}";
  annoG.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 4)
    .attr("fill", "none").attr("stroke", color).attr("stroke-width", 2);
  const labelY = cy - 10;
  const label = annoG.append("text").attr("x", cx).attr("y", labelY)
    .attr("text-anchor", "middle").style("font-size", "9px").style("font-weight", "600").style("fill", color)
    .text(a.text);
  const bbox = label.node().getBBox();
  annoG.insert("rect", () => label.node())
    .attr("x", bbox.x - 3).attr("y", bbox.y - 2).attr("width", bbox.width + 6).attr("height", bbox.height + 4)
    .attr("rx", 3).attr("fill", "${PANEL_BG}").attr("stroke", "${BORDER}").attr("stroke-width", 0.5);
  annoG.append("line").attr("x1", cx).attr("y1", cy - 5).attr("x2", cx).attr("y2", labelY + 4)
    .attr("stroke", color).attr("stroke-width", 1).attr("stroke-dasharray", "2,2");
});`.trim();
}
