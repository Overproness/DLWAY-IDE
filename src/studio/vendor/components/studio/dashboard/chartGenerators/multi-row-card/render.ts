import { fmtSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { MultiRowCardChartConfig } from "./types";

export function buildMultiRowCardCode(data: ChartDataRow[], cfg: MultiRowCardChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 3);
  if (keys.length === 0) return `// Multi-row card needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  return `
${fmtSnippet}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};

${htmlRootSnippet}
root.style.height = "100%";
root.style.padding = "10px";
root.style.boxSizing = "border-box";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";

const grid = document.createElement("div");
grid.style.display = "grid";
const cols = Math.max(1, Math.min(4, Math.round(Math.sqrt(data.length * (width / Math.max(height,1))))));
grid.style.gridTemplateColumns = "repeat(" + cols + ", 1fr)";
grid.style.gap = "8px";
root.appendChild(grid);

data.forEach((d, i) => {
  const tile = document.createElement("div");
  tile.style.background = "rgba(148,163,184,0.06)";
  tile.style.border = "1px solid ${BORDER}";
  tile.style.borderRadius = "8px";
  tile.style.padding = "10px";
  tile.style.display = "flex";
  tile.style.flexDirection = "column";
  tile.style.alignItems = "center";
  tile.style.justifyContent = "center";
  tile.style.textAlign = "center";

  const nameEl = document.createElement("div");
  nameEl.textContent = d.name;
  nameEl.style.fontSize = "10px";
  nameEl.style.color = "${TEXT_DIM}";
  nameEl.style.marginBottom = "4px";
  nameEl.style.overflow = "hidden";
  nameEl.style.textOverflow = "ellipsis";
  nameEl.style.whiteSpace = "nowrap";
  nameEl.style.maxWidth = "100%";
  tile.appendChild(nameEl);

  keys.forEach((k, ki) => {
    const valEl = document.createElement("div");
    valEl.textContent = fmt(+d[k] || 0) + (keys.length > 1 ? " " + k : "");
    valEl.style.fontSize = ki === 0 ? "16px" : "11px";
    valEl.style.fontWeight = ki === 0 ? "700" : "500";
    valEl.style.color = ki === 0 ? "${TEXT_BRIGHT}" : "${TEXT_DIM}";
    tile.appendChild(valEl);
  });

  grid.appendChild(tile);
});
`.trim();
}
