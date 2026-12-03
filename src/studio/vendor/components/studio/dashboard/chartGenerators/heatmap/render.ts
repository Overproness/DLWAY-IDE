import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder, applyColumnSortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { HeatmapChartConfig } from "./types";
import { scientificCode } from '../shared/scientific';

export function buildHeatmapCode(data: ChartDataRow[], cfg: HeatmapChartConfig): string {
  if (cfg.scientific) return scientificCode('heatmap', data, cfg);
  // A correlation matrix (two or more numbers in Values, nothing in Rows or Columns): each cell is how strongly two fields move together,
  // on a fixed scale from -1 to +1, with the rows and columns in the same order so it reads as a square.
  const corr = !!cfg.correlationMatrix;
  let keys = cfg.measureKeys.slice(0, corr ? 12 : 8);
  if (keys.length === 0) return `// Heatmap needs at least one measure`;

  if (!corr) {
    data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);
    keys = applyColumnSortOrder(keys, data, cfg.columnSortOrder, cfg.customColumnSortValues);
  }

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const titleH = cfg.title?.trim() ? 20 : 0;
  const axisLabelColor = cfg.axisLabelColor?.trim() || TEXT_DIM;

  const maxLabelLen = Math.max(...data.map((d) => String(d.name ?? "").length), 4);
  const marginLeft = Math.min(24 + maxLabelLen * 6, 160);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const labels = ${JSON.stringify(cfg.measureLabels ?? {})};

const marginTop = 40 + ${titleH}, marginRight = 16, marginBottom = 8, marginLeft = ${marginLeft};
const svgWidth = Math.max(width, keys.length * 60 + marginLeft + marginRight);
const svgHeight = Math.max(height, data.length * 26 + marginTop + marginBottom);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const rowScale = d3.scaleBand().domain(data.map(d => d.name)).range([0, h]).padding(0.08);
const colScale = d3.scaleBand().domain(keys).range([0, w]).padding(0.08);

${corr ? `
// Blue for fields that move opposite ways, red for fields that move together; a pair with too few shared rows is grey and says n/a.
const valueOf = (d, k) => { const v = d[k]; return v == null || isNaN(+v) ? null : +v; };
const colorFor = (k, v) => v == null ? "#6b7280" : d3.interpolateRdBu(1 - (v + 1) / 2);
const textColorFor = (k, v) => v == null ? "#f9fafb" : (d3.lab(colorFor(k, v)).l > 60 ? "#0f1117" : "${TEXT_BRIGHT}");
const shown = v => v == null ? "n/a" : (v >= 0 ? "" : "-") + Math.abs(v).toFixed(2);
` : `
// normalize per-measure column so columns with different scales stay legible
const colExtent = {};
keys.forEach(k => { colExtent[k] = d3.extent(data, d => +d[k] || 0); });
const gradient = d3.interpolateRgbBasis(COLORS);
const colorFor = (k, v) => {
  const [lo, hi] = colExtent[k];
  const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
  return gradient(t);
};
// pick readable text color against whatever the gradient produced for this cell
const textColorFor = (k, v) => (d3.lab(colorFor(k, v)).l > 60 ? "#0f1117" : "${TEXT_BRIGHT}");
const shown = v => fmt(v);
`}
const cells = [];
data.forEach(d => keys.forEach(k => cells.push({ row: d.name, col: k, v: ${corr ? "valueOf(d, k)" : "(+d[k] || 0)"} })));

const rects = g.selectAll(".cell")
  .data(cells)
  .join("rect")
  .attr("class", "interactive-mark")
  .attr("x", c => colScale(c.col)).attr("width", colScale.bandwidth())
  .attr("y", c => rowScale(c.row)).attr("height", rowScale.bandwidth())
  .attr("rx", 3)
  .attr("fill", c => colorFor(c.col, c.v))
  .attr("opacity", ${op});

// row labels
g.selectAll(".row-label").data(data).join("text")
  .attr("class", "row-label")
  .attr("x", -8).attr("y", d => rowScale(d.name) + rowScale.bandwidth() / 2)
  .attr("text-anchor", "end").attr("dy", "0.32em")
  .style("font-size", "10px").style("fill", "${axisLabelColor}").text(d => d.name);

// column labels
svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop - 10})\`)
  .selectAll(".col-label").data(keys).join("text")
  .attr("class", "col-label")
  .attr("x", k => colScale(k) + colScale.bandwidth() / 2).attr("text-anchor", "middle")
  .style("font-size", "10px").style("fill", "${axisLabelColor}").text(k => labels[k] ?? k);

${showLabels || corr ? `
g.selectAll(".cell-label").data(cells).join("text")
  .attr("class", "cell-label")
  .attr("x", c => colScale(c.col) + colScale.bandwidth() / 2)
  .attr("y", c => rowScale(c.row) + rowScale.bandwidth() / 2)
  .attr("text-anchor", "middle").attr("dy", "0.32em")
  .style("font-size", "9px").style("fill", c => textColorFor(c.col, c.v)).style("pointer-events", "none")
  .text(c => shown(c.v));` : ""}

${showTooltip ? `
rects
  .on("mouseover", function(event, c) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1.5);
    rects.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.25);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${c.row}</div><span style="color:${TEXT_DIM}">\${labels[c.col] ?? c.col}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">${corr ? "r = " : ""}\${shown(c.v)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    rects.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "heatmap.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => d[h] ?? '').join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", ${corr ? "`Correlation matrix of ${keys.length} fields`" : "`Heatmap of ${keys.length} measures across ${data.length} categories`"});
`.trim();
}
