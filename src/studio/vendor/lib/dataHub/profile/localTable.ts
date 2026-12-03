// Bounded previews and complete small-table profiles without starting DuckDB.
import Papa from "papaparse";
import { profileColumn, type ColumnProfile } from "../eda";
import type { EngineColumn } from "../engine/types";
import type { DataHubCell } from "../types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { JsProfileSource } from "./index";
import { parseNonNativeTable } from "../engine/readableTable";

export const LOCAL_PROFILE_MAX_BYTES = 256 * 1024;
export const LOCAL_PROFILE_MAX_ROWS = 5000;
export const LOCAL_PROFILE_MAX_CELLS = 50_000;
export const PROFILE_PREVIEW_ROWS = 500;

export function tableDataFrame(headers: string[], rows: DataHubCell[][], columns?: EngineColumn[]): DataFrame {
  return {
    rowCount: rows.length,
    columns: headers.map((name, i) => ({
      name,
      type: columns?.[i]?.type.startsWith("Float") || columns?.[i]?.type.startsWith("Decimal") ? "float64" : columns?.[i]?.type.startsWith("Int") || columns?.[i]?.type.startsWith("Uint") ? "int64" : "string",
      values: rows.map((row) => row[i] ?? null),
    })),
  };
}

export interface LocalTable {
  sampleDf: DataFrame;
  source: JsProfileSource | null;
}

export async function loadLocalTable(file: Blob, formatId: string): Promise<LocalTable | null> {
  if (!["csv", "tsv", "psv"].includes(formatId)) {
    const parsed = await parseNonNativeTable(file, formatId);
    if (!parsed?.headers.length) return null;
    const columns: EngineColumn[] = parsed.headers.map((name, i) => {
      const present = parsed.rows.map(row => row[i]).filter(cell => cell !== null && cell !== "");
      return { name, type: present.length && present.every(cell => typeof cell === "number") ? "Float64" : "Utf8" };
    });
    const rows = parsed.rows.map(row => row.map(cell => cell === "" ? null : cell));
    return {
      sampleDf: tableDataFrame(parsed.headers, rows.slice(0, PROFILE_PREVIEW_ROWS), columns),
      source: rows.length <= LOCAL_PROFILE_MAX_ROWS && rows.length * parsed.headers.length <= LOCAL_PROFILE_MAX_CELLS ? { kind: "js", headers: parsed.headers, rows, columns } : null,
    };
  }
  const completeBytes = file.size <= LOCAL_PROFILE_MAX_BYTES;
  const text = await file.slice(0, LOCAL_PROFILE_MAX_BYTES).text();
  const parsed = Papa.parse<string[]>(text, {
    delimiter: formatId === "tsv" ? "\t" : formatId === "psv" ? "|" : "",
    skipEmptyLines: "greedy",
  });
  // The final row of a byte prefix may end inside a quoted field. Never present it as data.
  const table = completeBytes ? parsed.data : parsed.data.slice(0, -1);
  const headers = table[0]?.map((name) => name.trim()) ?? [];
  if (!headers.length || headers.some((name) => !name) || new Set(headers.map((name) => name.toLowerCase())).size !== headers.length) return null;
  if (completeBytes && parsed.errors.some((error) => error.type === "Quotes")) return null;
  const rawRows = table.slice(1);
  if (rawRows.some((row) => row.length !== headers.length)) return null;
  const complete = completeBytes && rawRows.length <= LOCAL_PROFILE_MAX_ROWS && rawRows.length * headers.length <= LOCAL_PROFILE_MAX_CELLS;
  const shown = complete ? rawRows : rawRows.slice(0, PROFILE_PREVIEW_ROWS);
  const columns: EngineColumn[] = headers.map((name, i) => {
    const present = shown.map((row) => row[i]).filter((cell) => cell !== "");
    // A mixed text/numeric column remains categorical, like a SQL VARCHAR column.
    const numeric = present.length > 0 && present.every((cell) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cell.trim()) && Number.isFinite(Number(cell)));
    return { name, type: numeric ? "Float64" : "Utf8" };
  });
  const rows: DataHubCell[][] = shown.map((row) => row.map((cell, i) => cell === "" ? null : columns[i].type === "Float64" ? Number(cell) : cell));
  if (columns.some((column, i) => column.type === "Float64" && shown.some((row) => /^[+-]?\d+$/.test(row[i].trim()) && !Number.isSafeInteger(Number(row[i]))))) return null;
  return {
    sampleDf: tableDataFrame(headers, rows.slice(0, PROFILE_PREVIEW_ROWS), columns),
    source: complete ? { kind: "js", headers, rows, columns } : null,
  };
}

/** Same null, case-sensitive category and strict numeric rules as the SQL profiler. */
export function profileTypedTable(headers: string[], rows: DataHubCell[][], columns: EngineColumn[]): ColumnProfile[] {
  return headers.map((header, i) => {
    const present = rows.map((row) => row[i] ?? null).filter((cell): cell is Exclude<DataHubCell, null> => cell !== null);
    const base = { header, count: rows.length, missing: rows.length - present.length, distinct: new Set(present.map(String)).size };
    if (!present.length) return { ...base, kind: "empty" };
    if (["Float", "Int", "Uint", "Decimal"].some((prefix) => columns[i].type.startsWith(prefix))) {
      const numeric = profileColumn(header, present.map(Number), present.length).numeric;
      return { ...base, kind: "numeric", numeric };
    }
    const counts = new Map<string, number>();
    for (const cell of present) counts.set(String(cell), (counts.get(String(cell)) ?? 0) + 1);
    const topValues = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([value, count]) => ({ value, count }));
    const boolean = counts.size <= 2 && [...counts.keys()].every((value) => ["true", "false", "yes", "no", "0", "1"].includes(value.trim().toLowerCase()));
    return { ...base, kind: boolean ? "boolean" : "categorical", categorical: { topValues, otherCount: present.length - topValues.reduce((sum, value) => sum + value.count, 0) } };
  });
}
