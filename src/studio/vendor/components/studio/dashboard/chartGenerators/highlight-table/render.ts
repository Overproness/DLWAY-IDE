import { paletteSnippet, fmtSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER, PANEL_BG } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import { conditionalFormatSnippet } from "../shared/conditionalFormat";
import { applySortOrder, applyColumnSortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { HighlightTableChartConfig } from "./types";

export function buildHighlightTableCode(data: ChartDataRow[], cfg: HighlightTableChartConfig): string {
  let keys = cfg.measureKeys.slice(0, 10);
  if (keys.length === 0) return `// Highlight table needs at least one measure`;

  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);
  keys = applyColumnSortOrder(keys, data, cfg.columnSortOrder, cfg.customColumnSortValues);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const labels = ${JSON.stringify(cfg.measureLabels ?? {})};
${conditionalFormatSnippet(cfg.conditionalFormat ?? { rule: "gradient" })}
const colorFor = (k, v, row) => colorForCell(k, v, row) || "transparent";
const textColorFor = (k, v, row) => {
  const bg = colorForCell(k, v, row);
  if (!bg) return "${TEXT_DIM}";
  return d3.lab(bg).l > 60 ? "#0f1117" : "${TEXT_BRIGHT}";
};

${htmlRootSnippet}
root.style.height = "100%";
root.style.overflow = "auto";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";
root.style.fontSize = "11px";

const tableEl = document.createElement("table");
tableEl.style.width = "100%";
tableEl.style.borderCollapse = "collapse";
root.appendChild(tableEl);

const thead = document.createElement("thead");
const headRow = document.createElement("tr");
["", ...keys].forEach((col, i) => {
  const th = document.createElement("th");
  th.textContent = i === 0 ? col : (labels[col] ?? col);
  th.style.position = "sticky";
  th.style.top = "0";
  th.style.background = "${PANEL_BG}";
  th.style.textAlign = i === 0 ? "left" : "right";
  th.style.padding = "6px 10px";
  th.style.borderBottom = "1px solid ${BORDER}";
  th.style.color = "${TEXT_DIM}";
  headRow.appendChild(th);
});
thead.appendChild(headRow);
tableEl.appendChild(thead);

const tbody = document.createElement("tbody");
data.forEach(d => {
  const tr = document.createElement("tr");
  tr.style.transition = "opacity .1s, background .1s";
  // Highlight action: hovering one row (e.g. a Segment) highlights it and dims every other
  // row, so its related cells (e.g. sub-categories) read together at a glance.
  tr.addEventListener("mouseover", () => {
    tbody.querySelectorAll("tr").forEach(r => { r.style.opacity = r === tr ? "1" : "0.35"; });
    tr.style.background = "rgba(99,102,241,0.12)";
  });
  tr.addEventListener("mouseout", () => {
    tbody.querySelectorAll("tr").forEach(r => { r.style.opacity = "1"; });
    tr.style.background = "";
  });
  const nameTd = document.createElement("td");
  nameTd.textContent = d.name;
  nameTd.style.padding = "5px 10px";
  nameTd.style.color = "${TEXT_BRIGHT}";
  nameTd.style.fontWeight = "600";
  nameTd.style.whiteSpace = "nowrap";
  tr.appendChild(nameTd);

  keys.forEach(k => {
    const raw = d[k];
    const v = +raw || 0;
    const td = document.createElement("td");
    td.textContent = fmt(v);
    td.style.padding = "5px 10px";
    td.style.textAlign = "right";
    td.style.background = colorFor(k, raw, d);
    td.style.color = textColorFor(k, raw, d);
    td.title = (labels[k] ?? k) + ": " + v;
    tr.appendChild(td);
  });
  tbody.appendChild(tr);
});
tableEl.appendChild(tbody);
`.trim();
}
