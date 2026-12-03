import { tableFromIPC } from "apache-arrow";
import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  truncated: boolean;
}

const DEFAULT_ROW_LIMIT = 100_000;

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Reads an Arrow IPC file (also covers Feather v2, which uses the same container format). */
export function parseArrow(buffer: ArrayBuffer, rowLimit: number = DEFAULT_ROW_LIMIT): ParsedTable {
  const table = tableFromIPC(new Uint8Array(buffer));
  const headers = table.schema.fields.map((f) => f.name);
  const rows: DataHubCell[][] = [];
  let count = 0;
  let truncated = false;
  for (const row of table) {
    if (count >= rowLimit) {
      truncated = true;
      break;
    }
    const record = row.toJSON() as Record<string, unknown>;
    rows.push(headers.map((h) => coerceValue(record[h])));
    count++;
  }
  return { headers, rows, truncated };
}
