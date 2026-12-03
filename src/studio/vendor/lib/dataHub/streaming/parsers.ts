// What a board prints, read as numbers. Three line formats cover almost every student sketch:
//   plotter  temp:23.4,hum:51.2 or ax:0.01 ay:-0.98 az:0.12 (the Arduino Serial Plotter's own format, also with =), or bare numbers
//   csv      t,ax,ay,az on the first line, then 1203,0.01,-0.98,0.12 (a header is optional; , ; tab or spaces separate)
//   jsonl    {"t":1203,"temp":23.4} one object per line (numbers and booleans become channels)
// The format is guessed from the first lines and can be overridden. A line that does not fit is reported, never dropped quietly. A board may also send binary frames (binary.ts), which are never
// guessed: their layout has to be described.

import type { FrameSpec } from "./binary";

export type LineFormat = "plotter" | "csv" | "jsonl" | "binary";

export interface FormatSpec {
  format: LineFormat;
  /** csv: the separator between values. */
  delimiter?: string;
  /** csv: the channel names, from the header or made up (value1, value2…). */
  columns?: string[];
  /** csv: the first line is a header, so a repeat of it (the board restarted) is not data. */
  hasHeader?: boolean;
  /** binary: how a frame is laid out. */
  frame?: FrameSpec;
}

export type LineResult =
  | { ok: true; names: readonly string[]; values: readonly number[] }
  | { ok: false; reason: string; /** A line that is expected noise (a repeated header), not an error. */ skip?: boolean };

export type LineParser = (line: string) => LineResult;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MISSING = /^(?:nan|null|none|-|--|n\/a)$/i;
const LABEL = /^([A-Za-z_][A-Za-z0-9_.\-/]*)\s*[:=]\s*(.+)$/;
const TOKEN_SEPARATOR = /[\s,;]+/;

/** A value as a number; NaN for "missing"; undefined when it is neither. */
export function parseNumber(token: string): number | undefined {
  const t = token.trim();
  if (NUMBER.test(t)) return Number(t);
  if (MISSING.test(t)) return NaN;
  if (/^[+-]?inf(?:inity)?$/i.test(t)) return undefined;
  return undefined;
}

function splitCsv(line: string, delimiter: string): string[] {
  return delimiter === " " ? line.trim().split(/\s+/) : line.split(delimiter).map((s) => s.trim());
}

function parsePlotterLine(line: string): LineResult {
  const tokens = line.trim().split(TOKEN_SEPARATOR).filter(Boolean);
  if (tokens.length === 0) return { ok: false, reason: "empty", skip: true };
  const names: string[] = [];
  const values: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const labelled = LABEL.exec(tokens[i]);
    const valueText = labelled ? labelled[2] : tokens[i];
    const value = parseNumber(valueText);
    if (value === undefined) return { ok: false, reason: `"${tokens[i].slice(0, 24)}" is not a number` };
    names.push(labelled ? labelled[1] : `value${i + 1}`);
    values.push(value);
  }
  return { ok: true, names, values };
}

function parseJsonLine(line: string): LineResult {
  const text = line.trim();
  if (!text.startsWith("{")) return { ok: false, reason: "not a JSON object" };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "not a JSON object" };
  const names: string[] = [];
  const values: number[] = [];
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (typeof value === "number") {
      names.push(key);
      values.push(Number.isFinite(value) ? value : NaN);
    } else if (typeof value === "boolean") {
      names.push(key);
      values.push(value ? 1 : 0);
    } else if (value === null) {
      names.push(key);
      values.push(NaN);
    }
  }
  return names.length > 0 ? { ok: true, names, values } : { ok: false, reason: "the object has no numbers in it" };
}

