// lib/export/csv.ts
// The CSV a step writes, with the options a person expects of a CSV writer: the separator, when to quote, the line ending, a byte-order mark for Excel, a header or not, the text for an empty
// cell, the decimal separator of a locale that writes 1,5, and how a date is written. The defaults are what the plain CSV writer has always written (comma, quotes only where needed, LF, no mark,
// a header, empty for empty, ISO dates).
import type { CellValue, ColumnType } from "@/lib/ml/preprocessing/types";

export interface CsvWriteOptions {
  delimiter?: "," | ";" | "\t" | "|";
  /** minimal: only a field that holds the delimiter, a quote or a line break. all: every field. non-numeric: text and dates, not numbers. none: never (a field that would need it is counted in `forcedQuotes`). */
  quote?: "minimal" | "all" | "non-numeric" | "none";
  lineEnding?: "lf" | "crlf";
  /** UTF-8 with a byte-order mark, which Excel needs to read accents in a CSV it opens by double click. */
  bom?: boolean;
  header?: boolean;
  /** What an empty cell is written as: nothing, or NULL, NA, N/A… */
  nullText?: string;
  decimalSeparator?: "." | ",";
  /** How a date is written, in the tokens of the grids (YYYY-MM-DD, DD/MM/YYYY, MMM D, YYYY); ISO when not set. */
  dateFormat?: string;
}

export interface CsvColumn {
  name: string;
  type?: ColumnType;
}

const isDateType = (t: ColumnType | undefined): boolean => t === "datetime";

/** A date cell as a moment: a number of milliseconds, or ISO text. */
function moment(value: CellValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : /(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(t) ? null : t;
}

/** ISO text for a moment: the date alone when it is midnight UTC, else the date and time. */
export function isoOf(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.replace(".000Z", "Z");
}

const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const two = (n: number): string => String(n).padStart(2, "0");

/** A moment written with a pattern of the grids' tokens (YYYY, YY, MMMM, MMM, MM, M, DD, D, HH, hh, mm, ss, A), in UTC, so a file reads the same wherever it is written. */
export function formatDateUtc(ms: number, pattern: string): string {
  const d = new Date(ms);
  const hours = d.getUTCHours();
  const parts: Record<string, string> = {
    YYYY: String(d.getUTCFullYear()), YY: String(d.getUTCFullYear()).slice(-2), MMMM: MONTHS_LONG[d.getUTCMonth()], MMM: MONTHS_LONG[d.getUTCMonth()].slice(0, 3), MM: two(d.getUTCMonth() + 1), M: String(d.getUTCMonth() + 1),
    DD: two(d.getUTCDate()), D: String(d.getUTCDate()), HH: two(hours), hh: two(hours % 12 === 0 ? 12 : hours % 12), mm: two(d.getUTCMinutes()), ss: two(d.getUTCSeconds()), A: hours < 12 ? "AM" : "PM",
  };
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|HH|hh|mm|ss|A/g, (token) => parts[token]);
}

export interface CsvResult {
  text: string;
  /** Fields that held the delimiter, a quote or a line break while quoting was set to "none". */
  forcedQuotes: number;
  rows: number;
}

export function csvWrite(columns: readonly CsvColumn[], rows: readonly (readonly CellValue[])[], options: CsvWriteOptions = {}): CsvResult {
  const delimiter = options.delimiter ?? ",";
  const quote = options.quote ?? "minimal";
  const eol = options.lineEnding === "crlf" ? "\r\n" : "\n";
  const nullText = options.nullText ?? "";
  const decimal = options.decimalSeparator ?? ".";
  let forced = 0;
  const needs = (text: string): boolean => text.includes(delimiter) || text.includes('"') || text.includes("\n") || text.includes("\r");
  const field = (value: CellValue | undefined, type: ColumnType | undefined): string => {
    const empty = value === null || value === undefined || (typeof value === "number" && Number.isNaN(value));
    if (empty) return quote === "all" && nullText !== "" ? `"${nullText.replace(/"/g, '""')}"` : nullText;
    let text: string;
    let numeric = false;
    if (isDateType(type) && typeof value !== "boolean") {
      const ms = moment(value);
      text = ms === null ? String(value) : options.dateFormat ? formatDateUtc(ms, options.dateFormat) : isoOf(ms);
    } else if (typeof value === "number") {
      numeric = true;
      text = String(value);
      if (decimal === ",") text = text.replace(".", ",");
    } else {
      text = typeof value === "boolean" ? (value ? "true" : "false") : String(value);
    }
    const mustQuote = needs(text);
    if (quote === "none") {
      if (mustQuote) forced++;
      return mustQuote ? `"${text.replace(/"/g, '""')}"` : text;
    }
    if (quote === "all" || (quote === "non-numeric" && !numeric) || mustQuote) return `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const headerField = (name: string): string => (quote === "all" || needs(name) ? `"${name.replace(/"/g, '""')}"` : name);
  const lines: string[] = [];
  if (options.header !== false) lines.push(columns.map((c) => headerField(c.name)).join(delimiter));
  for (const row of rows) lines.push(columns.map((c, i) => field(row[i], c.type)).join(delimiter));
  const body = lines.length > 0 ? lines.join(eol) + eol : "";
  return { text: (options.bom ? "﻿" : "") + body, forcedQuotes: forced, rows: rows.length };
}

/** The rows of a CSV written with these options, read back into cells (for a test or for appending): quotes, the delimiter, line endings of either kind, and a leading mark. */
export function csvParse(text: string, options: Pick<CsvWriteOptions, "delimiter"> = {}): string[][] {
  const delimiter = options.delimiter ?? ",";
  const src = text.startsWith("﻿") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}
