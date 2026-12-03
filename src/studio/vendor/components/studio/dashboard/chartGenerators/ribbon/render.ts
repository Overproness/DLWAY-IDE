import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { RibbonChartConfig } from "./types";

export function buildRibbonCode(data: ChartDataRow[], cfg: RibbonChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Ribbon needs at least one measure`;

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? true;
  const showTooltip = cfg.showTooltip ?? true;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
// Stages keep the dimension's incoming order. This reads as sequential
// flow (stage[i] -> stage[i+1]), the closest honest analog to a Sankey
// diagram we can build from a single dimension + one measure.
const stages = data.map(d => ({ name: d.name, v: Math.max(0, +d[key] || 0) }));

const marginTop = 30 + ${cfg.title?.trim() ? 20 : 0}, marginRight = 90, marginBottom = 20, marginLeft = 20;
const svgWidth = Math.max(width, 320);
const svgHeight = Math.max(height, 220);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const maxV = d3.max(stages, d => d.v) || 1;
const nodeH = d3.scaleLinear().domain([0, maxV]).range([0, h * 0.85]);
const stepX = stages.length > 1 ? w / (stages.length - 1) : w;
const nodeW = 16;

const nodes = stages.map((s, i) => ({
  ...s,
  x: i * stepX,
  height: Math.max(2, nodeH(s.v)),
}));
nodes.forEach(n => { n.y = (h - n.height) / 2; });

// ribbons between consecutive stages
for (let i = 0; i < nodes.length - 1; i++) {
  const a = nodes[i], b = nodes[i + 1];
  const x0 = a.x + nodeW, x1 = b.x;
  const y0t = a.y, y0b = a.y + a.height;
  const y1t = b.y, y1b = b.y + b.height;
  const mid = (x0 + x1) / 2;
  const path = \`M\${x0},\${y0t} C\${mid},\${y0t} \${mid},\${y1t} \${x1},\${y1t}
    L\${x1},\${y1b} C\${mid},\${y1b} \${mid},\${y0b} \${x0},\${y0b} Z\`;
  g.append("path").attr("class", "interactive-mark ribbon-" + i)
    .attr("d", path)
    .attr("fill", COLORS[i % COLORS.length])
    .attr("opacity", ${op} * 0.55)
    .datum({ from: a, to: b })
    .on("mouseover", function(event, d) {
      d3.select(this).attr("opacity", 0.9);
      ${showTooltip ? `
      const pct = d.from.v > 0 ? ((d.to.v / d.from.v) * 100).toFixed(0) : "0";
      showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.from.name} → \${d.to.name}</div><span style="color:${TEXT_DIM}">\${d.from.name}</span>: \${fmt(d.from.v)}<br/><span style="color:${TEXT_DIM}">\${d.to.name}</span>: \${fmt(d.to.v)} <span style="color:${TEXT_DIM}">(\${pct}%)</span>\`, event);` : ""}
    })
    .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
    .on("mouseout", function() { d3.select(this).attr("opacity", ${op} * 0.55); hideTip(); });
}

// nodes
const nodeG = g.selectAll(".node").data(nodes).join("g").attr("class", "node interactive-mark");
nodeG.append("rect")
  .attr("x", n => n.x).attr("y", n => n.y)
  .attr("width", nodeW).attr("height", n => n.height)
  .attr("fill", (n, i) => COLORS[i % COLORS.length])
  .attr("rx", 2);

${showLabels ? `
nodeG.append("text")
  .attr("x", n => n.x + nodeW / 2).attr("y", n => n.y - 6)
  .attr("text-anchor", "middle")
  .style("font-size", "9.5px").style("fill", "${TEXT_DIM}")
  .text(n => n.name);
nodeG.append("text")
  .attr("x", n => n.x + nodeW / 2).attr("y", n => n.y + n.height + 14)
  .attr("text-anchor", "middle")
  .style("font-size", "9px").style("fill", "${TEXT_DIM}")
  .text(n => fmt(n.v));` : ""}

${showTooltip ? `
nodeG
  .on("mouseover", function(event, n) {
    showTip(\`<div style="font-weight:600;color:${TEXT_BRIGHT}">\${n.name}</div>\${fmt(n.v)}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", hideTip);` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "ribbon-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = stages.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Ribbon flow across \${stages.length} stages\`);
`.trim();
}