/** A parser for a chosen format. The returned function is cheap enough to run at several kilohertz. */
export function createLineParser(spec: FormatSpec): LineParser {
  if (spec.format === "plotter") return parsePlotterLine;
  if (spec.format === "jsonl") return parseJsonLine;
  // Binary frames are decoded from the bytes, not from lines.
  if (spec.format === "binary") return () => ({ ok: false, reason: "binary frames are not read as lines" });
  const delimiter = spec.delimiter ?? ",";
  const columns = spec.columns ?? [];
  const headerLine = spec.hasHeader ? columns.join(delimiter === " " ? " " : delimiter) : null;
  return (line) => {
    const text = line.trim();
    if (text === "") return { ok: false, reason: "empty", skip: true };
    const tokens = splitCsv(text, delimiter);
    if (headerLine !== null && tokens.length === columns.length && tokens.every((t, i) => t === columns[i])) return { ok: false, reason: "header", skip: true };
    if (tokens.length !== columns.length) return { ok: false, reason: `expected ${columns.length} value${columns.length === 1 ? "" : "s"}, got ${tokens.length}` };
    const values = new Array<number>(tokens.length);
    for (let i = 0; i < tokens.length; i++) {
      const value = parseNumber(tokens[i]);
      if (value === undefined) return { ok: false, reason: `"${tokens[i].slice(0, 24)}" is not a number` };
      values[i] = value;
    }
    return { ok: true, names: columns, values };
  };
}

export interface FormatGuess {
  spec: FormatSpec;
  /** The channel names the first lines show. */
  channels: string[];
  /** One sentence for the student: what was recognised. */
  summary: string;
}

const DELIMITERS: readonly string[] = [",", "\t", ";", " "];

function isHeader(tokens: string[]): boolean {
  return tokens.length > 0 && tokens.every((t) => t !== "" && parseNumber(t) === undefined);
}

/** Looks at the first lines a board printed and says which format they are in. Returns null, with the reason, when no numbers could be read. */
export function detectFormat(lines: readonly string[]): FormatGuess | { failure: string } {
  const sample = lines.map((l) => l.trim()).filter(Boolean).slice(0, 24);
  if (sample.length === 0) return { failure: "Nothing has arrived yet." };

  // JSON lines: most lines are objects with at least one number.
  const json = sample.filter((l) => parseJsonLine(l).ok);
  if (json.length >= Math.max(2, Math.ceil(sample.length * 0.6)) || (sample.length === 1 && json.length === 1)) {
    const first = parseJsonLine(json[0]);
    const names = first.ok ? [...first.names] : [];
    return { spec: { format: "jsonl" }, channels: names, summary: `JSON lines with ${names.length} number${names.length === 1 ? "" : "s"}: ${names.join(", ")}.` };
  }

  // Labelled values: temp:23.4,hum:51 (the Arduino Serial Plotter's format).
  const labelled = sample.filter((l) => {
    const r = parsePlotterLine(l);
    return r.ok && r.names.some((n) => !/^value\d+$/.test(n));
  });
  if (labelled.length >= Math.max(2, Math.ceil(sample.length * 0.6)) || (sample.length === 1 && labelled.length === 1)) {
    const first = parsePlotterLine(labelled[0]);
    const names = first.ok ? [...first.names] : [];
    return { spec: { format: "plotter" }, channels: names, summary: `Labelled values (the Arduino Serial Plotter format): ${names.join(", ")}.` };
  }

  // Delimited columns, with or without a header.
  for (const delimiter of DELIMITERS) {
    const rows = sample.map((l) => splitCsv(l, delimiter));
    const header = rows.length > 1 && isHeader(rows[0]) ? rows[0] : null;
    const body = header ? rows.slice(1) : rows;
    const width = body[0]?.length ?? 0;
    if (width === 0) continue;
    // Allow one stray line (the first may be cut off where the port opened).
    const numeric = body.filter((r) => r.length === width && r.every((t) => parseNumber(t) !== undefined));
    const enough = numeric.length >= Math.max(1, body.length - 1) && (body.length > 1 || sample.length === 1);
    if (!enough) continue;
    if (header && header.length !== width) continue;
    if (width === 1 && delimiter !== ",") continue;
    const columns = header ?? Array.from({ length: width }, (_, i) => `value${i + 1}`);
    const shownDelimiter = delimiter === "\t" ? "tabs" : delimiter === " " ? "spaces" : delimiter === ";" ? "semicolons" : "commas";
    return {
      spec: { format: "csv", delimiter, columns, hasHeader: !!header },
      channels: columns,
      summary: width === 1 ? "One number per line." : `${width} numbers per line, separated by ${shownDelimiter}${header ? ", with a header" : " (no header: named value1, value2…)"}.`,
    };
  }
  return { failure: "These lines don't look like numbers. Check the baud rate (Serial.begin in the sketch), or choose a format by hand." };
}

export function isFormatGuess(value: FormatGuess | { failure: string }): value is FormatGuess {
  return "spec" in value;
}
