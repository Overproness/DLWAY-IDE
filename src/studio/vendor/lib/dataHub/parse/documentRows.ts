import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

export interface DocumentRowInput {
  doc_id: string;
  source_file: string;
  location: string;
  text: string;
  [extra: string]: DataHubCell;
}

const BASE_HEADERS = ["doc_id", "source_file", "location", "text", "char_count", "token_estimate"];

/** Normalizes document chunks (one row per page/paragraph/chapter/cue) into the shared document table shape. */
export function buildDocumentTable(rows: DocumentRowInput[], extraHeaders: string[] = []): ParsedTable {
  const headers = [...BASE_HEADERS, ...extraHeaders];
  const tableRows = rows.map((row) => {
    const text = String(row.text ?? "");
    const full: Record<string, DataHubCell> = {
      ...row,
      char_count: text.length,
      token_estimate: Math.ceil(text.length / 4), // chars/4 heuristic — no tokenizer dependency
    };
    return headers.map((h) => full[h] ?? "");
  });
  return { headers, rows: tableRows };
}
