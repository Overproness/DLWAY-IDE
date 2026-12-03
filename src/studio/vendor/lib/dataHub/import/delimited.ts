// Reading a delimited text file with every option the import wizards of Excel, Power Query, KNIME and Tableau give: the encoding (byte-order marks, UTF-16, Windows-1252, Shift-JIS, GB18030), a delimiter that is found or chosen
// (one or several characters), the quote and escape characters, quotes ignored, lines to skip at the top and the bottom (or until a pattern), comment lines, the header on any row or spread over several rows or absent,
// ragged lines counted and padded or dropped, columns kept as text, the type of each column found from a sample or from every row, columns picked and renamed, and a sample taken (first N, random N, a percentage, every Nth).
// Pure functions of the bytes and the options; the Add Data wizard and the tests call the same ones.

import type { CellValue, ColumnType, DataFrame } from "../../ml/preprocessing/types";

export type RaggedLong = "extra" | "truncate" | "error" | "drop";
export type RaggedShort = "pad" | "error" | "drop";

export interface DelimitedImportOptions {
  /** A TextDecoder label ("utf-8", "utf-16le", "windows-1252", "shift_jis", "gb18030"…), or "auto" to read the byte-order mark and guess. */
  encoding?: string;
  /** One or more characters ("," ";" "\t" "|" "||"), or "auto" to find it from the first lines. */
  delimiter?: string;
  /** Split every line on this regular expression instead of a fixed delimiter (runs of spaces in a report, " - ", ",\s*", "[;|]"). Quotes are ordinary characters then, and a line is a record. */
  delimiterPattern?: string;
  /** The quote character; null reads quotes as ordinary characters. Default ". */
  quote?: string | null;
  /** How a quote is written inside a quoted field: doubled ("" — the CSV way), after a backslash, or either. Default doubled. */
  escape?: "double" | "backslash" | "both";
  /** Lines (not records) cut off the top before anything is read. */
  skipTop?: number;
  /** Lines are cut off the top until one matches this regular expression (that line is kept). */
  skipUntil?: string;
  /** Records cut off the bottom (a totals line). */
  skipBottom?: number;
  /** A record is cut off the bottom while it matches this regular expression (a "Total" footer). */
  skipBottomWhile?: string;
  /** Lines that start with this are ignored (a "#" or "//"). */
  comment?: string;
  /** "first": the first record is the header. "none": there is none, columns are named column_1…. A number: the header is that record (1 is the first after the skipped lines). An array of numbers: the header is those records joined. */
  header?: "first" | "none" | number | number[];
  /** What joins the pieces of a header spread over several rows. Default a space. */
  headerSeparator?: string;
  /** A merged header cell is empty to its right: fill it with the cell on its left (for multi-row headers). Default true. */
  fillMergedHeader?: boolean;
  /** Records with fewer fields than the header. */
  short?: RaggedShort;
  /** Records with more. */
  long?: RaggedLong;
  /** The words that are an empty cell. Default: nothing but the empty string. */
  nullValues?: string[];
  /** Cut the spaces around every cell. Default false: a name with spaces around it is kept as written. */
  trim?: boolean;
  /** Columns kept exactly as text (a postcode 02134), by name or number (1-based); "all" for every column. */
  textColumns?: (string | number)[] | "all";
  /** Where the type of a column is found: the first rows, every row, or nowhere (all text). */
  infer?: "sample" | "full" | "none";
  sampleRows?: number;
  /** The text of a date or a date-time read as one (ISO yyyy-mm-dd, with an optional time). Default true. */
  inferDates?: boolean;
  /** Columns to keep or drop, and new names, applied after the header is known. */
  include?: string[];
  exclude?: string[];
  rename?: Record<string, string>;
  /** Take only some rows. */
  limit?: { kind: "first" | "random" | "percent" | "every"; n: number; seed?: number };
}

export interface ImportError {
  /** The line of the file the record starts on (1-based, counted from the top of the file, skipped lines included). */
  line: number;
  kind: "short" | "long";
  expected: number;
  actual: number;
}

