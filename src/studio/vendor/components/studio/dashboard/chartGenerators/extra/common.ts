// Shared pieces of the chart types in this folder (radar, lollipop, sankey, calendar …): the page set-up, the tooltip and the click/right-click
// behaviour every chart has, written once so each chart file only describes its marks. The code returned is the same kind of script every other
// generator makes — it runs in the dashboard's sandboxed frame, where `d3`, `svg`, `width` and `height` exist.
import { paletteSnippet, fmtSnippet, chartTextSnippet, titleSnippet, crossFilterEmitSnippet, TEXT_DIM, TEXT_BRIGHT } from "../shared/theme";
import { buildFmtSnippet, isDefaultFormat } from "../shared/format";
import type { CartesianFrameOptions } from "../shared/cartesian";
import type { VisualChartConfig } from "../types";

/** The number formatter every chart uses; swapped for the chart's own format by applyValueFormat, which looks for exactly this text. */
export function fmtCode(cfg: VisualChartConfig): string {
  return isDefaultFormat(cfg.displayUnit, cfg.numberFormat) ? fmtSnippet : buildFmtSnippet(cfg.displayUnit, cfg.numberFormat);
}

/** The tooltip, the escaping of names put into it, and the mouse behaviour of a mark. Needs `svg_` and the cross-filter function in scope. */
export function interactionSnippet(cfg: VisualChartConfig): string {
  const showTooltip = cfg.showTooltip ?? true;
  return `
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
// [label, value] rows; a label that is a measure's key is shown by its name.
const tipHtml = (title, rows) => tipCard({ title, rows: rows.map(r => ({ label: measureName(r[0]), value: r[1] })) });
${showTooltip ? `
const hover = (sel, html) => sel
  .on("mouseover.tip", (event, d) => showTip(html(d), event))
  .on("mousemove.tip", event => placeTip(event))
  .on("mouseout.tip", () => hideTip());` : "const hover = sel => sel;"}
let selectedName = null;
// A click picks (or drops) one name and cross-filters by it; a right click drills through. Marks that are lines are faded instead of outlined.
const select = (sel, nameOf, fade) => {
  const paint = () => {
    if (fade) sel.style("opacity", dd => selectedName === null || nameOf(dd) === selectedName ? null : 0.2);
    else sel.attr("stroke", dd => nameOf(dd) === selectedName ? "${TEXT_BRIGHT}" : "none").attr("stroke-width", dd => nameOf(dd) === selectedName ? 2 : 0);
  };
  sel.style("cursor", "pointer")
    .on("click", function (event, d) {
      event.stopPropagation();
      const name = nameOf(d);
      selectedName = selectedName === name ? null : name;
      paint();
      __dlwayEmit("cross-filter", name);
    })
    .on("contextmenu", function (event, d) {
      event.preventDefault();
      event.stopPropagation();
      __dlwayEmit("drillthrough", nameOf(d));
    });
  svg_.on("click.deselect", () => { selectedName = null; paint(); });
};`.trim();
}

/** The set-up of a chart that is not drawn on a cartesian frame: palette, number format, tooltip, the size of the svg and its title. */
export function plainFrame(cfg: VisualChartConfig, opts: { minWidth?: number; minHeight?: number } = {}): string {
  const showTooltip = cfg.showTooltip ?? true;
  return `
${paletteSnippet(cfg.palette)}
${fmtCode(cfg)}
${chartTextSnippet(showTooltip, cfg.measureLabels)}
const fontSize = ${cfg.fontSize ?? 10};
const svgWidth = Math.max(width, ${opts.minWidth ?? 260});
const svgHeight = Math.max(height, ${opts.minHeight ?? 200});
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
const titleH = ${cfg.title?.trim() ? 22 : 0};
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${interactionSnippet(cfg)}`.trim();
}

/** What a cartesian chart's frame is given from the chart's settings, plus what is particular to the chart. */
export function frameOptions(cfg: VisualChartConfig, own: Pick<CartesianFrameOptions, "valueDomain"> & Partial<CartesianFrameOptions>): CartesianFrameOptions {
  return {
    showTooltip: cfg.showTooltip ?? true,
    measureLabels: cfg.measureLabels,
    title: cfg.title,
    fontSize: cfg.fontSize,
    xAxisTitle: cfg.xAxisTitle,
    yAxisTitle: cfg.yAxisTitle,
    titleColor: cfg.titleColor,
    axisLabelColor: cfg.axisLabelColor,
    referenceMarks: cfg.referenceMarks,
    annotations: cfg.annotations,
    zoomEnabled: cfg.zoomEnabled,
    yAxisMin: cfg.yAxisMin,
    yAxisMax: cfg.yAxisMax,
    displayUnit: cfg.displayUnit,
    numberFormat: cfg.numberFormat,
    axisLabelMode: cfg.axisLabelMode,
    ...own,
  };
}

/** Message handlers that save the chart as an svg and copy its table as csv. `rows` is an expression for an array of arrays; `header` for the cells of the
 *  first row (a measure's key among them is written as its name). */
export function exportSnippet(file: string, header: string, rows: string): string {
  return `
window.addEventListener("message", function (e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = ${JSON.stringify(file)}; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const csvCell = v => { let s = String(v ?? ""); if (/^[=+\\-@]/.test(s)) s = "'" + s; return /[",\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const table = [[${header}].map(measureName)].concat(${rows});
    navigator.clipboard.writeText(table.map(r => r.map(csvCell).join(",")).join("\\n")).catch(() => {});
  }
});`.trim();
}

/** A swatch legend across the top, one entry per series, that never runs past the visible width (theme.ts legendRow); nothing for a single series. */
export function legendCode(keysExpr = "keys", yExpr = "titleH + 4"): string {
  return `
if (${keysExpr}.length > 1) {
  legendRow(svg_.append("g").attr("transform", "translate(12," + ((${yExpr}) + 9) + ")"),
    ${keysExpr}.map((k, i) => ({ label: measureName(k), color: COLORS[i % COLORS.length], swatch: "square" })),
    { maxWidth: Math.min(svgWidth, width) - 24 });
}`.trim();
}

/** The values of every measure of every row, for working out the range a chart needs. */
export function numbers(data: readonly Record<string, unknown>[], keys: readonly string[]): number[] {
  const out: number[] = [];
  for (const row of data) for (const key of keys) {
    const v = Number(row[key]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

/** The message a chart shows when it cannot be drawn from what is on its shelves. */
export function needs(message: string): string {
  return `d3.select(svg).attr("width", Math.max(width, 200)).attr("height", Math.max(height, 80));
d3.select(svg).selectAll("*").remove();
d3.select(svg).append("text").attr("x", 12).attr("y", 28).style("font-size", "12px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(message)});`;
}
