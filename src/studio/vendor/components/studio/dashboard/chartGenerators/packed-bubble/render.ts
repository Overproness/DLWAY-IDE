import { paletteSnippet, fmtSnippet, rowLabelSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { PackedBubbleChartConfig } from "./types";

export function buildPackedBubbleCode(data: ChartDataRow[], cfg: PackedBubbleChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Packed bubble needs at least one measure`;
  const sizeKey = cfg.sizeKey ?? key;
  const keyColor = cfg.colorKey ?? null;

  data = applySortOrder(data, key, cfg.sortOrder ?? "desc", cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? true;
  const showTooltip = cfg.showTooltip ?? true;
  const titleH = cfg.title?.trim() ? 22 : 0;
  const colorIsDimension = !!keyColor && data.some((d) => typeof d[keyColor] === "string");

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${rowLabelSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const sizeKey = ${JSON.stringify(sizeKey)};
const keyColor = ${JSON.stringify(keyColor)};
const items = data.map(d => ({ name: d.name, v: Math.max(0.0001, +d[sizeKey] || 0), color: keyColor ? d[keyColor] : null }));
const total = d3.sum(items, d => d.v) || 1;
const colorLegendValues = keyColor ? Array.from(new Set(items.map(d => String(d.color ?? "")))).slice(0, 12) : [];
const colorOrdinal = d3.scaleOrdinal().domain(colorLegendValues).range(COLORS);

const svgWidth = Math.max(width, 240);
const svgHeight = Math.max(height, 200);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(colorIsDimension ? keyColor : cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}

const root = d3.hierarchy({ children: items }).sum(d => d.v);
d3.pack().size([svgWidth - 4, svgHeight - 4 - ${titleH}]).padding(3)(root);

const g = svg_.append("g").attr("transform", \`translate(2,\${2 + ${titleH}})\`);
const nodes = g.selectAll(".node")
  .data(root.leaves())
  .join("g")
  .attr("class", "node interactive-mark")
  .attr("transform", d => \`translate(\${d.x},\${d.y})\`);

nodes.append("circle")
  .attr("r", d => d.r)
  .attr("fill", (d, i) => keyColor ? colorOrdinal(String(d.data.color ?? "")) : COLORS[i % COLORS.length])
  .attr("opacity", ${op})
  .attr("stroke", "#0f1117").attr("stroke-width", 1.5);

${showLabels ? `
nodes.filter(d => d.r > 22 && rowLabel(d.data.name)).append("text")
  .attr("text-anchor", "middle").attr("dy", "-0.2em")
  .style("font-size", d => Math.min(12, d.r / 3.2) + "px").style("font-weight", "600").style("fill", "#0f1117")
  .text(d => {
    const label = rowLabel(d.data.name);
    return label.length > d.r / 3.5 ? label.slice(0, Math.max(1, Math.floor(d.r / 3.5))) + "…" : label;
  });
nodes.filter(d => d.r > 28).append("text")
  .attr("text-anchor", "middle").attr("dy", "1.1em")
  .style("font-size", d => Math.min(10, d.r / 3.6) + "px").style("fill", "#0f1117").style("opacity", 0.75)
  .text(d => fmt(d.data.v));` : ""}

${showTooltip ? `
nodes
  .on("mouseover", function(event, d) {
    d3.select(this).select("circle").attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2);
    nodes.filter(function() { return this !== event.currentTarget; }).select("circle").attr("opacity", 0.3);
    const pct = ((d.data.v / total) * 100).toFixed(1);
    const colorLine = keyColor ? \`<br/><span style="opacity:.7">\${keyColor}</span>: \${d.data.color}\` : "";
    const nameLine = rowLabel(d.data.name) ? \`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${rowLabel(d.data.name)}</div>\` : "";
    showTip(\`\${nameLine}<span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.data.v)}</span> (\${pct}%)\${colorLine}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    nodes.select("circle").attr("opacity", ${op}).attr("stroke", "#0f1117").attr("stroke-width", 1.5);
    hideTip();
  });` : ""}

let selectedName = null;
nodes.on("click", function(event, d) {
  event.stopPropagation();
  selectedName = selectedName === d.data.name ? null : d.data.name;
  nodes.select("circle").attr("stroke", dd => dd.data.name === selectedName ? "${TEXT_BRIGHT}" : "#0f1117")
    .attr("stroke-width", dd => dd.data.name === selectedName ? 2.5 : 1.5);
  __dlwayEmit("cross-filter", ${colorIsDimension} ? d.data.color : d.data.name);
});
nodes.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", d.data.name);
});
svg_.on("click.deselect", () => {
  selectedName = null;
  nodes.select("circle").attr("stroke", "#0f1117").attr("stroke-width", 1.5);
});

${cfg.showLegend !== false ? `
if (colorLegendValues.length > 1) {
  const leg = svg_.append("g").attr("transform", "translate(4, ${10 + titleH})");
  colorLegendValues.forEach((v, i) => {
    const lg = leg.append("g").attr("transform", \`translate(\${i * 90}, 0)\`);
    lg.append("rect").attr("width", 10).attr("height", 10).attr("y", -8).attr("rx", 2).attr("fill", colorOrdinal(v));
    lg.append("text").attr("x", 14).attr("y", 1).style("font-size", "10px").style("fill", "${TEXT_BRIGHT}").style("opacity", 0.7).text(v);
  });
}` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "packed-bubble.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = items.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Packed bubble chart of ${key} across \${items.length} categories\`);
`.trim();
}
