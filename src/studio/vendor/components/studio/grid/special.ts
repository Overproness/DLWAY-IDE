// components/studio/grid/special.ts
// What a spreadsheet's Go To Special, Paste Special, Quick Analysis and keyboard shortcuts do on a table of values. Pure: they read the table (a DataFrame) and the selection, and say which cells,
// what text to paste, what to suggest or which command a key press is.
import type { CellValue, DataFrame } from "../../../lib/ml/preprocessing/types";
import type { GridCell, GridRange } from "./selection";

const isEmpty = (v: CellValue | undefined): boolean => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
const asNumber = (v: CellValue | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

// ── Go To Special ─────────────────────────────────────────────────────────────────────────────

export type SpecialKind = "blanks" | "constants" | "calculated" | "errors" | "visible" | "rowDifferences" | "columnDifferences";

export const SPECIAL_KINDS: { id: SpecialKind; label: string }[] = [
  { id: "blanks", label: "Blanks" },
  { id: "constants", label: "Constants (typed or loaded values)" },
  { id: "calculated", label: "Formulas (cells of calculated columns)" },
  { id: "errors", label: "Errors (values that do not fit the column)" },
  { id: "visible", label: "Visible cells only (not in hidden columns)" },
  { id: "rowDifferences", label: "Row differences" },
  { id: "columnDifferences", label: "Column differences" },
];

export interface SpecialOptions {
  /** The cells to look in (a selection); the whole table when left out. Columns are positions in `df.columns`. */
  within?: GridRange;
  /** Names of the columns that are worked out by a formula (a calculated column), for "formulas" and "constants". */
  calculatedColumns?: ReadonlySet<string>;
  /** Names of the columns that are hidden, for "visible cells only". */
  hiddenColumns?: ReadonlySet<string>;
}

/** Does the cell hold what its column holds? Text in a column of numbers, a date that is no date, NaN. */
export function fitsColumn(value: CellValue | undefined, type: string | undefined): boolean {
  if (isEmpty(value)) return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (type === "int64") return typeof value === "string" ? /^-?\d+$/.test(value.trim()) : typeof value === "boolean" ? false : true;
  if (type === "float64") return typeof value === "string" ? asNumber(value) !== null : typeof value === "boolean" ? false : true;
  if (type === "datetime" || type === "date") return typeof value === "string" ? !Number.isNaN(Date.parse(value)) : false;
  if (type === "boolean") return typeof value === "boolean" || (typeof value === "string" && /^(true|false|yes|no|0|1)$/i.test(value.trim()));
  return true;
}

/** The cells of a kind, in reading order (row by row). Row and column differences are against the first column (or row) of the range, as Excel compares against the active cell. */
export function findSpecialCells(df: DataFrame, kind: SpecialKind, options: SpecialOptions = {}): GridCell[] {
  const range = options.within ?? { r0: 0, r1: df.rowCount - 1, c0: 0, c1: df.columns.length - 1 };
  const out: GridCell[] = [];
  for (let row = Math.max(0, range.r0); row <= Math.min(range.r1, df.rowCount - 1); row++) {
    for (let col = Math.max(0, range.c0); col <= Math.min(range.c1, df.columns.length - 1); col++) {
      const column = df.columns[col];
      const value = column.values[row];
      const calculated = options.calculatedColumns?.has(column.name) ?? false;
      let hit = false;
      switch (kind) {
        case "blanks": hit = isEmpty(value); break;
        case "constants": hit = !isEmpty(value) && !calculated; break;
        case "calculated": hit = calculated && !isEmpty(value); break;
        case "errors": hit = !fitsColumn(value, column.type); break;
        case "visible": hit = !(options.hiddenColumns?.has(column.name) ?? false); break;
        case "rowDifferences": {
          const against = df.columns[range.c0].values[row];
          hit = col !== range.c0 && String(value ?? "") !== String(against ?? "");
          break;
        }
        case "columnDifferences": {
          const against = column.values[range.r0];
          hit = row !== range.r0 && String(value ?? "") !== String(against ?? "");
          break;
        }
      }
      if (hit) out.push({ row, col });
    }
  }
  return out;
}

/** The first of the cells after `from` in reading order, going round to the start; null when there are none. */
export function nextSpecialCell(cells: readonly GridCell[], from: GridCell | null): GridCell | null {
  if (cells.length === 0) return null;
  if (!from) return cells[0];
  return cells.find((c) => c.row > from.row || (c.row === from.row && c.col > from.col)) ?? cells[0];
}

// ── Paste Special ────────────────────────────────────────────────────────────────────────────

export type PasteOperation = "none" | "add" | "subtract" | "multiply" | "divide";

export interface PasteSpecialOptions {
  transpose?: boolean;
  /** Blank cells of what is pasted leave the cells they land on as they are. */
  skipBlanks?: boolean;
  /** Combine what is pasted with the cell it lands on instead of replacing it. */
  operation?: PasteOperation;
}

export interface PasteSpecialResult {
  /** The text for each cell of the block; null leaves the cell as it is. */
  cells: (string | null)[][];
  /** How many cells are left as they were. */
  unchanged: number;
}

const transposed = <T,>(rows: readonly (readonly T[])[]): T[][] => {
  const width = Math.max(0, ...rows.map((r) => r.length));
  return Array.from({ length: width }, (_, c) => rows.map((r) => r[c]));
};

const numberText = (n: number): string => String(Math.round(n * 1e12) / 1e12);

/** What a Paste Special puts into the cells: the copied block turned, with blanks skipped, or combined with the cells it lands on by an operation. `existing(row, col)` is the cell now at that place of the block. */
export function pasteSpecialBlock(clip: readonly (readonly string[])[], existing: (row: number, col: number) => CellValue | undefined, options: PasteSpecialOptions = {}): PasteSpecialResult {
  const block = options.transpose ? transposed(clip) : clip.map((r) => [...r]);
  let unchanged = 0;
  const cells = block.map((row, r) =>
    row.map((raw, c): string | null => {
      const text = raw ?? "";
      if (options.skipBlanks && text.trim() === "") { unchanged++; return null; }
      const op = options.operation ?? "none";
      if (op === "none") return text;
      const have = asNumber(existing(r, c));
      const add = asNumber(text);
      // an operation needs a number on both sides; a cell that is not is left as it was
      if (have === null || add === null) { unchanged++; return null; }
      if (op === "divide" && add === 0) return ""; // a division by 0 gives an empty cell
      return numberText(op === "add" ? have + add : op === "subtract" ? have - add : op === "multiply" ? have * add : have / add);
    }),
  );
  return { cells, unchanged };
}

// ── shortcuts ─────────────────────────────────────────────────────────────────────────────────

export type GridShortcut = "filter" | "autosum" | "repeat";

/** The command a key press is, among those the grid hands to its surface: Ctrl+Shift+L (filter), Alt+= (sum) and F4 (repeat the last step). */
export function gridShortcut(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }): GridShortcut | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.shiftKey && e.key.toLowerCase() === "l") return "filter";
  if (e.altKey && !mod && (e.key === "=" || e.key === "+")) return "autosum";
  if (e.key === "F4" && !mod && !e.altKey) return "repeat";
  return null;
}

