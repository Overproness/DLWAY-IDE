import avro from "avsc";
import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  truncated: boolean;
}

const DEFAULT_ROW_LIMIT = 100_000;

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value == null) return "";
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Reads an Avro Object Container File. Very large files are capped at `rowLimit` records. */
export function parseAvro(
  buffer: ArrayBuffer,
  rowLimit: number = DEFAULT_ROW_LIMIT,
): Promise<ParsedTable> {
  return new Promise((resolve, reject) => {
    const decoder = new avro.streams.BlockDecoder();
    const records: Record<string, unknown>[] = [];
    let truncated = false;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      const headers = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
      const rows = records.map((record) => headers.map((h) => coerceValue(record[h])));
      resolve({ headers, rows, truncated });
    };

    decoder.on("data", (record: Record<string, unknown>) => {
      if (records.length >= rowLimit) {
        truncated = true;
        return;
      }
      records.push(record);
    });
    decoder.on("end", finish);
    decoder.on("close", finish);
    decoder.on("error", (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    decoder.end(new Uint8Array(buffer));
  });
}
