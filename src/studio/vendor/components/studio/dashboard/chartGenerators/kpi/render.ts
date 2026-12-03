import { fmtSnippet, TEXT_DIM, TEXT_BRIGHT } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import type { ChartDataRow } from "../types";
import type { KpiChartConfig } from "./types";

export function buildKpiCode(data: ChartDataRow[], cfg: KpiChartConfig): string {
  const keyValue = cfg.measureKeys[0];
  if (!keyValue) return `// KPI needs at least one measure`;
  const keyTarget = cfg.measureKeys[1];

  return `
${fmtSnippet}
const data = ${JSON.stringify(data)};
const keyValue = ${JSON.stringify(keyValue)};
const keyTarget = ${JSON.stringify(keyTarget ?? null)};
const total = d3.sum(data, d => +d[keyValue] || 0);

let deltaPct = null, deltaLabel = "";
if (keyTarget) {
  const targetTotal = d3.sum(data, d => +d[keyTarget] || 0);
  deltaPct = targetTotal !== 0 ? ((total - targetTotal) / Math.abs(targetTotal)) * 100 : null;
  deltaLabel = "vs " + keyTarget;
} else if (data.length > 1) {
  const mid = Math.ceil(data.length / 2);
  const firstHalf = d3.sum(data.slice(0, mid), d => +d[keyValue] || 0);
  const secondHalf = d3.sum(data.slice(mid), d => +d[keyValue] || 0);
  deltaPct = firstHalf !== 0 ? ((secondHalf - firstHalf) / Math.abs(firstHalf)) * 100 : null;
  deltaLabel = "2nd half vs 1st half";
}

${htmlRootSnippet}
root.style.display = "flex";
root.style.flexDirection = "column";
root.style.alignItems = "center";
root.style.justifyContent = "center";
root.style.height = "100%";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";
root.style.padding = "8px";
root.style.boxSizing = "border-box";

const valueEl = document.createElement("div");
valueEl.textContent = fmt(total);
valueEl.style.fontSize = Math.max(18, Math.min(width, height) * 0.2) + "px";
valueEl.style.fontWeight = "700";
valueEl.style.color = "${TEXT_BRIGHT}";
root.appendChild(valueEl);

if (deltaPct !== null && isFinite(deltaPct)) {
  const deltaEl = document.createElement("div");
  const up = deltaPct >= 0;
  deltaEl.style.color = up ? "#10b981" : "#ef4444";
  deltaEl.style.fontSize = "12px";
  deltaEl.style.fontWeight = "600";
  deltaEl.style.marginTop = "4px";
  deltaEl.textContent = (up ? "▲ " : "▼ ") + Math.abs(deltaPct).toFixed(1) + "%";
  root.appendChild(deltaEl);
}

const captionEl = document.createElement("div");
captionEl.textContent = keyValue + (deltaLabel ? " · " + deltaLabel : "");
captionEl.style.fontSize = "10px";
captionEl.style.color = "${TEXT_DIM}";
captionEl.style.marginTop = "4px";
captionEl.style.textTransform = "uppercase";
captionEl.style.letterSpacing = "0.05em";
root.appendChild(captionEl);

// inline sparkline of category values
if (data.length > 1) {
  const sparkW = Math.min(width * 0.6, 140), sparkH = 24;
  const svgNs = "http://www.w3.org/2000/svg";
  const sparkSvg = document.createElementNS(svgNs, "svg");
  sparkSvg.setAttribute("width", sparkW);
  sparkSvg.setAttribute("height", sparkH);
  sparkSvg.style.marginTop = "10px";
  const vals = data.map(d => +d[keyValue] || 0);
  const min = Math.min(...vals), max = Math.max(...vals) || 1;
  const pts = vals.map((v, i) => {
    const px = (i / (vals.length - 1)) * sparkW;
    const py = sparkH - ((v - min) / (max - min || 1)) * (sparkH - 4) - 2;
    return px + "," + py;
  }).join(" ");
  const poly = document.createElementNS(svgNs, "polyline");
  poly.setAttribute("points", pts);
  poly.setAttribute("fill", "none");
  poly.setAttribute("stroke", "${TEXT_DIM}");
  poly.setAttribute("stroke-width", "1.5");
  sparkSvg.appendChild(poly);
  root.appendChild(sparkSvg);
}
`.trim();
}
