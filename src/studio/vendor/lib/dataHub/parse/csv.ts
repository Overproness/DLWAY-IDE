export interface ParsedTable {
  headers: string[];
  rows: (string | number)[][];
}

/** What a cell has to look like to be read as a number: digits with an optional minus sign, decimal point and exponent. Not zero-padded (00123 is a code, not 123), not signed with a plus
 *  (+923001234567 is a phone number), and not what JavaScript's Number() is generous about (0x1F, 0b101, 1_000, Infinity). Those stay text, as written. */
const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$|^-?\.\d+(?:[eE][+-]?\d+)?$/;

/** A cell read as a number when it is written as one, else as the text it was written as. */
export function coerceCell(raw: string): string | number {
  if (raw === "") return "";
  if (!NUMBER_TEXT.test(raw)) return raw;
  const n = Number(raw);
  return !Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)) ? raw : n;
}

/**
 * Quote-aware tokenizer: splits delimited text into rows of raw string cells.
 * Handles doubled-quote escapes and quoted fields containing the delimiter or embedded newlines.
 *
 * Same state machine as a naive char-by-char scanner (identical branches, in
 * the same order, on the same conditions) — the difference is purely in how
 * `field` is built. A naive scanner does `field += ch` once per character,
 * which on multi-hundred-MB files dominates parse time. This instead tracks
 * `segStart` (the start of the current run of literal, not-yet-flushed
 * characters) and only materializes a substring via `slice` at each
 * boundary (delimiter/quote-toggle/CR/LF), so a run of N plain characters
 * costs one slice instead of N concatenations.
 *
 * `quoteChar` defaults to `"` (the original, only-ever behavior) — pass a different single
 * character (e.g. `'`) for a real quote-character override, or `null` to disable quote-handling
 * entirely (every character, `"` included, is treated as plain content — for a source that never
 * quotes fields and happens to use `"` literally inside a value).
 */
export function tokenizeDelimited(text: string, delimiter: string, quoteChar: string | null = '"'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  let segStart = 0;
  const n = text.length;

  const flushSeg = () => {
    if (i > segStart) field += text.slice(segStart, i);
  };
  const pushField = () => {
    flushSeg();
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === quoteChar) {
        flushSeg();
        if (text[i + 1] === quoteChar) {
          field += quoteChar;
          i += 2;
          segStart = i;
          continue;
        }
        inQuotes = false;
        i++;
        segStart = i;
        continue;
      }
      // Literal content (including \r/\n, which are preserved verbatim
      // inside quotes) — stays in the unflushed run, batched in later.
      i++;
      continue;
    }
    // Quote only opens a quoted field right at the field's first character
    // — field === "" alone isn't enough to prove that (there can be an
    // unflushed run already sitting in [segStart, i) with field still "");
    // i === segStart confirms nothing has been scanned into this field yet.
    if (quoteChar !== null && ch === quoteChar && field === "" && i === segStart) {
      inQuotes = true;
      i++;
      segStart = i;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      i++;
      segStart = i;
      continue;
    }
    if (ch === "\r") {
      // Outside quotes, \r is always silently dropped — never part of the
      // field, never a boundary by itself (only \n ends a row).
      flushSeg();
      i++;
      segStart = i;
      continue;
    }
    if (ch === "\n") {
      pushRow();
      i++;
      segStart = i;
      continue;
    }
    i++;
  }
  // Flush any trailing unflushed run before the length check below — and
  // advance segStart past it, so the flushSeg() inside pushRow()'s own
  // pushField() call is a no-op instead of re-appending the same slice.
  flushSeg();
  segStart = i;
  if (field.length > 0 || row.length > 0) pushRow();

  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") {
    rows.pop();
  }

  return rows;
}

/** Real overrides for the Add Data wizard's own parse-options step (design artboard 6a) — see
 *  previewDelimited.ts's DelimitedPreviewOptions, which this mirrors exactly. All default to
 *  today's original, always-on behavior (a header row, always coerce numeric-looking cells, a `"`
 *  quote character), so every existing caller (cursor.ts, the worker dispatch's own default path)
 *  is byte-for-byte unaffected unless it explicitly opts into an override. */
export interface DelimitedParseOptions {
  hasHeaderRow?: boolean;
  inferTypes?: boolean;
  /** `null` disables quote-handling entirely — see tokenizeDelimited's own doc comment. */
  quoteChar?: string | null;
}

export function parseDelimited(text: string, delimiter: string = ",", options?: DelimitedParseOptions): ParsedTable {
  const rows = tokenizeDelimited(text, delimiter, options?.quoteChar === undefined ? '"' : options.quoteChar);
  if (!rows.length) return { headers: [], rows: [] };
  const hasHeaderRow = options?.hasHeaderRow ?? true;
  const inferTypes = options?.inferTypes ?? true;
  const headers = hasHeaderRow ? rows[0].map((h) => h.trim()) : rows[0].map((_, i) => `column_${i + 1}`);
  const dataRowsSource = hasHeaderRow ? rows.slice(1) : rows;
  // Indexed loop instead of dataRowsSource.map(...) — skips allocating a
  // throwaway copy of the (potentially large) row-reference array before
  // mapping it.
  const dataRows: (string | number)[][] = new Array(dataRowsSource.length);
  for (let i = 0; i < dataRowsSource.length; i++) {
    dataRows[i] = dataRowsSource[i].map((cell) => {
      const trimmed = cell.trim();
      return inferTypes ? coerceCell(trimmed) : trimmed;
    });
  }
  return { headers, rows: dataRows };
}

/** Same tokenizer, but every row is treated as data — for cursor row-windows that already exclude the header. */
export function parseDelimitedRows(text: string, delimiter: string = ","): (string | number)[][] {
  return tokenizeDelimited(text, delimiter).map((r) => r.map((cell) => coerceCell(cell.trim())));
}

export function parseCSV(text: string, options?: DelimitedParseOptions): ParsedTable {
  return parseDelimited(text, ",", options);
}

export function parseTSV(text: string, options?: DelimitedParseOptions): ParsedTable {
  return parseDelimited(text, "\t", options);
}
