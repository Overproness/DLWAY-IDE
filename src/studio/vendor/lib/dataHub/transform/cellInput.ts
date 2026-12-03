// Turning what a person types into a cell into a value of the column's type — or saying, in words, why it can't be: "tenure holds whole
// numbers. Enter a number, or change the column to Text first." A cell is never quietly turned into something else (a 0, an empty cell).
// Also picks the column that tells rows apart, so an edit can find its row again. Dependency-free.

import { parseBooleanLike } from "../../ml/preprocessing/booleanWords";
import type { CellValue, ColumnType, DataFrame } from "../../ml/preprocessing/types";

export type ParsedCell = { ok: true; value: CellValue } | { ok: false; message: string };

export function parseCellText(text: string, type: ColumnType, column: string): ParsedCell {
  const trimmed = text.trim();
  switch (type) {
    case "float64":
    case "int64": {
      if (trimmed === "") return { ok: true, value: null };
      const n = Number(trimmed.replace(/,/g, ""));
      if (!Number.isFinite(n)) return { ok: false, message: `${column} holds ${type === "int64" ? "whole" : "decimal"} numbers. Enter a number, or change the column to Text first.` };
      if (type === "int64" && !Number.isInteger(n)) return { ok: false, message: `${column} holds whole numbers, so ${trimmed} doesn't fit. Enter a whole number, or change the column to Decimal number first.` };
      return { ok: true, value: n };
    }
    case "boolean": {
      if (trimmed === "") return { ok: true, value: null };
      const b = parseBooleanLike(trimmed);
      return b === null ? { ok: false, message: `${column} holds true / false. Enter yes, no, true or false, or change the column to Text first.` } : { ok: true, value: b };
    }
    case "datetime": {
      if (trimmed === "") return { ok: true, value: null };
      const d = new Date(trimmed);
      return Number.isNaN(d.getTime()) ? { ok: false, message: `${column} holds dates. Enter a date like 2024-01-31, or change the column to Text first.` } : { ok: true, value: d.toISOString() };
    }
    default:
      return { ok: true, value: text === "" ? null : text };
  }
}

const KEY_NAME = /(^|[_\s-])(id|uuid|guid|key)$|^id([_\s-]|$)/i;

/** A column whose every value is present and different — what tells one row from another, such as customerID. Names like "id" win. Null when
 *  there is none, or when the rows in hand aren't the whole table (a value unique in a 10,000-row sample may repeat beyond it). */
export function pickRowKeyColumn(df: DataFrame, rowsAreWholeTable: boolean): string | null {
  if (!rowsAreWholeTable || df.rowCount === 0) return null;
  const candidates = df.columns.filter((c) => c.type === "string" || c.type === "text" || c.type === "int64");
  const ranked = [...candidates.filter((c) => KEY_NAME.test(c.name)), ...candidates.filter((c) => !KEY_NAME.test(c.name))].slice(0, 8);
  for (const column of ranked) {
    const seen = new Set<string>();
    let unique = true;
    for (const v of column.values) {
      if (v === null || v === undefined || v === "" || seen.has(String(v))) {
        unique = false;
        break;
      }
      seen.add(String(v));
    }
    if (unique) return column.name;
  }
  return null;
}