export interface DelimitedImport {
  df: DataFrame;
  encoding: string;
  delimiter: string;
  headerRows: number;
  skippedTop: number;
  skippedBottom: number;
  comments: number;
  errors: ImportError[];
  /** Rows read before any limit. */
  rowsRead: number;
}

// ---- bytes to text ---------------------------------------------------------------------------------------------------------------------------------------------

/** The encoding of some bytes, from a byte-order mark, a run of null bytes (UTF-16 without one), or whether they are valid UTF-8; Windows-1252 otherwise. */
export function sniffEncoding(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const n = Math.min(bytes.length, 4096);
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) (i % 2 === 0 ? evenNul++ : oddNul++);
  if (n > 8 && oddNul > n / 4 && evenNul < n / 50) return "utf-16le";
  if (n > 8 && evenNul > n / 4 && oddNul < n / 50) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

export function decodeBytes(bytes: Uint8Array, encoding = "auto"): { text: string; encoding: string } {
  const label = encoding.toLowerCase() === "auto" ? sniffEncoding(bytes) : encoding.toLowerCase();
  // The decoder drops a byte-order mark on its own for UTF-8 and the UTF-16s.
  return { text: new TextDecoder(label).decode(bytes), encoding: label };
}

// ---- delimiter -------------------------------------------------------------------------------------------------------------------------------------------------

const CANDIDATES = [",", ";", "\t", "|", ":"];

/** The delimiter that splits the first lines into the same number of fields (more than one) the most consistently. */
export function sniffDelimiter(text: string, quote: string | null = '"'): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "").slice(0, 40);
  let best = ",";
  let bestScore = -1;
  for (const d of CANDIDATES) {
    const counts = lines.map((l) => countOutsideQuotes(l, d, quote));
    const positive = counts.filter((c) => c > 0);
    if (positive.length < Math.max(2, Math.ceil(lines.length * 0.6))) continue;
    const mode = [...new Set(positive)].sort((a, b) => positive.filter((x) => x === b).length - positive.filter((x) => x === a).length)[0];
    const consistent = positive.filter((c) => c === mode).length / lines.length;
    const score = consistent * 1000 + mode;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function countOutsideQuotes(line: string, d: string, quote: string | null): number {
  let n = 0;
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    if (quote && line[i] === quote) inQ = !inQ;
    else if (!inQ && line.startsWith(d, i)) n++;
  }
  return n;
}

// ---- records ---------------------------------------------------------------------------------------------------------------------------------------------------

interface RawRecord {
  fields: string[];
  line: number;
}

