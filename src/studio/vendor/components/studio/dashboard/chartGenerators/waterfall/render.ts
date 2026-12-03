import { cartesianFrameSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { TEXT_BRIGHT, TEXT_DIM, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { WaterfallChartConfig } from "./types";

export function buildWaterfallCode(data: ChartDataRow[], cfg: WaterfallChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Waterfall needs at least one measure`;

  // "none" (default) preserves incoming step order — the running total below
  // only makes sense as a meaningful sequence; sorting is opt-in.
  data = applySortOrder(data, key, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? true;
  const showTooltip = cfg.showTooltip ?? true;
  const labelFontSize = Math.max(8, (cfg.fontSize ?? 10) - 1);

  // Precompute running totals in TS so we can size the value axis correctly
  // (the "Total" bar at the end can exceed every individual step).
  let running = 0;
  const totals: number[] = [0];
  for (const d of data) {
    running += +d[key] || 0;
    totals.push(running);
  }
  const vMin = Math.min(0, ...totals);
  const vMax = Math.max(...totals, 0) || 1;
  const pad = (vMax - vMin) * 0.12 || 1;
  const valueDomain: [number, number] = [vMin, vMax + pad];

  const withTotalLabels: ChartDataRow[] = [...data, { name: "Total" } as ChartDataRow];

  const frame = cartesianFrameSnippet(withTotalLabels, [key], cfg.palette, {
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

const key = ${JSON.stringify(key)};
// The last row of data is the empty "Total" slot added for the axis (it is drawn as the closing bar below), not a step.
const steps = data.slice(0, ${withTotalLabels.length - 1}).map(d => ({ name: d.name, delta: +d[key] || 0 }));
let running = 0;
const bars = steps.map(s => {
  const start = running;
  running += s.delta;
  return { name: s.name, start, end: running, delta: s.delta, kind: s.delta >= 0 ? "up" : "down" };
});
bars.push({ name: "Total", start: 0, end: running, delta: running, kind: "total" });

const colorFor = { up: "#10b981", down: "#ef4444", total: COLORS[0] };
const bw = catScale.bandwidth();
const zeroY = valScale(0);

const rects = seriesG.selectAll(".bar")
  .data(bars)
  .join("rect")
  .attr("class", "bar interactive-mark")
  .attr("x", d => catScale(d.name))
  .attr("width", bw)
  .attr("y", d => valScale(Math.max(d.start, d.end)))
  .attr("height", d => Math.max(1, Math.abs(valScale(d.start) - valScale(d.end))))
  .attr("rx", 3)
  .attr("fill", d => colorFor[d.kind])
  .attr("opacity", ${op});

// connector lines between consecutive bars
seriesG.selectAll(".connector").data(bars.slice(0, -1)).join("line")
  .attr("class", "connector")
  .attr("x1", d => catScale(d.name) + bw)
  .attr("x2", (d, i) => catScale(bars[i + 1].name))
  .attr("y1", d => valScale(d.end)).attr("y2", d => valScale(d.end))
  .style("stroke", "rgba(148,163,184,0.4)").style("stroke-dasharray", "3,2");

${showTooltip ? `
rects
  .on("mouseover", function(event, d) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    rects.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.3);
    const label = d.kind === "total" ? "Total" : (d.delta >= 0 ? "+" + fmt(d.delta) : fmt(d.delta));
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div><span style="color:${TEXT_DIM}">Change</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${label}</span><br/><span style="color:${TEXT_DIM}">Running total</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.end)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    rects.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

${showLabels ? `
seriesG.selectAll(".bar-label").data(bars).join("text")
  .attr("class", "bar-label")
  .attr("x", d => catScale(d.name) + bw / 2)
  .attr("y", d => valScale(Math.max(d.start, d.end)) - 6)
  .attr("text-anchor", "middle")
  .style("font-size", "${labelFontSize}px").style("fill", "${TEXT_DIM}")
  .text(d => d.kind === "total" ? fmt(d.end) : (d.delta >= 0 ? "+" : "") + fmt(d.delta));` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "waterfall-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = bars.map(d => \`\${d.name},\${d.delta},\${d.end}\`);
    navigator.clipboard.writeText(["name,change,running_total", ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Waterfall chart of ${key} across \${data.length} steps, ending total \${running}\`);
`.trim();
}
