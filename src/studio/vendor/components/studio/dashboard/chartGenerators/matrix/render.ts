import { fmtSnippet, paletteSnippet, TEXT_DIM, TEXT_BRIGHT, crossFilterEmitSnippet } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import { conditionalFormatSnippet } from "../shared/conditionalFormat";
import { sparklineSnippet } from "../shared/sparkline";
import { applySortOrder, applyColumnSortOrder } from "../shared/dataOps";
import { sortHierarchy } from "../../matrixRows";
import { matrixStyleOf } from "../../matrixStyles";
import { cellRuleSnippet, ruleStylesFor } from "../shared/cellRuleSnippet";
import type { ChartDataRow } from "../types";
import type { MatrixChartConfig } from "./types";

export function buildMatrixCode(data: ChartDataRow[], cfg: MatrixChartConfig): string {
  let keys = cfg.measureKeys.slice(0, 10);
  if (keys.length === 0) return `// Matrix needs at least one measure`;
  const showTotals = cfg.showTotals !== false;
  // A Total across a row adds the row's values together, which only means something for sums and counts: not for an average next to a count.
  const showRowTotal = showTotals && keys.length > 1 && cfg.totals?.additive !== false;
  const style = matrixStyleOf(cfg.matrixStyle);
  const layout = cfg.matrixLayout ?? "compact";
  // Excel's tabular form shows each subtotal under the items it adds up; the other forms show it above
  const subtotals = cfg.subtotals ?? (layout === "tabular" ? "bottom" : "top");

  // Row axis order — "axis-asc"/"axis-desc" sorts rows by name (e.g.
  // Continent); "asc"/"desc" sorts by the row total across all columns.
  // (a matrix with a hierarchy keeps each row's rows under it: they are sorted among themselves)
  data = sortHierarchy<ChartDataRow>(data, (siblings) => applySortOrder(siblings, keys, cfg.sortOrder, cfg.customSortValues));
  // Column axis order — independent of the row order above (e.g. sort the
  // pivoted Year columns ascending while rows stay alphabetical).
  keys = applyColumnSortOrder(keys, data.filter((row) => !row.__depth), cfg.columnSortOrder, cfg.customColumnSortValues);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const showRowTotal = ${showRowTotal};
const showTotals = ${showTotals};
const measureLabels = ${JSON.stringify(cfg.measureLabels ?? {})};
// The Total row as worked out over every row of each column (an average of a column is not the sum of its rows' averages); null shows nothing.
const givenTotals = ${JSON.stringify(cfg.totals?.values ?? null)};
const levelFields = ${JSON.stringify(cfg.levelFields ?? [])};
const SEP = "\\u001f";
const sparkKind = ${JSON.stringify(cfg.sparklines ?? "none")};
const layout = ${JSON.stringify(layout)};
const repeatLabels = ${cfg.repeatLabels === true};
const blankRows = ${cfg.blankRows === true};
const subtotals = ${JSON.stringify(subtotals)};
const bandedRows = ${cfg.bandedRows !== false};
const bandedColumns = ${cfg.bandedColumns === true};
${sparklineSnippet}
${conditionalFormatSnippet(cfg.conditionalFormat)}
${cellRuleSnippet(ruleStylesFor(data, keys, cfg.cellRules, false))}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}

${htmlRootSnippet}
root.style.height = "100%";
root.style.overflow = "auto";
root.style.fontFamily = "ui-sans-serif, system-ui, sans-serif";
root.style.fontSize = "11px";

const tableEl = document.createElement("table");
tableEl.style.width = "100%";
tableEl.style.borderCollapse = "collapse";
tableEl.setAttribute("data-layout", layout);
tableEl.setAttribute("data-style", ${JSON.stringify(style.id)});
root.appendChild(tableEl);

// A row of the hierarchy that is open has the rows of the level under it. The layouts differ in where the row that adds them up goes: above them, under them, or nowhere (its label stands as a heading).
const arrange = (rows, depth) => {
  const blocks = [];
  for (const r of rows) {
    if ((r.__depth || 0) <= depth || blocks.length === 0) blocks.push({ head: r, below: [] });
    else blocks[blocks.length - 1].below.push(r);
  }
  const out = [];
  for (const b of blocks) {
    const below = arrange(b.below, depth + 1);
    if (below.length === 0) out.push({ row: b.head });
    else if (subtotals === "bottom") out.push(...below, { row: b.head, subtotal: true });
    else if (subtotals === "off") out.push({ row: b.head, headerOnly: true }, ...below);
    else out.push({ row: b.head, subtotal: true }, ...below);
    if (blankRows && depth === 0) out.push({ blank: true });
  }
  return out;
};
const shown = arrange(data, 0);
// the columns that hold the labels: one, or one for each level that is shown
const levelCount = layout === "compact" ? 1 : Math.max(1, ...data.map(r => (r.__depth || 0) + 1));
const namesOf = (r) => String(r.__key === undefined ? r.name : r.__key).split(SEP);

