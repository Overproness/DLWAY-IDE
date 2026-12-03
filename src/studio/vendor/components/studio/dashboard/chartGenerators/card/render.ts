import { fmtSnippet, TEXT_DIM, TEXT_BRIGHT } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import type { ChartDataRow } from "../types";
import type { CardChartConfig } from "./types";

export function buildCardCode(data: ChartDataRow[], cfg: CardChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Card needs at least one measure`;

  return `
${fmtSnippet}
const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const caption = ${JSON.stringify(cfg.measureLabels?.[key] ?? key)};
const total = d3.sum(data, d => +d[key] || 0);

${htmlRootSnippet}
root.style.display = "flex";
root.style.flexDirection = "column";
root.style.alignItems = "center";
root.style.justifyContent = "center";
root.style.height = "100%";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";
root.style.cursor = "pointer";
root.title = "Click to copy the raw value";

const valueEl = document.createElement("div");
valueEl.textContent = fmt(total);
valueEl.style.fontSize = Math.max(20, Math.min(width, height) * 0.22) + "px";
valueEl.style.fontWeight = "700";
valueEl.style.color = "${TEXT_BRIGHT}";
valueEl.style.lineHeight = "1.1";
root.appendChild(valueEl);

const captionEl = document.createElement("div");
captionEl.textContent = caption;
captionEl.style.fontSize = "11px";
captionEl.style.color = "${TEXT_DIM}";
captionEl.style.marginTop = "6px";
captionEl.style.textTransform = "uppercase";
captionEl.style.letterSpacing = "0.05em";
root.appendChild(captionEl);

root.addEventListener("click", () => {
  navigator.clipboard.writeText(String(total)).catch(() => {});
  captionEl.textContent = "Copied!";
  setTimeout(() => { captionEl.textContent = caption; }, 900);
});
`.trim();
}
