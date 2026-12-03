import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { BulletChartConfig } from "./types";

export function buildBulletCode(data: ChartDataRow[], cfg: BulletChartConfig): string {
  const keyActual = cfg.measureKeys[0];
  if (!keyActual) return `// Bullet chart needs at least one measure`;
  const keyTarget = cfg.measureKeys[1];
  const showTooltip = cfg.showTooltip ?? true;
  const op = (cfg.opacity ?? 90) / 100;
  const fontSize = cfg.fontSize ?? 10;

  data = applySortOrder(data, keyActual, cfg.sortOrder, cfg.customSortValues);

  const maxLabelLen = Math.max(...data.map((d) => String(d.name ?? "").length), 4);
  const marginLeft = Math.min(24 + maxLabelLen * 6, 170);
  const rowH = 34;
  const titleMargin = cfg.title?.trim() ? 22 : 0;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keyActual = ${JSON.stringify(keyActual)};
const keyTarget = ${JSON.stringify(keyTarget ?? null)};

const marginTop = ${12 + titleMargin}, marginRight = 50, marginBottom = 12, marginLeft = ${marginLeft};
const rowH = ${rowH};
const svgWidth = Math.max(width, 360);
const svgHeight = Math.max(height, data.length * rowH + marginTop + marginBottom);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const maxVal = d3.max(data, d => Math.max(+d[keyActual] || 0, keyTarget ? (+d[keyTarget] || 0) : 0)) || 1;
const scale = d3.scaleLinear().domain([0, maxVal * 1.05]).range([0, w]);

const rows = g.selectAll(".bullet-row").data(data).join("g")
  .attr("class", "bullet-row interactive-mark")
  .attr("transform", (d, i) => \`translate(0, \${i * rowH})\`);

// qualitative bands (poor / satisfactory / good)
const bandColors = ["rgba(148,163,184,0.10)", "rgba(148,163,184,0.18)", "rgba(148,163,184,0.28)"];
const bandStops = [0.6, 0.85, 1];
rows.each(function() {
  const row = d3.select(this);
  let prev = 0;
  bandStops.forEach((stop, i) => {
    row.append("rect").attr("x", scale(prev)).attr("y", rowH * 0.15)
      .attr("width", scale(maxVal * 1.05 * stop) - scale(prev)).attr("height", rowH * 0.7)
      .attr("fill", bandColors[i]);
    prev = maxVal * 1.05 * stop;
  });
});

// category label
rows.append("text").attr("x", -10).attr("y", rowH / 2).attr("text-anchor", "end").attr("dy", "0.32em")
  .style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(d => d.name);

// actual value bar
const actualBars = rows.append("rect")
  .attr("x", 0).attr("y", rowH * 0.35).attr("height", rowH * 0.3)
  .attr("width", d => scale(+d[keyActual] || 0))
  .attr("fill", COLORS[0]).attr("opacity", ${op}).attr("rx", 2);

// target tick
${keyTarget ? `
rows.append("line")
  .attr("x1", d => scale(+d[keyTarget] || 0)).attr("x2", d => scale(+d[keyTarget] || 0))
  .attr("y1", rowH * 0.12).attr("y2", rowH * 0.88)
  .attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2.5);` : ""}

// value label
rows.append("text")
  .attr("x", d => scale(+d[keyActual] || 0) + 6).attr("y", rowH / 2).attr("dy", "0.32em")
  .style("font-size", "${Math.max(8, fontSize - 1)}px").style("fill", "${TEXT_DIM}")
  .text(d => fmt(+d[keyActual] || 0));

${showTooltip ? `
rows
  .on("mouseover", function(event, d) {
    d3.select(this).select("rect:nth-of-type(4)").attr("opacity", 1);
    rows.filter(function() { return this !== event.currentTarget; }).style("opacity", 0.4);
    const targetLine = keyTarget ? \`<br/><span style="color:${TEXT_DIM}">\${keyTarget} (target)</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(+d[keyTarget]||0)}</span>\` : "";
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div><span style="color:${TEXT_DIM}">\${keyActual}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(+d[keyActual]||0)}</span>\${targetLine}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() { rows.style("opacity", 1); hideTip(); });` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "bullet-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows_ = data.map(d => \`\${d.name},\${d[keyActual] ?? ''}\${keyTarget ? ',' + (d[keyTarget] ?? '') : ''}\`);
    navigator.clipboard.writeText(["name," + keyActual + (keyTarget ? "," + keyTarget : ""), ...rows_].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Bullet chart of \${keyActual}\${keyTarget ? " vs " + keyTarget : ""} across \${data.length} categories\`);
`.trim();
}
