import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { WordCloudChartConfig } from "./types";

// No d3-cloud in the sandboxed iframe (only core d3 is loaded — see ChartArea.tsx's script
// tag), so placement is a small self-contained Archimedean-spiral packer: place the biggest
// word at center, then for each smaller word spiral outward from center until its measured
// bounding box (via a real, temporarily-rendered <text> node's getBBox()) doesn't overlap any
// already-placed word's box. Same idea d3-cloud itself uses, just without a quadtree — fine at
// the word counts (<=80) a dashboard tile will ever show.
export function buildWordCloudCode(data: ChartDataRow[], cfg: WordCloudChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Word Cloud needs at least one measure`;

  data = applySortOrder(data, key, cfg.sortOrder ?? "desc", cfg.customSortValues);

  const showTooltip = cfg.showTooltip ?? true;
  const maxWords = 80;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const words = data.map(d => ({ text: String(d.name), value: Math.max(0, +d[key] || 0) }))
  .filter(w => w.value > 0 && w.text)
  .sort((a, b) => b.value - a.value)
  .slice(0, ${maxWords});

const svgWidth = Math.max(width, 260);
const svgHeight = Math.max(height, 180);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const titleH = ${cfg.title?.trim() ? 22 : 0};

const g = svg_.append("g").attr("transform", \`translate(\${svgWidth / 2},\${titleH + (svgHeight - titleH) / 2})\`);
const cx = 0, cy = 0;

const maxVal = d3.max(words, w => w.value) || 1;
const minVal = d3.min(words, w => w.value) || 0;
const fontScale = d3.scaleSqrt().domain([minVal, maxVal]).range([12, Math.min(56, svgHeight * 0.22)]);

// Temporary offscreen node used purely to measure each word's rendered bounding box before
// committing to a placement.
const measureText = g.append("text").style("opacity", 0).style("font-weight", "700");

function boxesOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

const placed = [];
const nodes = [];
words.forEach((w, i) => {
  const fontSize = fontScale(w.value);
  measureText.style("font-size", fontSize + "px").text(w.text);
  const bbox = measureText.node().getBBox();
  const pad = 3;
  const boxW = bbox.width + pad * 2, boxH = bbox.height + pad * 2;

  let placedBox = null;
  const maxRadius = Math.max(svgWidth, svgHeight) * 0.75;
  for (let radius = 0, angle = 0; radius < maxRadius; radius += 2.5, angle += 0.32) {
    const px = cx + radius * Math.cos(angle) - boxW / 2;
    const py = cy + radius * Math.sin(angle) - boxH / 2;
    const candidate = { x: px, y: py, width: boxW, height: boxH };
    if (!placed.some(p => boxesOverlap(candidate, p))) { placedBox = candidate; break; }
  }
  if (!placedBox) return; // ran out of room, word is dropped rather than overlapping

  placed.push(placedBox);
  nodes.push({ text: w.text, value: w.value, fontSize, x: placedBox.x + boxW / 2, y: placedBox.y + boxH / 2, color: COLORS[i % COLORS.length] });
});
measureText.remove();

const texts = g.selectAll(".word").data(nodes).join("text")
  .attr("class", "word interactive-mark")
  .attr("x", d => d.x).attr("y", d => d.y)
  .attr("text-anchor", "middle").attr("dominant-baseline", "middle")
  .style("font-size", d => d.fontSize + "px").style("font-weight", "700")
  .style("fill", d => d.color).style("cursor", "pointer")
  .text(d => d.text);

${showTooltip ? `
texts
  .on("mouseover", function(event, d) {
    d3.select(this).attr("opacity", 1).style("text-decoration", "underline");
    texts.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.35);
    showTip(\`<div style="font-weight:600;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px;margin-bottom:4px">\${d.text}</div>\${key}: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.value)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    texts.attr("opacity", 1).style("text-decoration", "none");
    hideTip();
  });` : ""}

texts.on("click", function(event, d) {
  event.stopPropagation();
  __dlwayEmit("cross-filter", d.text);
});

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "word-cloud.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = words.map(w => \`\${w.text},\${w.value}\`);
    navigator.clipboard.writeText(["word," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Word cloud of ${key} across \${nodes.length} words\`);
`.trim();
}
