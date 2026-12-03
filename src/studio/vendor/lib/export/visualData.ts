// lib/export/visualData.ts
// The data of a visual taken out, as Power BI and Tableau offer it: the summarized data (the rows the visual draws, one for each bar or cell) or the underlying data (the rows of the table behind it,
// after the filters), in a CSV or an Excel workbook, and a matrix as a crosstab that keeps its rows and its total. Each kind has a limit on its rows — 30,000 summarized and 150,000 underlying, as
// Power BI sets them — and a file that was cut says so in a note at its top and in the result, so nobody takes a part for the whole.
import { csvWrite, type CsvWriteOptions } from "./csv";
import { writeXlsx, type XlsxColumn } from "./xlsx";
import type { CellValue, ColumnType } from "@/lib/ml/preprocessing/types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

export const SUMMARIZED_LIMIT = 30_000;
export const UNDERLYING_LIMIT = 150_000;

export interface ExportColumn {
  name: string;
  type?: ColumnType;
  format?: ColumnFormatSpec | string;
}

export interface VisualExport {
  kind: "summarized" | "underlying";
  columns: ExportColumn[];
  rows: CellValue[][];
  /** How many rows there were before the limit. */
  total: number;
  limit: number;
  truncated: boolean;
  /** The filters in force, in words, so the file says what it is a part of. */
  filters: string[];
  notes: string[];
}

type Row = { name: string; [key: string]: number | string | undefined };

const limitNote = (shown: number, total: number, kind: string): string => `Only the first ${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${kind} rows are here: that is the most that can be taken out at once.`;

/** The rows a visual draws: the names of its categories and a column for each number. A row a matrix opened under another is kept in its place and marked by its depth. */
export function summarizedExport(chartData: readonly Row[], measureKeys: readonly string[], options: { labels?: Record<string, string>; categoryName?: string; filters?: string[]; limit?: number; formats?: Record<string, ColumnFormatSpec | string> } = {}): VisualExport {
  const limit = options.limit ?? SUMMARIZED_LIMIT;
  const hierarchical = chartData.some((r) => "__depth" in r);
  const columns: ExportColumn[] = [{ name: options.categoryName ?? "name" }, ...(hierarchical ? [{ name: "level", type: "int64" as ColumnType }] : []), ...measureKeys.map((k) => ({ name: options.labels?.[k] ?? k, type: "float64" as ColumnType, format: options.formats?.[k] }))];
  const all = chartData.map((r): CellValue[] => [String(r.name), ...(hierarchical ? [Number(r.__depth ?? 0)] : []), ...measureKeys.map((k) => (typeof r[k] === "number" && Number.isFinite(r[k] as number) ? (r[k] as number) : null))]);
  const rows = all.slice(0, limit);
  const notes = rows.length < all.length ? [limitNote(rows.length, all.length, "summarized")] : [];
  return { kind: "summarized", columns, rows, total: all.length, limit, truncated: rows.length < all.length, filters: options.filters ?? [], notes };
}

/** The rows of the table behind a visual, after the filters, in the columns the visual uses (or all of them). */
export function underlyingExport(records: readonly Record<string, unknown>[], fields: readonly string[], options: { filters?: string[]; limit?: number; allColumns?: boolean; types?: Record<string, ColumnType> } = {}): VisualExport {
  const limit = options.limit ?? UNDERLYING_LIMIT;
  const names = options.allColumns || fields.length === 0 ? Object.keys(records[0] ?? {}) : fields.filter((f) => records.length === 0 || f in (records[0] ?? {}));
  const rows = (records.length > limit ? records.slice(0, limit) : records).map((r) => names.map((n): CellValue => {
    const v = r[n];
    return v === null || v === undefined ? null : typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : String(v);
  }));
  return {
    kind: "underlying",
    columns: names.map((name) => ({ name, type: options.types?.[name] })),
    rows,
    total: records.length,
    limit,
    truncated: records.length > limit,
    filters: options.filters ?? [],
    notes: records.length > limit ? [limitNote(rows.length, records.length, "underlying")] : [],
  };
}

export function visualCsv(data: VisualExport, options: CsvWriteOptions = {}): string {
  return csvWrite(data.columns.map((c) => ({ name: c.name, type: c.type })), data.rows, options).text;
}

/** The data in a workbook: a title, the filters it was taken under and any note about a cut at the top, the table under them with a bold header, frozen, filterable, with the number formats of the visual. */
export function visualWorkbook(data: VisualExport, options: { title: string; sheetName?: string; author?: string; keywords?: string; exportedAt?: Date }): Uint8Array {
  const lines = [...data.notes, ...(data.filters.length > 0 ? [`Filters: ${data.filters.join("; ")}`] : []), ...(options.exportedAt ? [`Exported ${options.exportedAt.toISOString().slice(0, 10)}`] : [])];
  const columns: XlsxColumn[] = data.columns.map((c) => ({ name: c.name, type: c.type, format: c.format }));
  // the title is in the first row, the notes under it, and the table begins after a blank row
  const startRow = 2 + lines.length + 1;
  return writeXlsx(
    [{ name: options.sheetName ?? (data.kind === "summarized" ? "Summarized data" : "Underlying data"), columns, rows: data.rows, startCell: `A${startRow}`, freezeHeader: true, autofilter: true, autoSize: true,
      cells: [{ address: "A1", value: options.title, bold: true }, ...lines.map((text, i) => ({ address: `A${2 + i}`, value: text }))] }],
    { title: options.title, creator: options.author, keywords: options.keywords },
  );
}

export interface CrosstabOptions {
  title: string;
  /** What the first column is called. */
  rowHeader?: string;
  labels?: Record<string, string>;
  /** A row at the end with the total of each number over the top-level rows. */
  totals?: boolean;
  formats?: Record<string, ColumnFormatSpec | string>;
  filters?: string[];
  author?: string;
  keywords?: string;
}

/** A matrix as a crosstab: the rows in the order they are drawn, a row opened under another indented under it, the numbers in columns, and a total row. */
export function crosstabWorkbook(chartData: readonly Row[], measureKeys: readonly string[], options: CrosstabOptions): Uint8Array {
  const indent = (r: Row) => `${"    ".repeat(Number(r.__depth ?? 0))}${r.name}`;
  const rows: CellValue[][] = chartData.map((r) => [indent(r), ...measureKeys.map((k) => (typeof r[k] === "number" && Number.isFinite(r[k] as number) ? (r[k] as number) : null))]);
  const top = chartData.filter((r) => !r.__depth);
  if (options.totals !== false) rows.push(["Total", ...measureKeys.map((k) => top.reduce((s, r) => s + (typeof r[k] === "number" && Number.isFinite(r[k] as number) ? (r[k] as number) : 0), 0))]);
  const columns: XlsxColumn[] = [{ name: options.rowHeader ?? "", width: Math.min(60, Math.max(14, ...rows.map((r) => String(r[0]).length + 2))) }, ...measureKeys.map((k) => ({ name: options.labels?.[k] ?? k, type: "float64" as ColumnType, format: options.formats?.[k] }))];
  const notes = options.filters && options.filters.length > 0 ? [{ address: "A2", value: `Filters: ${options.filters.join("; ")}` }] : [];
  return writeXlsx([{ name: "Crosstab", columns, rows, startCell: `A${notes.length > 0 ? 4 : 3}`, freezeHeader: true, autoSize: false, cells: [{ address: "A1", value: options.title, bold: true }, ...notes] }], { title: options.title, creator: options.author, keywords: options.keywords });
}
