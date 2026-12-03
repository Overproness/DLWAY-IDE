import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { GaugeChartConfig } from "./types";

export function buildGaugeCode(data: ChartDataRow[], cfg: GaugeChartConfig): string {
  const keyValue = cfg.measureKeys[0];
  if (!keyValue) return `// Gauge needs at least one measure`;
  const keyTarget = cfg.measureKeys[1];
  const showTooltip = cfg.showTooltip ?? true;

  const total = data.reduce((s, d) => s + (+d[keyValue] || 0), 0);
  const maxCategory = Math.max(...data.map((d) => +d[keyValue] || 0), 0);
  const fallbackTarget = maxCategory * data.length || total * 1.25 || 1;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keyValue = ${JSON.stringify(keyValue)};
const keyTarget = ${JSON.stringify(keyTarget ?? null)};
const total = d3.sum(data, d => +d[keyValue] || 0);
const target = keyTarget ? (d3.sum(data, d => +d[keyTarget] || 0) || 1) : ${fallbackTarget};
const pct = Math.max(0, Math.min(1, total / target));
// The arc stops at a full circle; the label says how far past the target the value is (118% of 3.0K).
const rawPct = Math.max(0, total / target);

const svgWidth = Math.max(width, 180);
const svgHeight = Math.max(height, 140);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const titleH = ${cfg.title?.trim() ? 18 : 0};

const radius = Math.min(svgWidth, (svgHeight - titleH) * 1.7) / 2 - 10;
const cx = svgWidth / 2, cy = titleH + (svgHeight - titleH) * 0.62;
const g = svg_.append("g").attr("transform", \`translate(\${cx},\${cy})\`);

const startAngle = -Math.PI * 0.75, endAngle = Math.PI * 0.75;
const arcBg = d3.arc().innerRadius(radius * 0.72).outerRadius(radius).startAngle(startAngle).endAngle(endAngle).cornerRadius(6);
const arcFg = d3.arc().innerRadius(radius * 0.72).outerRadius(radius).startAngle(startAngle).endAngle(startAngle + (endAngle - startAngle) * pct).cornerRadius(6);

g.append("path").attr("d", arcBg).attr("fill", "rgba(148,163,184,0.15)");
const fgColor = pct >= 1 ? "#10b981" : pct >= 0.6 ? COLORS[0] : "#f59e0b";
const fg = g.append("path").attr("d", arcFg).attr("fill", fgColor).attr("class", "interactive-mark");

// needle-less digital readout
g.append("text").attr("text-anchor", "middle").attr("y", -6)
  .style("font-size", Math.max(16, radius * 0.32) + "px").style("font-weight", "700").style("fill", "${TEXT_BRIGHT}")
  .text(fmt(total));
g.append("text").attr("text-anchor", "middle").attr("y", 16)
  .style("font-size", "10px").style("fill", "${TEXT_DIM}")
  .text((rawPct * 100).toFixed(0) + "% of " + fmt(target));

${showTooltip ? `
fg.on("mouseover", function(event) {
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">${keyValue}</div><span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(total)}</span> <span style="color:${TEXT_DIM}">of \${fmt(target)} target (\${(pct*100).toFixed(1)}%)</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", hideTip);` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "gauge-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    navigator.clipboard.writeText("value,target\\n" + total + "," + target).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Gauge showing ${keyValue} at \${(rawPct*100).toFixed(0)}% of target\`);
`.trim();
}
