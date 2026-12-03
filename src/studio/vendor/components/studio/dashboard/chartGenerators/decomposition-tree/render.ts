import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { DecompositionTreeChartConfig } from "./types";

export function buildDecompositionTreeCode(data: ChartDataRow[], cfg: DecompositionTreeChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Decomposition tree needs at least one measure`;

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const items = data.map(d => ({ name: d.name, v: +d[key] || 0 })).sort((a, b) => b.v - a.v);
const total = d3.sum(items, d => Math.abs(d.v)) || 1;

const marginTop = 20 + ${cfg.title?.trim() ? 20 : 0}, marginRight = 24, marginBottom = 20, marginLeft = 130;
const svgWidth = Math.max(width, 320);
const svgHeight = Math.max(height, items.length * 26 + marginTop + marginBottom);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const rootX = -70, rootY = h / 2;
const leafX = w * 0.7;
const y = d3.scalePoint().domain(items.map(d => d.name)).range([0, h]).padding(0.5);
const barScale = d3.scaleLinear().domain([0, d3.max(items, d => Math.abs(d.v)) || 1]).range([0, w * 0.28]);

// root node
g.append("circle").attr("cx", rootX).attr("cy", rootY).attr("r", 6).attr("fill", "${TEXT_BRIGHT}");
g.append("text").attr("x", rootX - 12).attr("y", rootY).attr("text-anchor", "end").attr("dy", "0.32em")
  .style("font-size", "11px").style("font-weight", "600").style("fill", "${TEXT_BRIGHT}")
  .text("Total: " + fmt(total));

// links (curved) from root to each leaf
const linkGen = d3.linkHorizontal().x(d => d.x).y(d => d.y);
const links = g.selectAll(".link").data(items).join("path")
  .attr("class", "link interactive-mark")
  .attr("d", d => linkGen({ source: { x: rootX, y: rootY }, target: { x: leafX, y: y(d.name) } }))
  .attr("fill", "none").attr("stroke", (d, i) => COLORS[i % COLORS.length])
  .attr("stroke-width", 1.5).attr("opacity", 0.5);

const leaf = g.selectAll(".leaf").data(items).join("g")
  .attr("class", "leaf interactive-mark")
  .attr("transform", d => \`translate(\${leafX}, \${y(d.name)})\`);

leaf.append("circle").attr("r", 4).attr("fill", (d, i) => COLORS[i % COLORS.length]);
leaf.append("text").attr("x", 10).attr("dy", "0.32em")
  .style("font-size", "10px").style("fill", "${TEXT_DIM}")
  .text(d => d.name + ", " + fmt(d.v));

// contribution bar
leaf.append("rect")
  .attr("x", w * 0.42).attr("y", -4).attr("height", 8)
  .attr("width", d => barScale(Math.abs(d.v)))
  .attr("fill", (d, i) => COLORS[i % COLORS.length]).attr("opacity", ${op}).attr("rx", 2);

${showTooltip ? `
[links, leaf].forEach(sel => sel
  .on("mouseover", function(event, d) {
    leaf.style("opacity", dd => dd.name === d.name ? 1 : 0.3);
    links.style("opacity", dd => dd.name === d.name ? 1 : 0.12);
    const pct = ((Math.abs(d.v) / total) * 100).toFixed(1);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div><span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.v)}</span> <span style="color:${TEXT_DIM}">(\${pct}% of total)</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    leaf.style("opacity", 1); links.style("opacity", 0.5);
    hideTip();
  }));` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "decomposition-tree.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = items.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Decomposition of ${key} into \${items.length} contributors, total \${total}\`);
`.trim();
}
