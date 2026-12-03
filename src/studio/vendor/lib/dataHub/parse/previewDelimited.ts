// A standalone, pure re-parse for the Add Data wizard's "Parse options" step (design artboard 6a:
// delimiter/header-row/infer-types overrides against a live preview). A later pass wired
// delimiter/hasHeaderRow/inferTypes/quoteChar/encoding into the real ingest path too (see
// DataHub.tsx's own importFileJob and this module's own header history) — this file stays a
// separate, decoupled function regardless, since the wizard's live preview only ever reads a
// bounded byte prefix (PREVIEW_SAMPLE_BYTES below) for responsiveness, while the real ingest reads
// the whole file; the two were never meant to share one code path, only the same option shape.

import { coerceCell, tokenizeDelimited } from "./csv";

export interface DelimitedPreviewOptions {
  delimiter: string;
  hasHeaderRow: boolean;
  inferTypes: boolean;
  /** `null` disables quote-handling entirely — see tokenizeDelimited's own doc comment. */
  quoteChar?: string | null;
  /** A `TextDecoder`-compatible label — see previewDelimitedFromFile, the only place this is
   *  actually used (previewDelimited itself takes already-decoded text). */
  encoding?: string;
}

/** A real, detectable parse anomaly within the previewed sample: a data row whose real cell count
 *  doesn't match the header's — the most common, genuinely diagnostic signal for "the delimiter or
 *  quote-character setting is probably wrong" (an unescaped delimiter splits a field into two, an
 *  unmatched quote swallows or leaks a field boundary). `rowIndex` indexes into the returned
 *  `rows` array (i.e., after DELIMITED_PREVIEW_MAX_ROWS truncation), not the file's true row
 *  number, since that's what a caller needs to highlight the right rendered row. */
export interface DelimitedRowError {
  rowIndex: number;
  expectedColumns: number;
  actualColumns: number;
}

export interface DelimitedPreviewResult {
  headers: string[];
  rows: (string | number)[][];
  /** Data rows found in the (possibly truncated, see previewDelimitedFromFile) sampled text —
   *  not necessarily the file's true total row count. */
  sampledDataRowCount: number;
  /** Only ever computed over the rows actually returned in `rows` (the previewed sample) — a
   *  malformed row past DELIMITED_PREVIEW_MAX_ROWS or PREVIEW_SAMPLE_BYTES is invisible to this,
   *  a real, disclosed limit of a preview rather than a full-file validation pass. */
  rowErrors: DelimitedRowError[];
}

export const DELIMITED_PREVIEW_MAX_ROWS = 20;

export function previewDelimited(text: string, options: DelimitedPreviewOptions): DelimitedPreviewResult {
  const delimiter = options.delimiter || ",";
  const quoteChar = options.quoteChar === undefined ? '"' : options.quoteChar;
  const table = tokenizeDelimited(text, delimiter, quoteChar);
  if (table.length === 0) return { headers: [], rows: [], sampledDataRowCount: 0, rowErrors: [] };

  const headers = options.hasHeaderRow ? table[0].map((h) => h.trim()) : table[0].map((_, i) => `column_${i + 1}`);
  const dataRows = options.hasHeaderRow ? table.slice(1) : table;
  const shownRawRows = dataRows.slice(0, DELIMITED_PREVIEW_MAX_ROWS);
  const rows = shownRawRows.map((row) => row.map((cell) => (options.inferTypes ? coerceCell(cell.trim()) : cell.trim())));
  const rowErrors: DelimitedRowError[] = [];
  shownRawRows.forEach((row, rowIndex) => {
    if (row.length !== headers.length) {
      rowErrors.push({ rowIndex, expectedColumns: headers.length, actualColumns: row.length });
    }
  });

  return { headers, rows, sampledDataRowCount: dataRows.length, rowErrors };
}

// Bounds the read regardless of file size — this is a UI preview of the first ~20 rows, not a
// full parse, so there's no reason to read a multi-hundred-MB file's entire text just to show a
// handful of them. A pathologically wide single row could in principle exceed this and get cut
// off mid-field, silently dropped by tokenizeDelimited's own trailing-empty-row trim; not worth
// extra complexity to handle for a live preview.
const PREVIEW_SAMPLE_BYTES = 256 * 1024;

export async function previewDelimitedFromFile(file: File, options: DelimitedPreviewOptions): Promise<DelimitedPreviewResult> {
  const buffer = await file.slice(0, PREVIEW_SAMPLE_BYTES).arrayBuffer();
  // TextDecoder defaults to "utf-8" for an undefined/empty label — matching File.text()'s own
  // behavior exactly when no encoding override is set, so this is a real, not just additive,
  // replacement for the old file.slice(...).text() call, not a behavior change for the common case.
  const text = new TextDecoder(options.encoding || "utf-8").decode(buffer);
  return previewDelimited(text, options);
}
