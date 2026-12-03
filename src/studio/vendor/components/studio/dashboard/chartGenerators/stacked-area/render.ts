import { cartesianFrameSnippet, legendSnippet } from "../shared/cartesian";
import { TEXT_BRIGHT, TEXT_DIM, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { StackedAreaChartConfig } from "./types";

export function buildStackedAreaCode(data: ChartDataRow[], cfg: StackedAreaChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 6);
  if (keys.length === 0) return `// Stacked area needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const smoothing = cfg.smoothing ?? 0.4;

  const posSums = data.map((d) => keys.reduce((s, k) => s + Math.max(0, +d[k] || 0), 0));
  const valueDomain: [number, number] = [0, (Math.max(...posSums, 0) || 1) * 1.1];

  const frame = cartesianFrameSnippet(data, keys, cfg.palette, {
    orientation: "vertical",
    catScaleType: "point",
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

const rawRows = data.map(d => {
  const row = { name: d.name };
  keys.forEach(k => row[k] = Math.max(0, +d[k] || 0));
  return row;
});
const stackGen = d3.stack().keys(keys);
const series = stackGen(rawRows);

const areaGen = d3.area()
  .x(d => catScale(d.data.name))
  .y0(d => valScale(d[0])).y1(d => valScale(d[1]))
  .curve(d3.curveCatmullRom.alpha(${smoothing}));
const lineGen = d3.line().x(d => catScale(d.data.name)).y(d => valScale(d[1])).curve(d3.curveCatmullRom.alpha(${smoothing}));

const layers = seriesG.selectAll(".layer")
  .data(series)
  .join("g")
  .attr("class", "layer interactive-mark");

layers.append("path")
  .attr("d", areaGen)
  .attr("fill", (s, i) => COLORS[i % COLORS.length])
  .attr("fill-opacity", ${op} * 0.55);

layers.append("path")
  .attr("d", lineGen)
  .attr("fill", "none")
  .attr("stroke", (s, i) => COLORS[i % COLORS.length])
  .attr("stroke-width", 1.5);

// vertical hover guide + per-category tooltip across all layers
const crossV = g.append("line").attr("y1", 0).attr("y2", h)
  .style("stroke", "rgba(255,255,255,0.25)").style("opacity", 0).style("pointer-events", "none");

${showTooltip ? `
g.append("rect").attr("width", w).attr("height", h).attr("fill", "none").style("pointer-events", "all")
  .on("mousemove", function(event) {
    const [mx] = d3.pointer(event);
    const names = data.map(d => d.name);
    const xs = names.map(n => catScale(n));
    let closestIdx = 0, closestDist = Infinity;
    xs.forEach((cx, i) => { const dist = Math.abs(cx - mx); if (dist < closestDist) { closestDist = dist; closestIdx = i; } });
    const name = names[closestIdx];
    crossV.attr("x1", xs[closestIdx]).attr("x2", xs[closestIdx]).style("opacity", 1);
    const raw = rawRows[closestIdx];
    const rowsHtml = keys.map((k, i) =>
      \`<span style="display:inline-flex;align-items:center;gap:5px"><span style="width:8px;height:8px;border-radius:2px;background:\${COLORS[i % COLORS.length]};display:inline-block"></span><span style="color:${TEXT_DIM}">\${k}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(raw[k])}</span></span>\`
    ).join("<br/>");
    showTip(\`<div style="font-weight:600;margin-bottom:6px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${name}</div>\${rowsHtml}\`, event);
  })
  .on("mouseleave", () => { crossV.style("opacity", 0); hideTip(); });` : ""}

layers.on("mouseover", function() {
  layers.style("opacity", 0.35);
  d3.select(this).style("opacity", 1);
}).on("mouseout", () => layers.style("opacity", 1));

${legendSnippet("keys", showLegend)}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "stacked-area.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => d[h] ?? '').join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Stacked area chart with \${keys.length} series across \${data.length} points\`);
`.trim();
}
