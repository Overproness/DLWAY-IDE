// Model tables from the DataFrames the rest of the app works with.

import type { Column, DataFrame } from "../ml/preprocessing/types";
import { parseDate } from "./dax/dates";
import type { Cell, ColumnType, ModelColumn, ModelTable } from "./types";

const EPOCH_OFFSET = 25569;

function typeOf(column: Column): ColumnType {
  switch (column.type) {
    case "float64":
    case "int64":
      return "number";
    case "boolean":
      return "boolean";
    case "datetime":
      return "date";
    default:
      return "text";
  }
}

function dateNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v / 86_400_000 + EPOCH_OFFSET : null;
  if (v instanceof Date) return v.getTime() / 86_400_000 + EPOCH_OFFSET;
  return parseDate(String(v));
}

/** A model table from a DataFrame: dates become date numbers, whatever else comes as it is. */
export function tableFromFrame(name: string, df: DataFrame, options: { dateColumn?: string; hidden?: string[]; keys?: string[] } = {}): ModelTable {
  const columns: ModelColumn[] = df.columns.map((c) => {
    const type = typeOf(c);
    const values: Cell[] = type === "date" ? c.values.map(dateNumber) : (c.values.map((v) => (v === undefined ? null : v)) as Cell[]);
    return { name: c.name, type, values, hidden: options.hidden?.includes(c.name), isKey: options.keys?.includes(c.name) };
  });
  return { name, columns, rowCount: df.rowCount, dateColumn: options.dateColumn };
}

/** A model table from rows written out in a test or a script: `{ a: 1, b: "x" }`. Dates are written as ISO text with `dates` naming the columns that hold them. */
export function tableFromRows(name: string, rows: Record<string, Cell>[], options: { dates?: string[]; dateColumn?: string; columns?: string[] } = {}): ModelTable {
  const names = options.columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const columns: ModelColumn[] = names.map((n) => {
    const isDate = options.dates?.includes(n);
    const values: Cell[] = rows.map((r) => {
      const v = r[n] ?? null;
      if (isDate) return v === null ? null : typeof v === "number" ? v : parseDate(String(v));
      return v;
    });
    const type: ColumnType = isDate ? "date" : (values.find((v) => v !== null) === undefined ? "text" : typeof values.find((v) => v !== null) === "number" ? "number" : typeof values.find((v) => v !== null) === "boolean" ? "boolean" : "text");
    return { name: n, type, values };
  });
  return { name, columns, rowCount: rows.length, dateColumn: options.dateColumn };
}
