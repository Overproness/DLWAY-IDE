import { fmtSnippet, paletteSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER, PANEL_BG } from "../shared/theme";
import { conditionalFormatSnippet } from "../shared/conditionalFormat";
import { sparklineSnippet } from "../shared/sparkline";
import { htmlRootSnippet } from "../shared/html";
import { cellRuleSnippet, ruleStylesFor } from "../shared/cellRuleSnippet";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { TableChartConfig } from "./types";

export function buildTableCode(data: ChartDataRow[], cfg: TableChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 12);
  if (keys.length === 0) return `// Table needs at least one measure`;

  // Initial row order — the in-browser column-header click (below) still
  // lets the user re-sort by any column afterward.
  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const columns = ["name", ...keys];
const labels = ${JSON.stringify(cfg.measureLabels ?? {})};
const labelOf = col => col === "name" ? "name" : (labels[col] ?? col);
const sparkKind = ${JSON.stringify(cfg.sparklines ?? "none")};
${sparklineSnippet}
${conditionalFormatSnippet(cfg.conditionalFormat)}
${cellRuleSnippet(ruleStylesFor(data, keys, cfg.cellRules, true))}

${htmlRootSnippet}
root.style.height = "100%";
root.style.display = "flex";
root.style.flexDirection = "column";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";
root.style.fontSize = "11px";
root.style.color = "${TEXT_DIM}";

const toolbar = document.createElement("div");
toolbar.style.padding = "6px 8px";
toolbar.style.borderBottom = "1px solid ${BORDER}";
toolbar.style.flexShrink = "0";
toolbar.style.display = "flex";
toolbar.style.alignItems = "center";
toolbar.style.gap = "8px";
const filterInput = document.createElement("input");
filterInput.placeholder = "Filter rows…";
filterInput.style.flex = "1";
filterInput.style.background = "transparent";
filterInput.style.border = "1px solid ${BORDER}";
filterInput.style.borderRadius = "4px";
filterInput.style.padding = "4px 6px";
filterInput.style.color = "${TEXT_BRIGHT}";
filterInput.style.fontSize = "11px";
filterInput.style.boxSizing = "border-box";
toolbar.appendChild(filterInput);
const countBadge = document.createElement("span");
countBadge.style.fontSize = "10px";
countBadge.style.color = "${TEXT_DIM}";
countBadge.style.whiteSpace = "nowrap";
toolbar.appendChild(countBadge);
root.appendChild(toolbar);

const scrollWrap = document.createElement("div");
scrollWrap.style.flex = "1";
scrollWrap.style.overflow = "auto";
root.appendChild(scrollWrap);

const tableEl = document.createElement("table");
tableEl.style.width = "100%";
tableEl.style.borderCollapse = "collapse";
scrollWrap.appendChild(tableEl);

const thead = document.createElement("thead");
const headRow = document.createElement("tr");
let sortKey = "name", sortDir = 1;

columns.forEach(col => {
  const th = document.createElement("th");
  th.textContent = labelOf(col);
  th.dataset.key = col;
  th.style.position = "sticky";
  th.style.top = "0";
  th.style.background = "${PANEL_BG}";
  th.style.textAlign = col === "name" ? "left" : "right";
  th.style.padding = "6px 10px";
  th.style.borderBottom = "1px solid ${BORDER}";
  th.style.cursor = "pointer";
  th.style.whiteSpace = "nowrap";
  th.style.userSelect = "none";
  th.addEventListener("click", () => {
    sortDir = sortKey === col ? -sortDir : 1;
    sortKey = col;
    renderRows();
  });
  headRow.appendChild(th);
});
if (sparkKind !== "none") {
  const th = document.createElement("th");
  th.textContent = "Trend";
  th.style.position = "sticky";
  th.style.top = "0";
  th.style.background = "${PANEL_BG}";
  th.style.textAlign = "right";
  th.style.padding = "6px 10px";
  th.style.borderBottom = "1px solid ${BORDER}";
  headRow.appendChild(th);
}
thead.appendChild(headRow);
tableEl.appendChild(thead);

const tbody = document.createElement("tbody");
tableEl.appendChild(tbody);

function renderRows() {
  const q = filterInput.value.trim().toLowerCase();
  const rows = data
    .filter(d => !q || String(d.name).toLowerCase().includes(q))
    .slice()
    .sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return cmp * sortDir;
    });

  tbody.innerHTML = "";
  thead.querySelectorAll("th").forEach(th => { th.textContent = th.textContent.replace(/ [▲▼]$/, ""); });
  const activeTh = Array.from(headRow.children).find(th => th.dataset.key === sortKey);
  if (activeTh) activeTh.textContent = labelOf(sortKey) + (sortDir === 1 ? " ▲" : " ▼");

  rows.forEach((d, i) => {
    const tr = document.createElement("tr");
    tr.style.background = i % 2 === 0 ? "transparent" : "rgba(148,163,184,0.04)";
    tr.addEventListener("mouseover", () => { tr.style.background = "rgba(99,102,241,0.12)"; });
    tr.addEventListener("mouseout", () => { tr.style.background = i % 2 === 0 ? "transparent" : "rgba(148,163,184,0.04)"; });
    columns.forEach(col => {
      const td = document.createElement("td");
      const raw = d[col];
      td.textContent = col === "name" ? String(raw) : fmt(+raw || 0);
      td.style.padding = "5px 10px";
      td.style.borderBottom = "1px solid rgba(148,163,184,0.08)";
      td.style.textAlign = col === "name" ? "left" : "right";
      td.style.color = col === "name" ? "${TEXT_BRIGHT}" : "${TEXT_DIM}";
      td.style.whiteSpace = "nowrap";
      if (col !== "name") {
        const bg = colorForCell(col, raw, d);
        td.style.background = bg;
        if (bg) td.style.color = d3.lab(bg).l > 60 ? "#0f1117" : "${TEXT_BRIGHT}";
      }
      applyRuleStyle(td, String(d.name), col);
      tr.appendChild(td);
    });
    if (sparkKind !== "none") {
      const td = document.createElement("td");
      td.className = "spark-cell";
      td.style.padding = "3px 10px";
      td.style.textAlign = "right";
      td.style.borderBottom = "1px solid rgba(148,163,184,0.08)";
      td.appendChild(makeSparkline(keys.map(k => d[k]), sparkKind, COLORS[0]));
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });

  countBadge.textContent = rows.length + " / " + data.length + " rows";
}

filterInput.addEventListener("input", renderRows);
renderRows();
`.trim();
}
