import type { RowIndex } from "./types";

/** Delimiter for a line-cursor tabular format, or undefined for delimiter-free formats (JSONL). */
export function delimiterForFormat(formatId: string): string | undefined {
  if (formatId === "csv") return ",";
  if (formatId === "tsv") return "\t";
  if (formatId === "psv") return "|";
  return undefined;
}

/** Normalize the worker's physical-row index once, retaining byte offsets. */
export function dataRowIndex(index: RowIndex, formatId: string, delimiter?: string): RowIndex {
  if (index.headerRows !== undefined) return index;
  const headerRows = formatId === "jsonl" ? 0 : 1;
  return { ...index, headerRows, totalRows: Math.max(0, index.totalRows - headerRows), delimiter: delimiter ?? delimiterForFormat(formatId) };
}
