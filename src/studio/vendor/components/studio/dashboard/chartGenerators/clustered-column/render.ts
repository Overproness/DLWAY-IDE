import { cartesianFrameSnippet, legendSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import { TEXT_BRIGHT, TEXT_DIM, BORDER, crossFilterEmitSnippet } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { ClusteredColumnChartConfig } from "./types";

export function buildClusteredColumnCode(data: ChartDataRow[], cfg: ClusteredColumnChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 4);
  if (keys.length === 0) return `// Clustered column needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const labelFontSize = Math.max(7, (cfg.fontSize ?? 10) - 2);

  const allVals = data.flatMap((d) => keys.map((k) => +d[k] || 0));
  const vMin = Math.min(0, ...allVals);
  const vMax = Math.max(...allVals, 0) || 1;
  const pad = (vMax - vMin) * 0.12 || 1;
  const valueDomain: [number, number] = [vMin, vMax + pad];

  const frame = cartesianFrameSnippet(data, keys, cfg.palette, {
    orientation: "vertical",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain,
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

const subScale = d3.scaleBand().domain(keys).range([0, catScale.bandwidth()]).padding(0.08);
const zeroY = valScale(0);

const flat = [];
data.forEach(d => keys.forEach((k, i) => flat.push({ cat: d.name, key: k, i, v: +d[k] || 0 })));

const bars = seriesG.selectAll(".bar")
  .data(flat)
  .join("rect")
  .attr("class", "bar interactive-mark")
  .attr("x", f => catScale(f.cat) + subScale(f.key))
  .attr("width", subScale.bandwidth())
  .attr("y", f => Math.min(valScale(f.v), zeroY))
  .attr("height", f => Math.max(1, Math.abs(valScale(f.v) - zeroY)))
  .attr("rx", 2)
  .attr("fill", f => COLORS[f.i % COLORS.length])
  .attr("opacity", ${op});

${showTooltip ? `
bars
  .on("mouseover", function(event, f) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    bars.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.2);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${f.cat}</div><span style="color:${TEXT_DIM}">\${f.key}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(f.v)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    bars.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

let selectedCat = null;
bars.on("click", function(event, f) {
  event.stopPropagation();
  selectedCat = selectedCat === f.cat ? null : f.cat;
  bars.attr("opacity", d => !selectedCat || d.cat === selectedCat ? ${op} : 0.15);
  __dlwayEmit("cross-filter", f.cat);
});
bars.on("contextmenu", function(event, f) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", f.cat);
});
svg_.on("click.deselect", () => { selectedCat = null; bars.attr("opacity", ${op}); });

${showLabels ? `
seriesG.selectAll(".bar-label").data(flat).join("text")
  .attr("class", "bar-label")
  .attr("x", f => catScale(f.cat) + subScale(f.key) + subScale.bandwidth() / 2)
  .attr("y", f => Math.min(valScale(f.v), zeroY) - 4)
  .attr("text-anchor", "middle")
  .style("font-size", "${labelFontSize}px").style("fill", "${TEXT_DIM}")
  .text(f => fmt(f.v));` : ""}

${legendSnippet("keys", showLegend)}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "clustered-column.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => d[h] ?? '').join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Clustered column chart with \${keys.length} series across \${data.length} categories\`);
`.trim();
}
