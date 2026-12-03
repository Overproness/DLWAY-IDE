import { paletteSnippet, categoryColorsSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { TreemapChartConfig } from "./types";

export function buildTreemapCode(data: ChartDataRow[], cfg: TreemapChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Treemap needs at least one measure`;

  data = applySortOrder(data, key, cfg.sortOrder ?? "desc", cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? true;
  const showTooltip = cfg.showTooltip ?? true;
  const labelFontSize = cfg.fontSize ?? 10;

  return `
${paletteSnippet(cfg.palette)}
${categoryColorsSnippet(cfg.categoryColors)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const items = data.map(d => ({ name: d.name, v: Math.max(0, +d[key] || 0) })).filter(d => d.v > 0);
const total = d3.sum(items, d => d.v) || 1;

const svgWidth = Math.max(width, 240);
const svgHeight = Math.max(height, 160);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const titleH = ${cfg.title?.trim() ? 22 : 0};

const root = d3.hierarchy({ children: items }).sum(d => d.v);
d3.treemap().size([svgWidth, svgHeight - titleH]).paddingInner(2).paddingOuter(2).round(true)(root);

const g = svg_.append("g").attr("transform", \`translate(0,\${titleH})\`);
const nodes = g.selectAll("g.node")
  .data(root.leaves())
  .join("g")
  .attr("class", "node interactive-mark")
  .attr("transform", d => \`translate(\${d.x0},\${d.y0})\`);

nodes.append("rect")
  .attr("width", d => d.x1 - d.x0)
  .attr("height", d => d.y1 - d.y0)
  .attr("fill", (d, i) => categoryColor(d.data.name, COLORS[i % COLORS.length]))
  .attr("opacity", ${op})
  .attr("rx", 3)
  .attr("stroke", "#0f1117").attr("stroke-width", 1.5);

${showLabels ? `
nodes.filter(d => (d.x1 - d.x0) > 44 && (d.y1 - d.y0) > 26).append("text")
  .attr("x", 6).attr("y", 16)
  .style("font-size", "${labelFontSize}px").style("font-weight", "600").style("fill", "#0f1117")
  .text(d => { const w_ = d.x1 - d.x0; const maxChars = Math.floor(w_ / 6.5); return d.data.name.length > maxChars ? d.data.name.slice(0, Math.max(1, maxChars - 1)) + "…" : d.data.name; });
nodes.filter(d => (d.x1 - d.x0) > 44 && (d.y1 - d.y0) > 40).append("text")
  .attr("x", 6).attr("y", 30)
  .style("font-size", "${Math.max(8, labelFontSize - 1)}px").style("fill", "#0f1117").style("opacity", 0.75)
  .text(d => fmt(d.value) + " (" + ((d.value / total) * 100).toFixed(1) + "%)");` : ""}

${showTooltip ? `
nodes
  .on("mouseover", function(event, d) {
    d3.select(this).select("rect").attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}");
    nodes.filter(function() { return this !== event.currentTarget; }).select("rect").attr("opacity", 0.35);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.data.name}</div><span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.value)}</span> (\${((d.value / total) * 100).toFixed(1)}%)\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    nodes.select("rect").attr("opacity", ${op}).attr("stroke", "#0f1117");
    hideTip();
  });` : ""}

let selectedName = null;
nodes.on("click", function(event, d) {
  event.stopPropagation();
  selectedName = selectedName === d.data.name ? null : d.data.name;
  nodes.select("rect").attr("stroke", dd => dd.data.name === selectedName ? "${TEXT_BRIGHT}" : "#0f1117")
    .attr("stroke-width", dd => dd.data.name === selectedName ? 2.5 : 1.5);
  __dlwayEmit(${cfg.drillDownEnabled ? `"drilldown"` : `"cross-filter"`}, d.data.name);
});
nodes.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", d.data.name);
});
svg_.on("click.deselect", () => {
  selectedName = null;
  nodes.select("rect").attr("stroke", "#0f1117").attr("stroke-width", 1.5);
});

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "treemap.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = items.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Treemap of ${key} across \${items.length} categories\`);
`.trim();
}