const thead = document.createElement("thead");
const headRow = document.createElement("tr");
const headers = [...Array.from({ length: levelCount }, (_, i) => (layout === "compact" ? "" : (levelFields[i] || ""))), ...keys, ...(showRowTotal ? ["Total"] : []), ...(sparkKind !== "none" ? ["Trend"] : [])];
headers.forEach((col, i) => {
  const th = document.createElement("th");
  th.textContent = i >= levelCount && i < levelCount + keys.length ? (measureLabels[col] ?? col) : col;
  th.style.position = "sticky";
  th.style.top = "0";
  th.style.background = ${JSON.stringify(style.headerBg)};
  th.style.textAlign = i < levelCount ? "left" : "right";
  th.style.padding = "6px 10px";
  th.style.borderBottom = ${JSON.stringify(style.headerLine)};
  th.style.color = ${JSON.stringify(style.headerColor)};
  if (showRowTotal && col === "Total") th.style.fontWeight = "700";
  headRow.appendChild(th);
});
thead.appendChild(headRow);
tableEl.appendChild(thead);

const tbody = document.createElement("tbody");
// the totals are over the rows of the level shown: the rows opened under them are parts of those
const topRows = data.filter(d => !d.__depth);
const colTotals = keys.map(k => givenTotals ? (givenTotals[k] ?? null) : d3.sum(topRows, d => +d[k] || 0));
const grandTotal = d3.sum(colTotals, t => t || 0);
const rowBorder = ${JSON.stringify(style.line)};
const cellBorder = ${JSON.stringify(style.cellLine)};

