import { cartesianFrameSnippet, legendSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import { TEXT_BRIGHT, TEXT_DIM, BORDER, crossFilterEmitSnippet } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { StackedBar100ChartConfig } from "./types";

export function buildStackedBar100Code(data: ChartDataRow[], cfg: StackedBar100ChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 6);
  if (keys.length === 0) return `// 100% stacked bar needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const labelFontSize = Math.max(7, (cfg.fontSize ?? 10) - 2);

  const frame = cartesianFrameSnippet(data, keys, cfg.palette, {
    orientation: "horizontal",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain: [0, 100],
    percent: true,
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
  keys.forEach(k => row[k] = Math.abs(+d[k] || 0));
  const total = keys.reduce((s,k) => s + row[k], 0) || 1;
  keys.forEach(k => row[k] = (row[k] / total) * 100);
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
  .attr("y", seg => catScale(seg.data.name))
  .attr("height", catScale.bandwidth())
  .attr("x", seg => valScale(seg[0]))
  .attr("width", seg => Math.max(0, valScale(seg[1]) - valScale(seg[0])))
  .attr("opacity", ${op});

${showTooltip ? `
segs
  .on("mouseover", function(event, seg) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    segs.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.2);
    const orig = data.find(r => r.name === seg.data.name);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${seg.data.name}</div><span style="color:${TEXT_DIM}">\${seg.key}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${(seg[1]-seg[0]).toFixed(1)}%</span> <span style="color:${TEXT_DIM}">(\${fmt(+orig[seg.key]||0)})</span>\`, event);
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
segs.filter(seg => (seg[1] - seg[0]) > 6).each(function(seg) {
  d3.select(this.parentNode).append("text")
    .attr("x", (valScale(seg[0]) + valScale(seg[1])) / 2)
    .attr("y", catScale(seg.data.name) + catScale.bandwidth() / 2)
    .attr("text-anchor", "middle").attr("dy", "0.32em")
    .style("font-size", "${labelFontSize}px").style("fill", "#0f1117").style("font-weight", "600")
    .text((seg[1] - seg[0]).toFixed(0) + "%");
});` : ""}

${legendSnippet("keys", showLegend)}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "stacked-bar-100.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => d[h] ?? '').join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`100% stacked bar chart with \${keys.length} series across \${data.length} categories\`);
`.trim();
}
