import { paletteSnippet, categoryColorsSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { FunnelChartConfig } from "./types";

export function buildFunnelCode(data: ChartDataRow[], cfg: FunnelChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Funnel needs at least one measure`;

  // Default: keep the dimension's incoming order (funnel stages are usually
  // meaningful in sequence). The Marks-panel Sort control can still force
  // largest/smallest-first for users who want that instead.
  data = applySortOrder(data, key, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? true;
  const showTooltip = cfg.showTooltip ?? true;
  const labelFontSize = cfg.fontSize ?? 11;
  const titleH = cfg.title?.trim() ? 22 : 0;

  return `
${paletteSnippet(cfg.palette)}
${categoryColorsSnippet(cfg.categoryColors)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const stages = data.map(d => ({ name: d.name, v: Math.max(0, +d[key] || 0) }));
const maxV = d3.max(stages, d => d.v) || 1;
const first = stages[0]?.v || 1;

const marginTop = ${16} + ${titleH}, marginBottom = 16, marginLeft = 20, marginRight = 20;
const svgWidth = Math.max(width, 260);
const svgHeight = Math.max(height, stages.length * 46 + marginTop + marginBottom);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;
const rowH = h / stages.length;
const wScale = d3.scaleLinear().domain([0, maxV]).range([0, w * 0.9]);

const stageG = g.selectAll(".stage").data(stages).join("g")
  .attr("class", "stage interactive-mark")
  .attr("transform", (d, i) => \`translate(0, \${i * rowH})\`);

stageG.append("path")
  .attr("d", (d, i) => {
    const wTop = wScale(d.v);
    const wBot = i < stages.length - 1 ? wScale(stages[i + 1].v) : wScale(d.v) * 0.94;
    const xTop0 = (w - wTop) / 2, xTop1 = xTop0 + wTop;
    const xBot0 = (w - wBot) / 2, xBot1 = xBot0 + wBot;
    const pad = rowH * 0.08;
    return \`M\${xTop0},\${pad} L\${xTop1},\${pad} L\${xBot1},\${rowH - pad} L\${xBot0},\${rowH - pad} Z\`;
  })
  .attr("fill", (d, i) => categoryColor(d.name, ${cfg.varyColors ? "COLORS[i % COLORS.length]" : "COLORS[0]"}))
  // one accent color, shaded darker as the funnel narrows (top = 100% opacity,
  // last stage = ~50%), reads as a single measure's progression, not N
  // unrelated categories each fighting for their own hue.
  .attr("opacity", (d, i) => ${op} * (1 - (i / Math.max(1, stages.length - 1)) * 0.45))
  .attr("stroke", "#0f1117").attr("stroke-width", 1.5);

${showLabels ? `
stageG.append("text")
  .attr("x", w / 2).attr("y", rowH / 2 - 4)
  .attr("text-anchor", "middle")
  .style("font-size", "${labelFontSize}px").style("font-weight", "600").style("fill", "#0f1117")
  .text(d => d.name);
stageG.append("text")
  .attr("x", w / 2).attr("y", rowH / 2 + 11)
  .attr("text-anchor", "middle")
  .style("font-size", "9.5px").style("fill", "#0f1117").style("opacity", 0.8)
  .text((d, i) => fmt(d.v) + (i === 0 ? "" : \` (\${((d.v / first) * 100).toFixed(0)}%)\`));` : ""}

${showTooltip ? `
stageG
  .on("mouseover", function(event, d) {
    d3.select(this).select("path").attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}");
    stageG.filter(function() { return this !== event.currentTarget; }).select("path").attr("opacity", 0.4);
    const pct = ((d.v / first) * 100).toFixed(1);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div><span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.v)}</span> <span style="color:${TEXT_DIM}">(\${pct}% of first stage)</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    stageG.select("path").attr("opacity", ${op}).attr("stroke", "#0f1117");
    hideTip();
  });` : ""}

let selectedStage = null;
stageG.on("click", function(event, d) {
  event.stopPropagation();
  selectedStage = selectedStage === d.name ? null : d.name;
  stageG.select("path").attr("stroke", dd => dd.name === selectedStage ? "${TEXT_BRIGHT}" : "#0f1117")
    .attr("stroke-width", dd => dd.name === selectedStage ? 2.5 : 1.5);
  __dlwayEmit("cross-filter", d.name);
});
stageG.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", d.name);
});
svg_.on("click.deselect", () => {
  selectedStage = null;
  stageG.select("path").attr("stroke", "#0f1117").attr("stroke-width", 1.5);
});

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "funnel-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = stages.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Funnel chart of ${key} across \${stages.length} stages\`);
`.trim();
}