// ── Quick Analysis ────────────────────────────────────────────────────────────────────────────

export interface QuickAnalysis {
  /** The columns of the selection that hold numbers. */
  numeric: string[];
  /** Totals of each numeric column of the selection. */
  totals: { column: string; count: number; sum: number; average: number; min: number; max: number }[];
  /** Suggested formatting, as rules a table visual understands. */
  formatting: { id: string; label: string; rule: Record<string, unknown> }[];
  /** Suggested charts for the selection. */
  charts: { id: string; label: string; chartType: string; dimension: string | null; measures: string[] }[];
  /** A trend line for each row can be drawn when several numeric columns are selected. */
  sparklines: boolean;
}

/** Suggestions for the cells selected: totals, formatting, charts and sparklines. */
export function quickAnalysis(df: DataFrame, range: GridRange): QuickAnalysis {
  const columns = df.columns.slice(range.c0, range.c1 + 1);
  const rows = (c: DataFrame["columns"][number]) => c.values.slice(range.r0, range.r1 + 1);
  const numeric = columns.filter((c) => (c.type === "int64" || c.type === "float64") && rows(c).some((v) => asNumber(v) !== null));
  const totals = numeric.map((c) => {
    const nums = rows(c).map(asNumber).filter((n): n is number => n !== null);
    const sum = nums.reduce((a, b) => a + b, 0);
    return { column: c.name, count: nums.length, sum, average: sum / nums.length, min: Math.min(...nums), max: Math.max(...nums) };
  });
  const formatting: QuickAnalysis["formatting"] = numeric.length === 0 ? [] : [
    { id: "data-bars", label: "Data bars", rule: { kind: "dataBar" } },
    { id: "color-scale", label: "Colour scale", rule: { kind: "gradient" } },
    { id: "above-average", label: "Greater than the average", rule: { kind: "aboveAverage" } },
    { id: "top-10", label: "Top 10%", rule: { kind: "top", n: 10, percent: true } },
  ];
  const dimension = columns.find((c) => c.type === "string" || c.type === "datetime" || c.type === "boolean")?.name ?? null;
  const dateColumn = columns.find((c) => c.type === "datetime")?.name ?? null;
  const charts: QuickAnalysis["charts"] = [];
  if (numeric.length > 0 && dimension) charts.push({ id: dateColumn ? "line" : "column", label: dateColumn ? "Line over time" : "Columns by category", chartType: dateColumn ? "line" : "column", dimension, measures: numeric.map((c) => c.name) });
  if (numeric.length >= 2) charts.push({ id: "scatter", label: "Scatter of the first two numbers", chartType: "scatter", dimension: null, measures: [numeric[0].name, numeric[1].name] });
  if (numeric.length === 1 && !dimension) charts.push({ id: "histogram", label: "Histogram of the numbers", chartType: "histogram", dimension: null, measures: [numeric[0].name] });
  return { numeric: numeric.map((c) => c.name), totals, formatting, charts, sparklines: numeric.length >= 3 };
}

// ── a table that grows ────────────────────────────────────────────────────────────────────────

export interface PastePlan {
  /** Cells that land on rows the table has. */
  changes: { row: number; columnName: string; text: string }[];
  /** Cells that land below the last row, by new row: the table grows by these. */
  grown: Record<string, string>[];
  /** Cells that fall to the right of the last column and are left out. */
  outside: number;
}

/** Where a pasted block goes: onto the rows the table has, below it as new rows, and (outside) past its last column. */
export function planPaste(block: readonly (readonly string[])[], at: { row: number; columnKey: string }, columnNames: readonly string[], rowCount: number): PastePlan | null {
  const first = columnNames.indexOf(at.columnKey);
  if (first < 0) return null;
  const plan: PastePlan = { changes: [], grown: [], outside: 0 };
  block.forEach((cells, r) => {
    const values: Record<string, string> = {};
    cells.forEach((text, c) => {
      const columnName = columnNames[first + c];
      if (columnName === undefined) { plan.outside++; return; }
      if (at.row + r < rowCount) plan.changes.push({ row: at.row + r, columnName, text });
      else if (text.trim() !== "") values[columnName] = text;
    });
    if (Object.keys(values).length > 0) plan.grown.push(values);
  });
  return plan;
}
