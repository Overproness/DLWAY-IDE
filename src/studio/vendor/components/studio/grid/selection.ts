// Which cells of a grid are selected, and how the keyboard moves the selection. Pure, so it can be tested without a browser; DataGrid.tsx holds the state.
//
// Columns here are positions in the order the grid draws them (pinned columns first), not source positions. A selection is an anchor (where it started)
// and a focus (the cell the keyboard moves); the selected cells are the rectangle between them.

import type { CellValue } from "./types";

export interface GridCell {
  row: number;
  col: number;
}

export interface GridSelection {
  anchor: GridCell;
  focus: GridCell;
}

/** A rectangle of cells, both ends included. */
export interface GridRange {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

export type NavKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End" | "PageUp" | "PageDown";

export const NAV_KEYS: readonly string[] = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"];

export interface NavOptions {
  rows: number;
  cols: number;
  /** Rows PageUp and PageDown move by: the rows in view. */
  page: number;
  /** Shift: keep the anchor where it is, so the selection grows. */
  extend: boolean;
  /** Ctrl or Cmd: go to the edge of the table. */
  jump: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const one = (cell: GridCell): GridSelection => ({ anchor: cell, focus: cell });

export function rangeOf(selection: GridSelection): GridRange {
  const { anchor, focus } = selection;
  return { r0: Math.min(anchor.row, focus.row), r1: Math.max(anchor.row, focus.row), c0: Math.min(anchor.col, focus.col), c1: Math.max(anchor.col, focus.col) };
}

export function inRange(range: GridRange, row: number, col: number): boolean {
  return row >= range.r0 && row <= range.r1 && col >= range.c0 && col <= range.c1;
}

export function rangeSize(range: GridRange): { rows: number; cols: number; cells: number } {
  const rows = range.r1 - range.r0 + 1;
  const cols = range.c1 - range.c0 + 1;
  return { rows, cols, cells: rows * cols };
}

/** "1 cell", "1 row × 4 columns", "3 rows × 2 columns". */
export function describeRange(range: GridRange): string {
  const { rows, cols, cells } = rangeSize(range);
  if (cells === 1) return "1 cell";
  return `${rows.toLocaleString()} row${rows === 1 ? "" : "s"} × ${cols.toLocaleString()} column${cols === 1 ? "" : "s"}`;
}

/** The selection after a navigation key, or null when the grid is empty. With nothing selected, the first key selects the top-left cell. */
export function navigate(selection: GridSelection | null, key: NavKey, options: NavOptions): GridSelection | null {
  const { rows, cols, extend, jump } = options;
  if (rows <= 0 || cols <= 0) return null;
  if (!selection) return one({ row: 0, col: 0 });
  let { row, col } = selection.focus;
  const page = Math.max(1, options.page - 1);
  switch (key) {
    case "ArrowUp":
      row = jump ? 0 : row - 1;
      break;
    case "ArrowDown":
      row = jump ? rows - 1 : row + 1;
      break;
    case "ArrowLeft":
      col = jump ? 0 : col - 1;
      break;
    case "ArrowRight":
      col = jump ? cols - 1 : col + 1;
      break;
    case "Home":
      col = 0;
      if (jump) row = 0;
      break;
    case "End":
      col = cols - 1;
      if (jump) row = rows - 1;
      break;
    case "PageUp":
      row -= page;
      break;
    case "PageDown":
      row += page;
      break;
  }
  const focus = { row: clamp(row, 0, rows - 1), col: clamp(col, 0, cols - 1) };
  return { anchor: extend ? selection.anchor : focus, focus };
}

export function selectCell(cell: GridCell, previous: GridSelection | null, extend: boolean): GridSelection {
  return extend && previous ? { anchor: previous.anchor, focus: cell } : one(cell);
}

export function selectAll(rows: number, cols: number): GridSelection | null {
  return rows > 0 && cols > 0 ? { anchor: { row: 0, col: 0 }, focus: { row: rows - 1, col: cols - 1 } } : null;
}

/** A whole column; with `extend`, every column from the anchor's to this one. */
export function selectColumn(col: number, rows: number, previous: GridSelection | null, extend: boolean): GridSelection | null {
  if (rows <= 0) return null;
  const from = extend && previous ? previous.anchor.col : col;
  return { anchor: { row: 0, col: from }, focus: { row: rows - 1, col } };
}

/** A whole row; with `extend`, every row from the anchor's to this one. */
export function selectRow(row: number, cols: number, previous: GridSelection | null, extend: boolean): GridSelection | null {
  if (cols <= 0) return null;
  const from = extend && previous ? previous.anchor.row : row;
  return { anchor: { row: from, col: 0 }, focus: { row, col: cols - 1 } };
}

/** The selection kept inside a grid whose size changed; null when nothing of it is left. */
export function clampSelection(selection: GridSelection | null, rows: number, cols: number): GridSelection | null {
  if (!selection || rows <= 0 || cols <= 0) return null;
  const fit = (c: GridCell): GridCell => ({ row: clamp(c.row, 0, rows - 1), col: clamp(c.col, 0, cols - 1) });
  return { anchor: fit(selection.anchor), focus: fit(selection.focus) };
}

/** A cell as the text a spreadsheet would paste: nothing for a missing value, the value itself otherwise (not how the grid formats it). */
export function cellText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** Tab-separated text, one line per row. A cell with a tab, a line break or a quote is wrapped in quotes (quotes doubled), as Excel and Sheets do. */
export function toClipboardText(rows: readonly (readonly string[])[]): string {
  const field = (text: string) => (/[\t\r\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  return rows.map((row) => row.map(field).join("\t")).join("\n");
}

/** The most cells one copy will gather: beyond this the clipboard (and the wait) is more than anyone meant. */
export const MAX_COPY_CELLS = 250_000;

/** Text pasted from a spreadsheet as rows of cells: tabs between cells, line breaks between rows, and a cell in quotes (quotes doubled) when it holds either. A final line break
 *  does not make an empty row. The inverse of toClipboardText. */
export function parseClipboardText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (c === "\t") {
      row.push(field);
      field = "";
      started = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      started = false;
    } else {
      field += c;
      started = true;
    }
  }
  if (started || field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface SelectionStats {
  /** Cells that hold something. */
  count: number;
  /** Cells that hold a number (numbers written as text count). */
  numbers: number;
  sum: number;
  average: number;
  min: number;
  max: number;
}

/** Count, Sum, Average, Min and Max of some cells, as Excel's status bar shows for a selection. Only the count when none of them is a number. */
export function selectionStats(cells: readonly CellValue[], toNumber: (v: CellValue) => number | null): SelectionStats | { count: number; numbers: 0 } {
  let count = 0;
  let numbers = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const cell of cells) {
    if (cell === null || cell === undefined || cell === "") continue;
    count++;
    const n = toNumber(cell);
    if (n === null) continue;
    numbers++;
    sum += n;
    if (n < min) min = n;
    if (n > max) max = n;
  }
  if (numbers === 0) return { count, numbers: 0 };
  return { count, numbers, sum, average: sum / numbers, min, max };
}
