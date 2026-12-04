import { cartesianFrameSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import { TEXT_BRIGHT, TEXT_DIM, BORDER, categoryColorsSnippet, crossFilterEmitSnippet } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { ColumnChartConfig } from "./types";

export function buildColumnCode(data: ChartDataRow[], cfg: ColumnChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Column chart needs at least one measure`;

  data = applySortOrder(data, key, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const secondaryKey = cfg.showSecondaryLabel ? cfg.measureKeys[1] : undefined;
  const showTooltip = cfg.showTooltip ?? true;
  const labelFontSize = Math.max(8, (cfg.fontSize ?? 10) - 1);

  const vals = data.map((d) => +d[key] || 0);
  const vMin = Math.min(0, ...vals);
  const vMax = Math.max(...vals, 0) || 1;
  const pad = (vMax - vMin) * 0.12 || 1;
  const valueDomain: [number, number] = [vMin, vMax + pad];

  const frame = cartesianFrameSnippet(data, [key], cfg.palette, {
    orientation: "vertical",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain,
    showTooltip,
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
${categoryColorsSnippet(cfg.categoryColors)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}

const key = ${JSON.stringify(key)};
// What the value is called on screen: the key of "Number of rows" is internal.
const keyLabel = ${JSON.stringify(cfg.measureLabels?.[key] ?? key)};
const secondaryKey = ${JSON.stringify(secondaryKey ?? null)};
const barsData = data.map(d => ({ name: d.name, v: +d[key] || 0, v2: secondaryKey ? (+d[secondaryKey] || 0) : null }));
const bw = catScale.bandwidth();
const zeroY = valScale(0);

const bars = seriesG.selectAll(".bar")
  .data(barsData)
  .join("rect")
  .attr("class", "bar interactive-mark")
  .attr("x", d => catScale(d.name))
  .attr("width", bw)
  .attr("y", d => Math.min(valScale(d.v), zeroY))
  .attr("height", d => Math.max(1, Math.abs(valScale(d.v) - zeroY)))
  .attr("rx", 3)
  // One colour for every bar, unless the person asked for a different one each (or chose one for a bar).
  .attr("fill", (d, i) => categoryColor(d.name, ${cfg.varyColors ? "COLORS[i % COLORS.length]" : "COLORS[0]"}))
  .attr("opacity", ${op});

${showTooltip ? `
bars
  .on("mouseover", function(event, d) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    bars.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.25);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div><span style="color:${TEXT_DIM}">\${keyLabel}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.v)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    bars.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

// ── click selection (+ cross-filter) / right-click (drill-through) ──────────
let selectedName = null;
bars.on("click", function(event, d) {
  event.stopPropagation();
  selectedName = selectedName === d.name ? null : d.name;
  bars.attr("stroke", dd => dd.name === selectedName ? "${TEXT_BRIGHT}" : "none")
    .attr("stroke-width", dd => dd.name === selectedName ? 2 : 0);
  __dlwayEmit("cross-filter", d.name);
});
bars.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", d.name);
});
svg_.on("click.deselect", () => { selectedName = null; bars.attr("stroke", "none"); });

${showLabels ? `
seriesG.selectAll(".bar-label").data(barsData).join("text")
  .attr("class", "bar-label")
  .attr("x", d => catScale(d.name) + bw / 2)
  .attr("y", d => Math.min(valScale(d.v), zeroY) - 6)
  .attr("text-anchor", "middle")
  .style("font-size", "${labelFontSize}px").style("fill", "${TEXT_DIM}")
  .text(d => d.v2 !== null ? \`\${fmt(d.v)} (\${fmt(d.v2)})\` : fmt(d.v));` : ""}

// ── keyboard navigation ───────────────────────────────────────────────────────
let focusIdx = -1;
d3.select(window).on("keydown.column", function(event) {
  if (!["ArrowLeft", "ArrowRight", "Escape"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") { focusIdx = -1; hideTip(); bars.attr("opacity", ${op}); return; }
  focusIdx = event.key === "ArrowRight" ? Math.min(focusIdx + 1, barsData.length - 1) : Math.max(focusIdx - 1, 0);
  if (focusIdx < 0) focusIdx = 0;
  const d = barsData[focusIdx];
  bars.attr("opacity", dd => dd.name === d.name ? 1 : 0.25);
  const cx = catScale(d.name) + bw / 2 + marginLeft;
  const cy = Math.min(valScale(d.v), zeroY) + marginTop;
  tip.html(\`<div style="font-weight:600;color:${TEXT_BRIGHT}">\${d.name}</div>\${keyLabel}: \${fmt(d.v)}\`)
    .style("opacity", 1).style("left", (cx + 14) + "px").style("top", (cy - 20) + "px");
});

// ── export ────────────────────────────────────────────────────────────────────
window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "column-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = data.map(d => \`\${d.name},\${d[key] ?? ''}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Column chart of \${keyLabel} across \${data.length} categories\`);
`.trim();
}
