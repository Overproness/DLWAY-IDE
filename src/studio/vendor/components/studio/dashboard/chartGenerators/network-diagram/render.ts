import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_BRIGHT, BORDER } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { NetworkDiagramChartConfig } from "./types";

// d3-force IS available here (d3 is loaded as the full npm bundle, not a slim build — every
// other d3-hierarchy-based chart, e.g. treemap, already proves this) but the generated script
// runs once per render() call rather than as a persistent animation loop, so the simulation is
// ticked synchronously up to convergence instead of wiring up an .on("tick", ...) callback —
// this yields a static force layout, not a live physics view. Node drag-to-reposition is
// likewise out of scope for v1.
export function buildNetworkDiagramCode(data: ChartDataRow[], cfg: NetworkDiagramChartConfig): string {
  const targetKeys = cfg.measureKeys.slice(0, 10);
  if (targetKeys.length === 0) return `// Network Diagram needs Source (Columns), Target (Color), and a Weight measure`;

  const showTooltip = cfg.showTooltip ?? true;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const targetKeys = ${JSON.stringify(targetKeys)};

const edgesRaw = [];
data.forEach(row => {
  targetKeys.forEach(k => {
    const weight = +row[k] || 0;
    if (weight > 0 && row.name !== k) edgesRaw.push({ source: row.name, target: k, weight });
  });
});

const nodeIds = Array.from(new Set(edgesRaw.flatMap(e => [e.source, e.target])));
const degree = new Map(nodeIds.map(id => [id, 0]));
edgesRaw.forEach(e => { degree.set(e.source, (degree.get(e.source) || 0) + e.weight); degree.set(e.target, (degree.get(e.target) || 0) + e.weight); });
const nodes = nodeIds.map((id, i) => ({ id, degree: degree.get(id) || 0, color: COLORS[i % COLORS.length] }));
const edges = edgesRaw.map(e => ({ ...e }));

const svgWidth = Math.max(width, 280);
const svgHeight = Math.max(height, 220);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const titleH = ${cfg.title?.trim() ? 22 : 0};
const g = svg_.append("g").attr("transform", \`translate(0,\${titleH})\`);
const plotH = svgHeight - titleH;

const maxDegree = d3.max(nodes, d => d.degree) || 1;
const rScale = d3.scaleSqrt().domain([0, maxDegree]).range([5, Math.min(svgWidth, plotH) * 0.08 + 8]);
const wScale = d3.scaleLinear().domain([0, d3.max(edges, e => e.weight) || 1]).range([1, 5]);

const simulation = d3.forceSimulation(nodes)
  .force("link", d3.forceLink(edges).id(d => d.id).distance(70).strength(0.25))
  .force("charge", d3.forceManyBody().strength(-140))
  .force("center", d3.forceCenter(svgWidth / 2, plotH / 2))
  .force("collide", d3.forceCollide(d => rScale(d.degree) + 6))
  .stop();
for (let i = 0; i < 300; i++) simulation.tick();
// Keep every node within the visible plot area, forceCenter pulls toward the centroid but
// doesn't clamp, so a sparse/disconnected graph can otherwise drift nodes off-canvas.
nodes.forEach(d => {
  const r = rScale(d.degree);
  d.x = Math.max(r, Math.min(svgWidth - r, d.x));
  d.y = Math.max(r, Math.min(plotH - r, d.y));
});

const linkG = g.append("g");
const link = linkG.selectAll(".edge").data(edges).join("line")
  .attr("class", "edge")
  .attr("x1", d => d.source.x).attr("y1", d => d.source.y)
  .attr("x2", d => d.target.x).attr("y2", d => d.target.y)
  .attr("stroke", "${BORDER}").attr("stroke-opacity", 0.6)
  .attr("stroke-width", d => wScale(d.weight));

const nodeG = g.append("g").selectAll(".node").data(nodes).join("g")
  .attr("class", "node interactive-mark")
  .attr("transform", d => \`translate(\${d.x},\${d.y})\`)
  .style("cursor", "pointer");

nodeG.append("circle")
  .attr("r", d => rScale(d.degree))
  .attr("fill", d => d.color)
  .attr("stroke", "#0f1117").attr("stroke-width", 1.5);

nodeG.filter(d => rScale(d.degree) > 10).append("text")
  .attr("text-anchor", "middle").attr("dy", "0.32em")
  .style("font-size", "9px").style("font-weight", "600").style("fill", "#0f1117")
  .text(d => d.id.length > 10 ? d.id.slice(0, 9) + "…" : d.id);

${showTooltip ? `
const connectedIds = new Map(nodes.map(n => [n.id, new Set([n.id])]));
edges.forEach(e => { connectedIds.get(e.source.id).add(e.target.id); connectedIds.get(e.target.id).add(e.source.id); });
nodeG
  .on("mouseover", function(event, d) {
    const related = connectedIds.get(d.id);
    nodeG.attr("opacity", n => related.has(n.id) ? 1 : 0.2);
    link.attr("opacity", e => (e.source.id === d.id || e.target.id === d.id) ? 1 : 0.08);
    const edgeLines = edges.filter(e => e.source.id === d.id || e.target.id === d.id)
      .sort((a, b) => b.weight - a.weight).slice(0, 6)
      .map(e => \`<br/><span style="color:${TEXT_BRIGHT}">\${e.source.id === d.id ? e.target.id : e.source.id}</span>: \${fmt(e.weight)}\`).join("");
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.id}</div>Total: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.degree)}</span>\${edgeLines}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    nodeG.attr("opacity", 1);
    link.attr("opacity", 1);
    hideTip();
  });` : ""}

nodeG.on("click", function(event, d) {
  event.stopPropagation();
  __dlwayEmit("cross-filter", d.id);
});

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "network-diagram.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = edgesRaw.map(e => \`\${e.source},\${e.target},\${e.weight}\`);
    navigator.clipboard.writeText(["source,target,weight", ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Network diagram of \${nodes.length} nodes, \${edges.length} edges\`);
`.trim();
}