let band = 0;
shown.forEach((item, at) => {
  if (item.blank) {
    const gapRow = document.createElement("tr");
    gapRow.className = "blank-row";
    const gapTd = document.createElement("td");
    gapTd.colSpan = headers.length;
    gapTd.style.height = "10px";
    gapRow.appendChild(gapTd);
    tbody.appendChild(gapRow);
    return;
  }
  const d = item.row;
  const tr = document.createElement("tr");
  const restBg = bandedRows && band % 2 === 1 ? ${JSON.stringify(style.rowBand)} : "transparent";
  band++;
  tr.style.background = restBg;
  tr.style.transition = "opacity .1s";
  if (item.subtotal) tr.setAttribute("data-subtotal", "true");
  // Highlight action: hovering one row (e.g. a Segment) tints it and dims every other row,
  // so its full set of related column values (e.g. sub-categories) stand out together.
  tr.addEventListener("mouseover", () => {
    tbody.querySelectorAll("tr").forEach(r => { r.style.opacity = r === tr ? "1" : "0.35"; });
    tr.style.background = "rgba(99,102,241,0.12)";
  });
  tr.addEventListener("mouseout", () => {
    tbody.querySelectorAll("tr").forEach(r => { r.style.opacity = "1"; });
    tr.style.background = restBg;
  });
  tr.style.cursor = "pointer";
  const depth = d.__depth || 0;
  const names = namesOf(d);
  // a row at the last level has nothing to drill into: a click picks it
  const drills = ${cfg.drillDownEnabled ? "true" : "false"} && (depth === 0 || !!d.__expandable);
  tr.addEventListener("click", () => {
    __dlwayEmit(drills ? "drilldown" : "cross-filter", d.name, levelFields[depth], drills ? names : undefined);
  });

  const arrowFor = () => {
    const arrow = document.createElement("span");
    arrow.className = "row-toggle";
    arrow.setAttribute("role", "button");
    arrow.setAttribute("aria-label", (d.__open ? "Collapse " : "Expand ") + d.name);
    arrow.setAttribute("aria-expanded", d.__open ? "true" : "false");
    arrow.textContent = d.__open ? "▾" : "▸";
    arrow.style.cssText = "display:inline-block;width:14px;cursor:pointer;color:${TEXT_DIM}";
    arrow.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = new Set(data.filter(r => r.__open).map(r => r.__key));
      if (open.has(d.__key)) open.delete(d.__key); else open.add(d.__key);
      __dlwayEmit("expand-row", JSON.stringify([...open]));
    });
    return arrow;
  };
  const labelStyle = (td, own) => {
    td.style.padding = "5px 10px";
    td.style.borderBottom = rowBorder;
    td.style.color = "${TEXT_BRIGHT}";
    td.style.fontWeight = own && (item.subtotal || item.headerOnly || depth === 0) ? ${JSON.stringify(style.parentWeight)} : "400";
    if (cellBorder) td.style.borderRight = cellBorder;
  };

  if (layout === "compact") {
    const nameTd = document.createElement("td");
    if (d.__expandable) nameTd.appendChild(arrowFor());
    else if (depth === 0 && data.some(r => r.__expandable)) {
      const gap = document.createElement("span");
      gap.style.cssText = "display:inline-block;width:14px";
      nameTd.appendChild(gap);
    }
    nameTd.appendChild(document.createTextNode(d.name));
    nameTd.setAttribute("data-depth", String(depth));
    labelStyle(nameTd, true);
    nameTd.style.paddingLeft = (10 + depth * 18) + "px";
    nameTd.style.fontWeight = depth === 0 ? ${JSON.stringify(style.parentWeight)} : "400";
    tr.appendChild(nameTd);
  } else {
    // one column for each level: the row's own name in the column of its level, the names of the rows above it only when they are repeated
    // (the first row under an item says which item it is in the tabular form, whose subtotals stand under the rows)
    const labels = new Array(levelCount).fill("");
    labels[depth] = item.subtotal && subtotals === "bottom" ? d.name + " Total" : d.name;
    if (repeatLabels) for (let i = 0; i < depth; i++) labels[i] = names[i] || "";
    else if (layout === "tabular" && subtotals === "bottom" && depth > 0 && !item.subtotal) {
      const before = shown[at - 1];
      const sameGroup = before && !before.blank && (before.row.__depth || 0) >= depth && namesOf(before.row).slice(0, depth).join(SEP) === names.slice(0, depth).join(SEP);
      if (!sameGroup) labels[depth - 1] = names[depth - 1] || "";
    }
    labels.forEach((text, i) => {
      const td = document.createElement("td");
      if (i === depth && d.__expandable) td.appendChild(arrowFor());
      td.appendChild(document.createTextNode(text));
      td.setAttribute("data-level", String(i));
      if (i === depth) td.setAttribute("data-depth", String(depth));
      labelStyle(td, i === depth);
      tr.appendChild(td);
    });
  }

  let rowTotal = 0;
  keys.forEach((k, j) => {
    const v = d[k];
    const td = document.createElement("td");
    td.style.padding = "5px 10px";
    td.style.textAlign = "right";
    td.style.borderBottom = rowBorder;
    if (cellBorder) td.style.borderRight = cellBorder;
    if (item.headerOnly) { tr.appendChild(td); return; }
    rowTotal += +v || 0;
    td.textContent = fmt(+v || 0);
    const bg = colorForCell(k, v, d);
    td.style.background = bg || (bandedColumns && j % 2 === 1 ? ${JSON.stringify(style.columnBand)} : "");
    td.style.color = bg ? (d3.lab(bg).l > 60 ? "#0f1117" : "${TEXT_BRIGHT}") : "${TEXT_DIM}";
    if (item.subtotal || depth === 0) td.style.fontWeight = ${JSON.stringify(style.parentWeight)};
    applyRuleStyle(td, String(d.__key === undefined ? d.name : d.__key), k);
    tr.appendChild(td);
  });
  if (showRowTotal) {
    const td = document.createElement("td");
    td.textContent = item.headerOnly ? "" : fmt(rowTotal);
    td.style.padding = "5px 10px";
    td.style.textAlign = "right";
    td.style.borderBottom = rowBorder;
    td.style.color = "${TEXT_BRIGHT}";
    td.style.fontWeight = "600";
    if (cellBorder) td.style.borderRight = cellBorder;
    tr.appendChild(td);
  }
  if (sparkKind !== "none") {
    const td = document.createElement("td");
    td.className = "spark-cell";
    td.style.padding = "3px 10px";
    td.style.textAlign = "right";
    td.style.borderBottom = rowBorder;
    if (cellBorder) td.style.borderRight = cellBorder;
    if (!item.headerOnly) td.appendChild(makeSparkline(keys.map(k => d[k]), sparkKind, COLORS[0]));
    tr.appendChild(td);
  }
  tbody.appendChild(tr);
});
tableEl.appendChild(tbody);

// grand total row (+ grand total column, when row totals are shown)
const tfoot = document.createElement("tfoot");
const totalRow = document.createElement("tr");
totalRow.style.borderTop = ${JSON.stringify(style.totalLine)};
totalRow.style.background = ${JSON.stringify(style.totalBg)};
const totalLabelTd = document.createElement("td");
totalLabelTd.textContent = "Total";
totalLabelTd.colSpan = levelCount;
totalLabelTd.style.padding = "6px 10px";
totalLabelTd.style.fontWeight = "700";
totalLabelTd.style.color = "${TEXT_BRIGHT}";
totalRow.appendChild(totalLabelTd);
colTotals.forEach(t => {
  const td = document.createElement("td");
  td.textContent = t === null ? "" : fmt(t);
  td.style.padding = "6px 10px";
  td.style.textAlign = "right";
  td.style.fontWeight = "700";
  td.style.color = "${TEXT_BRIGHT}";
  totalRow.appendChild(td);
});
if (showRowTotal) {
  const td = document.createElement("td");
  td.textContent = fmt(grandTotal);
  td.style.padding = "6px 10px";
  td.style.textAlign = "right";
  td.style.fontWeight = "700";
  td.style.color = "${TEXT_BRIGHT}";
  totalRow.appendChild(td);
}
if (showTotals && sparkKind !== "none") totalRow.appendChild(document.createElement("td"));
if (showTotals) {
  tfoot.appendChild(totalRow);
  tableEl.appendChild(tfoot);
}
`.trim();
}
