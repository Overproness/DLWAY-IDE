import { parquetReadObjects, type AsyncBuffer } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  truncated: boolean;
}

const DEFAULT_ROW_LIMIT = 100_000;

function toAsyncBuffer(buffer: ArrayBuffer): AsyncBuffer {
  return {
    byteLength: buffer.byteLength,
    slice: (start: number, end?: number) => buffer.slice(start, end),
  };
}

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Reads a Parquet file. Very large files are capped at `rowLimit` rows rather than paged. */
export async function parseParquet(
  buffer: ArrayBuffer,
  rowLimit: number = DEFAULT_ROW_LIMIT,
): Promise<ParsedTable> {
  const file = toAsyncBuffer(buffer);
  const records = await parquetReadObjects({ file, compressors, rowStart: 0, rowEnd: rowLimit + 1 });
  const truncated = records.length > rowLimit;
  const kept = truncated ? records.slice(0, rowLimit) : records;
  const headers = Array.from(new Set(kept.flatMap((r) => Object.keys(r))));
  const rows = kept.map((record) => headers.map((h) => coerceValue(record[h])));
  return { headers, rows, truncated };
}
