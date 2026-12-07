import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  /** Set when a row cap was hit and rows were left out (as the Parquet, Arrow and Avro readers do). */
  truncated?: boolean;
}

export interface TensorEntry {
  name: string;
  dtype: string;
  shape: number[];
  elements: number;
  bytes: number;
}

const LISTING_HEADERS = ["array_name", "dtype", "shape", "elements", "bytes"];

/** Normalizes a set of named N-d arrays (HDF5 groups, NPZ members, ...) into a listing table. */
export function buildTensorListTable(entries: TensorEntry[]): ParsedTable {
  const rows: DataHubCell[][] = entries.map((entry) => [
    entry.name,
    entry.dtype,
    JSON.stringify(entry.shape),
    entry.elements,
    entry.bytes,
  ]);
  return { headers: LISTING_HEADERS, rows };
}

function toCell(value: unknown): DataHubCell {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" || typeof value === "string") return value;
  if (value == null) return "";
  return String(value);
}

/**
 * Flattens a 1D or 2D array (typed array, nested array, or array-of-arrays) into a tabular table. With a `rowLimit` only that many rows are made (a .npy of a hundred million
 * numbers would otherwise make a hundred million rows in the page) and `truncated` says rows were left out.
 */
export function arrayToTable(data: unknown, shape: number[], name = "value", rowLimit = Number.POSITIVE_INFINITY): ParsedTable {
  if (shape.length <= 1) {
    const all = Array.isArray(data) || ArrayBuffer.isView(data) ? (data as ArrayLike<unknown>) : null;
    const total = all ? all.length : 1;
    const kept = Math.min(total, rowLimit);
    const flat = all ? Array.from({ length: kept }, (_, i) => all[i]) : [data];
    return { headers: [name], rows: flat.map((v) => [toCell(v)]), ...(kept < total ? { truncated: true } : {}) };
  }

  const numRows = Math.min(shape[0], rowLimit);
  const numCols = shape[1];
  const headers = Array.from({ length: numCols }, (_, i) => `col_${i}`);
  const rows: DataHubCell[][] = [];

  if (Array.isArray(data) && Array.isArray((data as unknown[])[0])) {
    const nested = data as unknown[][];
    for (let r = 0; r < numRows; r++) {
      const rowArr = nested[r] ?? [];
      rows.push(headers.map((_, c) => toCell(rowArr[c])));
    }
  } else {
    const flat: ArrayLike<unknown> = Array.isArray(data) || ArrayBuffer.isView(data) ? (data as ArrayLike<unknown>) : [];
    for (let r = 0; r < numRows; r++) {
      rows.push(headers.map((_, c) => toCell(flat[r * numCols + c])));
    }
  }
  return { headers, rows, ...(numRows < shape[0] ? { truncated: true } : {}) };
}