/** Splits text into records of fields. A record can span lines when a quoted field holds a line break. */
/** A regular expression a line is cut at, checked once: an invalid one is named, and a pattern that matches nothing at all (an empty one) is refused. */
export function splitterOf(pattern: string): RegExp {
  let re: RegExp;
  try {
    re = new RegExp(pattern, "g");
  } catch (err) {
    throw new Error(`“${pattern}” is not a valid regular expression: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (re.test("")) throw new Error(`“${pattern}” matches the empty text, so it cannot split a line. Use something that matches the separator itself, such as \\s{2,} or ,\\s*.`);
  return re;
}

/** A line cut at every match of the pattern (the matches themselves are not kept, whatever groups they have). */
export function splitLineOnPattern(line: string, re: RegExp): string[] {
  const fields: string[] = [];
  let from = 0;
  re.lastIndex = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m[0] === "") {
      re.lastIndex++;
      continue;
    }
    fields.push(line.slice(from, m.index));
    from = m.index + m[0].length;
  }
  fields.push(line.slice(from));
  return fields;
}

/** Records for a file split on a pattern: one record to a line, blank lines left out. */
export function splitRecordsOnPattern(text: string, re: RegExp, comment?: string): { records: RawRecord[]; comments: number } {
  const records: RawRecord[] = [];
  let comments = 0;
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") return;
    if (comment && line.startsWith(comment)) {
      comments++;
      return;
    }
    records.push({ fields: splitLineOnPattern(line, re), line: i + 1 });
  });
  return { records, comments };
}

export function tokenizeRecords(text: string, delimiter: string, quote: string | null, escape: "double" | "backslash" | "both", comment?: string): { records: RawRecord[]; comments: number } {
  const records: RawRecord[] = [];
  let comments = 0;
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let atRecordStart = true;
  const n = text.length;
  const dl = delimiter.length;
  const backslash = escape !== "double";
  const doubled = escape !== "backslash";
  let i = 0;
  const endRecord = (): void => {
    row.push(field);
    records.push({ fields: row, line: recordLine });
    row = [];
    field = "";
    atRecordStart = true;
  };
  while (i < n) {
    const ch = text[i];
    if (atRecordStart) {
      recordLine = line;
      if (comment && text.startsWith(comment, i)) {
        const eol = text.indexOf("\n", i);
        comments++;
        if (eol < 0) break;
        i = eol + 1;
        line++;
        continue;
      }
      atRecordStart = false;
    }
    if (inQuotes) {
      if (backslash && ch === "\\" && i + 1 < n) {
        field += text[i + 1];
        if (text[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (quote && ch === quote) {
        if (doubled && text[i + 1] === quote) {
          field += quote;
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (ch === "\n") line++;
      field += ch;
      i++;
      continue;
    }
    if (quote && ch === quote && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      row.push(field);
      field = "";
      i += dl;
      continue;
    }
    if (ch === "\r") {
      i++;
      continue;
    }
    if (ch === "\n") {
      endRecord();
      line++;
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (field !== "" || row.length > 0 || inQuotes) endRecord();
  // A file ending in a line break has no last empty record.
  while (records.length && records[records.length - 1].fields.length === 1 && records[records.length - 1].fields[0] === "") records.pop();
  return { records, comments };
}

// ---- types ------------------------------------------------------------------------------------------------------------------------------------------------------

const INT = /^-?(?:0|[1-9]\d*)$/;
const DEC = /^-?(?:0|[1-9]\d*)?\.\d+$|^-?(?:0|[1-9]\d*)(?:\.\d+)?[eE][+-]?\d+$|^-?(?:0|[1-9]\d*)\.\d+$/;
const BOOL = /^(true|false)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

function detectType(cells: (string | null)[], dates: boolean): ColumnType {
  const present = cells.filter((c): c is string => c !== null);
  if (present.length === 0) return "string";
  if (present.every((c) => BOOL.test(c))) return "boolean";
  if (present.every((c) => INT.test(c) && Number.isSafeInteger(Number(c)))) return "int64";
  if (present.every((c) => INT.test(c) || DEC.test(c)) && present.every((c) => Number.isFinite(Number(c)))) return "float64";
  if (dates && present.every((c) => DATE.test(c))) return "datetime";
  return "string";
}

function convert(cell: string | null, type: ColumnType): CellValue {
  if (cell === null) return null;
  switch (type) {
    case "boolean":
      return cell.toLowerCase() === "true";
    case "int64":
    case "float64":
      return Number(cell);
    default:
      return cell;
  }
}

// ---- the import ------------------------------------------------------------------------------------------------------------------------------------------------

function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function importDelimited(source: Uint8Array | string, options: DelimitedImportOptions = {}): DelimitedImport {
  const decoded = typeof source === "string" ? { text: source, encoding: "utf-8" } : decodeBytes(source, options.encoding ?? "auto");
  let text = decoded.text;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const quote = options.quote === undefined ? '"' : options.quote;

  // Lines cut off the top, by number or until a pattern.
  let skippedTop = 0;
  if (options.skipTop && options.skipTop > 0) {
    let at = 0;
    for (let k = 0; k < options.skipTop; k++) {
      const eol = text.indexOf("\n", at);
      if (eol < 0) {
        at = text.length;
        break;
      }
      at = eol + 1;
    }
    skippedTop = options.skipTop;
    text = text.slice(at);
  }
  if (options.skipUntil) {
    const re = new RegExp(options.skipUntil);
    const lines = text.split("\n");
    const found = lines.findIndex((l) => re.test(l.replace(/\r$/, "")));
    if (found > 0) {
      skippedTop += found;
      text = lines.slice(found).join("\n");
    }
  }

  const pattern = options.delimiterPattern !== undefined && options.delimiterPattern !== "" ? splitterOf(options.delimiterPattern) : null;
  const delimiter = pattern ? `/${options.delimiterPattern}/` : !options.delimiter || options.delimiter === "auto" ? sniffDelimiter(text, quote) : options.delimiter;
  const { records: all, comments } = pattern ? splitRecordsOnPattern(text, pattern, options.comment) : tokenizeRecords(text, delimiter, quote, options.escape ?? "double", options.comment);
  let records = all;

  // A footer.
  let skippedBottom = 0;
  if (options.skipBottomWhile) {
    const re = new RegExp(options.skipBottomWhile, "i");
    while (records.length && re.test(records[records.length - 1].fields.join(delimiter))) {
      records = records.slice(0, -1);
      skippedBottom++;
    }
  }
  if (options.skipBottom && options.skipBottom > 0) {
    records = records.slice(0, Math.max(0, records.length - options.skipBottom));
    skippedBottom += options.skipBottom;
  }

  // The header.
  const headerSpec = options.header ?? "first";
  let headerRecords: RawRecord[] = [];
  let body = records;
  if (headerSpec === "none") headerRecords = [];
  else {
    const rowsAsked = Array.isArray(headerSpec) ? headerSpec : [typeof headerSpec === "number" ? headerSpec : 1];
    const last = Math.max(...rowsAsked);
    headerRecords = rowsAsked.map((r) => records[r - 1]).filter(Boolean);
    body = records.slice(last);
  }
  const width = Math.max(headerRecords.length ? Math.max(...headerRecords.map((r) => r.fields.length)) : 0, ...(headerRecords.length ? [] : body.slice(0, 50).map((r) => r.fields.length)), 0);
  const sep = options.headerSeparator ?? " ";
  let headers: string[];
  if (headerRecords.length === 0) headers = Array.from({ length: width }, (_, i) => `column_${i + 1}`);
  else {
    const filled = headerRecords.map((r) => {
      const cells = Array.from({ length: width }, (_, i) => (r.fields[i] ?? "").trim());
      if (headerRecords.length > 1 && options.fillMergedHeader !== false) {
        for (let i = 1; i < cells.length; i++) if (cells[i] === "") cells[i] = cells[i - 1];
      }
      return cells;
    });
    headers = Array.from({ length: width }, (_, i) => filled.map((r) => r[i]).filter((x) => x !== "").join(sep) || `column_${i + 1}`);
    // Equal names get a number so no column hides another.
    const seen = new Map<string, number>();
    headers = headers.map((h) => {
      const k = seen.get(h) ?? 0;
      seen.set(h, k + 1);
      return k === 0 ? h : `${h}_${k + 1}`;
    });
  }

  // Ragged records.
  const errors: ImportError[] = [];
  const shortMode = options.short ?? "pad";
  const longMode = options.long ?? "extra";
  const rows: (string | null)[][] = [];
  const extraWidth = { value: width };
  const nullSet = new Set(options.nullValues ?? [""]);
  const trim = options.trim === true;
  const norm = (c: string): string | null => {
    const v = trim ? c.trim() : c;
    return nullSet.has(v) ? null : v;
  };
  for (const r of body) {
    const len = r.fields.length;
    if (len < width) {
      errors.push({ line: r.line, kind: "short", expected: width, actual: len });
      if (shortMode === "error") throw new Error(`Line ${r.line} has ${len} fields; the header has ${width}.`);
      if (shortMode === "drop") continue;
    } else if (len > width) {
      errors.push({ line: r.line, kind: "long", expected: width, actual: len });
      if (longMode === "error") throw new Error(`Line ${r.line} has ${len} fields; the header has ${width}.`);
      if (longMode === "drop") continue;
      if (longMode === "extra") extraWidth.value = Math.max(extraWidth.value, len);
    }
    rows.push(r.fields.map(norm));
  }
  const finalWidth = extraWidth.value;
  for (let k = width; k < finalWidth; k++) headers.push(`extra_${k - width + 1}`);
  const fixed = rows.map((r) => {
    const out = r.length > finalWidth ? r.slice(0, finalWidth) : r.slice();
    while (out.length < finalWidth) out.push(null);
    return out;
  });
  const rowsRead = fixed.length;

  // Which rows stay.
  let kept = fixed;
  const limit = options.limit;
  if (limit) {
    const n = Math.max(0, Math.trunc(limit.n));
    if (limit.kind === "first") kept = fixed.slice(0, n);
    else if (limit.kind === "every") kept = fixed.filter((_, i) => n > 0 && i % n === 0);
    else if (limit.kind === "percent") {
      const rnd = seeded(limit.seed ?? 42);
      kept = fixed.filter(() => rnd() * 100 < n);
    } else {
      // A random N: choose N positions without replacement, keep the file's order.
      const rnd = seeded(limit.seed ?? 42);
      const idx = Array.from({ length: fixed.length }, (_, i) => i);
      for (let i = idx.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      kept = idx.slice(0, n).sort((a, b) => a - b).map((i) => fixed[i]);
    }
  }

  // Columns kept as text, then the types.
  const forcedText = (name: string, index: number): boolean => options.textColumns === "all" || (Array.isArray(options.textColumns) && options.textColumns.some((t) => t === name || t === index + 1));
  const inferMode = options.infer ?? "sample";
  const sampleN = options.sampleRows ?? 1000;
  const columns = headers.map((name, ci) => {
    const cells = kept.map((r) => r[ci] ?? null);
    const type: ColumnType = forcedText(name, ci) || inferMode === "none" ? "string" : detectType(inferMode === "sample" ? cells.slice(0, sampleN) : cells, options.inferDates !== false);
    // A column typed from a sample can still have a value later that does not fit (a decimal after a thousand whole numbers): every row is read again and the type widens, to text if need be.
    const fits = type === "string" || type === "datetime" || cells.every((c) => c === null || detectType([c], false) === type || (type === "float64" && detectType([c], false) === "int64"));
    const finalType: ColumnType = fits ? type : detectType(cells, options.inferDates !== false);
    return { name, type: finalType, values: cells.map((c) => convert(c, finalType)) };
  });

  // Pick and rename.
  let picked = columns;
  if (options.include?.length) picked = options.include.map((n) => columns.find((c) => c.name === n)).filter((c): c is (typeof columns)[number] => c !== undefined);
  if (options.exclude?.length) picked = picked.filter((c) => !options.exclude?.includes(c.name));
  if (options.rename) picked = picked.map((c) => ({ ...c, name: options.rename?.[c.name] ?? c.name }));

  return {
    df: { rowCount: kept.length, columns: picked },
    encoding: decoded.encoding,
    delimiter,
    headerRows: headerRecords.length,
    skippedTop,
    skippedBottom,
    comments,
    errors,
    rowsRead,
  };
}

/** A text file as one row for each line: its number and its text. A starting point for a log or any file with no columns, to be taken apart with a regular expression. */
export function readLines(source: Uint8Array | string, options: { encoding?: string; skipEmpty?: boolean; keepNumbers?: boolean } = {}): DataFrame {
  const text = (typeof source === "string" ? source : decodeBytes(source, options.encoding ?? "auto").text).replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const numbers = lines.map((_, i) => i + 1);
  const keep = options.skipEmpty ? numbers.filter((n) => lines[n - 1].trim() !== "") : numbers;
  const columns: DataFrame["columns"] = [];
  if (options.keepNumbers !== false) columns.push({ name: "line_number", type: "int64", values: keep });
  columns.push({ name: "line", type: "string", values: keep.map((n) => lines[n - 1]) });
  return { rowCount: keep.length, columns };
}
