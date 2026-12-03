import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) ? n : value;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value == null) return "";
  return JSON.stringify(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value };
}

/** Parses newline-delimited JSON (one JSON value per line). Column union is taken from the first `sampleLimit` rows. */
export function parseJSONL(text: string, sampleLimit = 1000): ParsedTable {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const records = lines.map((line) => asRecord(JSON.parse(line)));
  const headerSource = records.slice(0, sampleLimit);
  const headers = Array.from(new Set(headerSource.flatMap((r) => Object.keys(r))));
  const rows = records.map((record) => headers.map((h) => coerceValue(record[h])));
  return { headers, rows };
}

/** Parses a text blob of multiple JSONL lines against a fixed header list — used by cursor row-windows. */
export function parseJSONLRows(text: string, headers: string[]): DataHubCell[][] {
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const record = asRecord(JSON.parse(line));
      return headers.map((h) => coerceValue(record[h]));
    });
}
