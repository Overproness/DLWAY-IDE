import { cartesianFrameSnippet, legendSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import { TEXT_BRIGHT, TEXT_DIM, BORDER, crossFilterEmitSnippet } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { StackedColumnChartConfig } from "./types";

export function buildStackedColumnCode(
  data: ChartDataRow[],
  cfg: StackedColumnChartConfig,
  percent: boolean,
): string {
  const keys = cfg.measureKeys.slice(0, 6);
  if (keys.length === 0) return `// Stacked column needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const labelFontSize = Math.max(7, (cfg.fontSize ?? 10) - 2);

  const negSums = data.map((d) => keys.reduce((s, k) => s + Math.min(0, +d[k] || 0), 0));
  const posSums = data.map((d) => keys.reduce((s, k) => s + Math.max(0, +d[k] || 0), 0));
  const valueDomain: [number, number] = percent
    ? [0, 100]
    : [Math.min(0, ...negSums), (Math.max(...posSums, 0) || 1) * 1.08];
  const valueDisplayExpr = percent ? `val.toFixed(1) + "%"` : `fmt(val)`;
  const segLabelExpr = percent ? `fmt(seg[1] - seg[0]) + "%"` : `fmt(seg[1] - seg[0])`;

  const frame = cartesianFrameSnippet(data, keys, cfg.palette, {
    orientation: "vertical",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain,
    valueTicks: percent ? 5 : 5,
    percent,
    showTooltip,
    extraTopMargin: keys.length > 1 && showLegend ? 14 : 0,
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
  });

  return `
${frame}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}

const rawRows = data.map(d => {
  const row = { name: d.name };
  keys.forEach(k => row[k] = +d[k] || 0);
  ${percent ? `
  const total = keys.reduce((s,k) => s + Math.abs(row[k]), 0) || 1;
  keys.forEach(k => row[k] = (row[k] / total) * 100);
  ` : ""}
  return row;
});
const stackGen = d3.stack().keys(keys);
const series = stackGen(rawRows);

const layers = seriesG.selectAll(".layer")
  .data(series)
  .join("g")
  .attr("class", "layer")
  .attr("fill", (s, i) => COLORS[i % COLORS.length]);

const segs = layers.selectAll("rect")
  .data(s => s.map(seg => ({ ...seg, key: s.key })))
  .join("rect")
  .attr("class", "interactive-mark")
  .attr("x", seg => catScale(seg.data.name))
  .attr("width", catScale.bandwidth())
  .attr("y", seg => valScale(seg[1]))
  .attr("height", seg => Math.max(0, valScale(seg[0]) - valScale(seg[1])))
  .attr("opacity", ${op});

${showTooltip ? `
segs
  .on("mouseover", function(event, seg) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    segs.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.2);
    const raw = rawRows.find(r => r.name === seg.data.name);
    const val = raw[seg.key];
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${seg.data.name}</div><span style="color:${TEXT_DIM}">\${seg.key}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${${valueDisplayExpr}}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    segs.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

let selectedCat = null;
segs.on("click", function(event, seg) {
  event.stopPropagation();
  selectedCat = selectedCat === seg.data.name ? null : seg.data.name;
  segs.attr("opacity", s => !selectedCat || s.data.name === selectedCat ? ${op} : 0.15);
  __dlwayEmit("cross-filter", seg.data.name);
});
segs.on("contextmenu", function(event, seg) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", seg.data.name);
});
svg_.on("click.deselect", () => { selectedCat = null; segs.attr("opacity", ${op}); });

${showLabels ? `
segs.filter(seg => (seg[1] - seg[0]) > 0.06 * valDomain[1]).each(function(seg) {
  d3.select(this.parentNode).append("text")
    .attr("x", catScale(seg.data.name) + catScale.bandwidth() / 2)
    .attr("y", (valScale(seg[0]) + valScale(seg[1])) / 2)
    .attr("text-anchor", "middle").attr("dy", "0.32em")
    .style("font-size", "${labelFontSize}px").style("fill", "#0f1117").style("font-weight", "600")
    .text(${segLabelExpr});
});` : ""}

${legendSnippet("keys", showLegend)}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "stacked-column.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => d[h] ?? '').join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Stacked column chart with \${keys.length} series across \${data.length} categories\`);
`.trim();
}
