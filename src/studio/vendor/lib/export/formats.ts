// lib/export/formats.ts
// A table written in the format asked for: CSV (with its options), JSON, NDJSON, XML, HTML, Excel (.xlsx made here, and .xls, .xlsb, .xlsm and .ods through the spreadsheet library), Apache Arrow and
// Apache Avro. The table is a DataFrame; what each format keeps of its types is said in `notes` (a CSV has only text, a date is an Excel date in a workbook, a number stays a number in JSON).
import { csvWrite, isoOf, type CsvWriteOptions } from "./csv";
import { strToU8, unzipSync, zipSync } from "fflate";
import { writeXlsx, type XlsxProperties } from "./xlsx";
import { printTable, type PrintSetup } from "./printTable";
import type { CellValue, Column, ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

export type TableFormat = "csv" | "json" | "ndjson" | "xml" | "html" | "xlsx" | "xls" | "xlsb" | "xlsm" | "ods" | "arrow" | "avro" | "pdf";

export const TABLE_FORMATS: { id: TableFormat; label: string; extension: string; contentType: string }[] = [
  { id: "csv", label: "CSV", extension: ".csv", contentType: "text/csv" },
  { id: "json", label: "JSON", extension: ".json", contentType: "application/json" },
  { id: "ndjson", label: "JSON lines (NDJSON)", extension: ".ndjson", contentType: "application/x-ndjson" },
  { id: "xml", label: "XML", extension: ".xml", contentType: "application/xml" },
  { id: "html", label: "HTML table", extension: ".html", contentType: "text/html" },
  { id: "xlsx", label: "Excel workbook (.xlsx)", extension: ".xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  { id: "xlsm", label: "Excel macro-enabled workbook (.xlsm)", extension: ".xlsm", contentType: "application/vnd.ms-excel.sheet.macroEnabled.12" },
  { id: "xlsb", label: "Excel binary workbook (.xlsb)", extension: ".xlsb", contentType: "application/vnd.ms-excel.sheet.binary.macroEnabled.12" },
  { id: "xls", label: "Excel 97-2003 workbook (.xls)", extension: ".xls", contentType: "application/vnd.ms-excel" },
  { id: "ods", label: "OpenDocument spreadsheet (.ods)", extension: ".ods", contentType: "application/vnd.oasis.opendocument.spreadsheet" },
  { id: "pdf", label: "PDF (the table printed)", extension: ".pdf", contentType: "application/pdf" },
  { id: "arrow", label: "Apache Arrow (IPC file)", extension: ".arrow", contentType: "application/vnd.apache.arrow.file" },
  { id: "avro", label: "Apache Avro", extension: ".avro", contentType: "application/avro" },
];

export interface ExcelOptions {
  sheetName?: string;
  startCell?: string;
  freezeHeader?: boolean;
  autofilter?: boolean;
  autoSize?: boolean;
  title?: string;
  headerFill?: string;
}

export interface TableWriteOptions {
  csv?: CsvWriteOptions;
  excel?: ExcelOptions;
  /** JSON: indented. */
  pretty?: boolean;
  /** XML and HTML: the name of the table, shown as the title. */
  name?: string;
  properties?: XlsxProperties;
  /** PDF: how the table is printed. */
  print?: PrintSetup;
  /** A sensitivity label, put where the format has a place for it: the document properties of a workbook, the information of a PDF and its pages, the head of an HTML or XML file, the schema of Arrow and Avro; a CSV, JSON and JSON lines file have none, so a sidecar text is made for them. */
  label?: string;
}

export interface WrittenTable {
  bytes: Uint8Array;
  text?: string;
  extension: string;
  contentType: string;
  rows: number;
  /** What the format cannot keep of the table, in words. */
  notes: string[];
  /** For a format with no place for a label: the text of a file to keep beside it. */
  sidecar?: string;
}

/** The text of the file that carries a label for a format that has no place for one. */
export const labelSidecar = (label: string): string => `Sensitivity: ${label}\nThis label belongs to the file beside it. Anyone passing the data on is passing the label on.\n`;

const encoder = new TextEncoder();
const isNullish = (v: CellValue | undefined): v is null | undefined => v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));

function momentOf(value: CellValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : /(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(t) ? null : t;
}

/** A cell as JSON holds it: numbers and booleans as they are, a date as ISO text, a JSON-typed column as the value it holds, empty as null. */
function jsonValue(value: CellValue | undefined, type: ColumnType): unknown {
  if (isNullish(value)) return null;
  if (type === "datetime") {
    const ms = momentOf(value);
    return ms === null ? String(value) : isoOf(ms);
  }
  if (type === "json" && typeof value === "string") {
    try { return JSON.parse(value); } catch { return value; }
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}

export const rowsOf = (df: DataFrame): CellValue[][] => Array.from({ length: df.rowCount }, (_, r) => df.columns.map((c) => c.values[r] ?? null));

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cleanXml = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");

/** A column name as an XML element name: letters, digits, dots, hyphens and underscores, beginning with a letter or underscore. */
export function xmlName(name: string): string {
  let out = name.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!/^[A-Za-z_]/.test(out)) out = `_${out}`;
  return out;
}

function xmlText(df: DataFrame, name: string, label?: string): string {
  const names = df.columns.map((c) => xmlName(c.name));
  const lines = [`<?xml version="1.0" encoding="UTF-8"?>`, ...(label ? [`<!-- Sensitivity: ${esc(cleanXml(label)).replace(/--/g, "- -")} -->`] : []), `<table name="${esc(cleanXml(name))}"${label ? ` sensitivity="${esc(cleanXml(label))}"` : ""}>`];
  for (let r = 0; r < df.rowCount; r++) {
    const cells = df.columns.map((c, i) => {
      const v = jsonValue(c.values[r], c.type);
      if (v === null) return "";
      const text = typeof v === "object" ? JSON.stringify(v) : String(v);
      return `<${names[i]}${names[i] !== c.name ? ` column="${esc(cleanXml(c.name))}"` : ""}>${esc(cleanXml(text))}</${names[i]}>`;
    });
    lines.push(`  <row>${cells.join("")}</row>`);
  }
  lines.push("</table>", "");
  return lines.join("\n");
}

function htmlText(df: DataFrame, name: string, label?: string): string {
  const head = `<tr>${df.columns.map((c) => `<th>${esc(cleanXml(c.name))}</th>`).join("")}</tr>`;
  const body = rowsOf(df).map((row) => `<tr>${row.map((v, i) => {
    const j = jsonValue(v, df.columns[i].type);
    const text = j === null ? "" : typeof j === "object" ? JSON.stringify(j) : String(j);
    const numeric = typeof j === "number";
    return `<td${numeric ? ' style="text-align:right"' : ""}>${esc(cleanXml(text))}</td>`;
  }).join("")}</tr>`).join("\n");
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(name)}</title>\n${label ? `<meta name="classification" content="${esc(label)}">\n` : ""}<style>table{border-collapse:collapse;font-family:sans-serif;font-size:13px}th,td{border:1px solid #cbd5e1;padding:4px 8px}th{background:#e2e8f0;text-align:left}</style>\n</head>\n<body>\n${label ? `<p><strong>${esc(label)}</strong></p>\n` : ""}<table>\n<caption>${esc(name)}</caption>\n<thead>${head}</thead>\n<tbody>\n${body}\n</tbody>\n</table>\n</body>\n</html>\n`;
}

// ── Avro ──────────────────────────────────────────────────────────────────────

class Bytes {
  private parts: number[] = [];
  byte(b: number): void { this.parts.push(b & 0xff); }
  /** A long (zig-zag, 7 bits at a time, whole numbers up to 2^53). */
  long(n: number): void {
    let z = n >= 0 ? n * 2 : -n * 2 - 1;
    while (z >= 128) {
      this.parts.push((z % 128) | 0x80);
      z = Math.floor(z / 128);
    }
    this.parts.push(z);
  }
  double(n: number): void {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, n, true);
    for (let i = 0; i < 8; i++) this.parts.push(view.getUint8(i));
  }
  raw(bytes: ArrayLike<number>): void { for (let i = 0; i < bytes.length; i++) this.parts.push(bytes[i]); }
  string(s: string): void {
    const bytes = encoder.encode(s);
    this.long(bytes.length);
    this.raw(bytes);
  }
  get length(): number { return this.parts.length; }
  toUint8(): Uint8Array { return Uint8Array.from(this.parts); }
}

type AvroKind = "long" | "double" | "boolean" | "string" | "timestamp";

function avroKindOf(column: Column): AvroKind {
  if (column.type === "boolean") return "boolean";
  if (column.type === "datetime") return "timestamp";
  if (column.type === "float64" || column.type === "int64") {
    const numbers = column.values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return column.type === "int64" && numbers.every((v) => Number.isSafeInteger(v)) ? "long" : "double";
  }
  return "string";
}

const avroName = (name: string, used: Set<string>): string => {
  let out = name.replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z_]/.test(out)) out = `_${out}`;
  let n = 2;
  const base = out;
  while (used.has(out)) out = `${base}_${n++}`;
  used.add(out);
  return out;
};

/** An Avro object container file: the schema (a nullable field for every column), then the rows in blocks, no compression. */
export function avroBytes(df: DataFrame, recordName = "Table", label?: string): Uint8Array {
  const used = new Set<string>();
  const kinds = df.columns.map(avroKindOf);
  const fields = df.columns.map((c, i) => {
    const type = kinds[i] === "timestamp" ? { type: "long", logicalType: "timestamp-millis" } : kinds[i];
    return { name: avroName(c.name, used), type: ["null", type], default: null, ...(avroName(c.name, new Set()) !== c.name ? { doc: c.name } : {}) };
  });
  const schema = JSON.stringify({ type: "record", name: avroName(recordName, new Set()), fields });
  const out = new Bytes();
  out.raw([0x4f, 0x62, 0x6a, 0x01]);
  // the metadata map: the schema, "no compression", and the label when there is one
  out.long(label ? 3 : 2);
  out.string("avro.schema");
  out.long(encoder.encode(schema).length);
  out.raw(encoder.encode(schema));
  out.string("avro.codec");
  out.long(4);
  out.raw(encoder.encode("null"));
  if (label) {
    out.string("dlway.sensitivity");
    out.long(encoder.encode(label).length);
    out.raw(encoder.encode(label));
  }
  out.long(0);
  // the sync marker: 16 bytes that mark the end of a block, made from the schema so the same table gives the same file
  const sync: number[] = [];
  let h = 2166136261;
  for (let i = 0; i < 16; i++) {
    for (const ch of `${schema}:${i}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    sync.push(h & 0xff);
  }
  out.raw(sync);
  const BLOCK = 1000;
  for (let start = 0; start < df.rowCount; start += BLOCK) {
    const end = Math.min(df.rowCount, start + BLOCK);
    const block = new Bytes();
    for (let r = start; r < end; r++) {
      df.columns.forEach((c, i) => {
        const v = c.values[r];
        const kind = kinds[i];
        const numeric = kind === "long" || kind === "double";
        if (isNullish(v) || (numeric && !(typeof v === "number" && Number.isFinite(v))) || (kind === "boolean" && typeof v !== "boolean")) {
          block.long(0);
          return;
        }
        block.long(1);
        if (kind === "boolean") block.byte(v ? 1 : 0);
        else if (kind === "long") block.long(Math.trunc(Number(v)));
        else if (kind === "double") block.double(Number(v));
        else if (kind === "timestamp") {
          const ms = momentOf(v as CellValue);
          if (ms === null) { block.long(0); return; }
          block.long(Math.trunc(ms));
        } else block.string(typeof v === "string" ? v : String(v));
      });
    }
    out.long(end - start);
    out.long(block.length);
    out.raw(block.toUint8());
    out.raw(sync);
  }
  return out.toUint8();
}

// ── Arrow ─────────────────────────────────────────────────────────────────────

async function arrowBytes(df: DataFrame, label?: string): Promise<Uint8Array> {
  const arrow = await import("apache-arrow");
  const vectors: Record<string, import("apache-arrow").Vector> = {};
  const used = new Set<string>();
  for (const c of df.columns) {
    let name = c.name || "column";
    for (let n = 2; used.has(name); n++) name = `${c.name}_${n}`;
    used.add(name);
    if (c.type === "float64" || c.type === "int64") vectors[name] = arrow.vectorFromArray(c.values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)), new arrow.Float64());
    else if (c.type === "boolean") vectors[name] = arrow.vectorFromArray(c.values.map((v) => (typeof v === "boolean" ? v : null)), new arrow.Bool());
    else if (c.type === "datetime") vectors[name] = arrow.vectorFromArray(c.values.map((v) => (isNullish(v) ? null : momentOf(v))), new arrow.TimestampMillisecond());
    else vectors[name] = arrow.vectorFromArray(c.values.map((v) => (isNullish(v) ? null : String(v))), new arrow.Utf8());
  }
  const table = new arrow.Table(vectors);
  if (!label) return arrow.tableToIPC(table, "file");
  const labelled = new arrow.Table(new arrow.Schema(table.schema.fields, new Map([["sensitivity", label]])), table.batches);
  return arrow.tableToIPC(labelled, "file");
}

// ── the spreadsheet formats the library writes ─────────────────────────────────

async function sheetJsBytes(df: DataFrame, bookType: "xls" | "xlsb" | "xlsm" | "ods", options: TableWriteOptions): Promise<Uint8Array> {
  const XLSX = await import("xlsx");
  const header = df.columns.map((c) => c.name);
  const rows = rowsOf(df).map((row) => row.map((v, i) => (df.columns[i].type === "datetime" && !isNullish(v) && typeof v !== "boolean" ? (() => { const ms = momentOf(v); return ms === null ? v : new Date(ms); })() : isNullish(v) ? null : v)));
  const sheet = XLSX.utils.aoa_to_sheet([header, ...rows], { cellDates: true });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, (options.excel?.sheetName ?? "Sheet1").replace(/[:\\/?*[\]]/g, "_").slice(0, 31) || "Sheet1");
  if (options.properties) book.Props = { Title: options.properties.title, Subject: options.properties.subject, Author: options.properties.creator ?? "DLWAY", Keywords: options.properties.keywords, Comments: options.properties.description, Category: options.properties.category } as never;
  const array = XLSX.write(book, { type: "array", bookType, cellDates: true, compression: true }) as ArrayBuffer | number[];
  const bytes = new Uint8Array(array);
  if (bookType !== "ods" || !options.properties) return bytes;
  // the library leaves the document information of an OpenDocument file empty: it is written here
  const p = options.properties;
  const tag = (name: string, value: string | undefined) => (value ? `<${name}>${esc(cleanXml(value))}</${name}>` : "");
  const files = unzipSync(bytes);
  files["meta.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2"><office:meta>${tag("dc:title", p.title)}${tag("dc:subject", p.subject)}${tag("meta:initial-creator", p.creator ?? "DLWAY")}${tag("meta:keyword", p.keywords)}${tag("dc:description", p.description)}</office:meta></office:document-meta>`);
  // the mimetype entry comes first and is stored, not compressed, as the format asks
  const ordered: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  if (files.mimetype) ordered.mimetype = [files.mimetype, { level: 0 }];
  for (const [path, data] of Object.entries(files)) if (path !== "mimetype") ordered[path] = data;
  return zipSync(ordered as never);
}

export async function writeTable(df: DataFrame, format: TableFormat, options: TableWriteOptions = {}): Promise<WrittenTable> {
  const meta = TABLE_FORMATS.find((f) => f.id === format);
  if (!meta) throw new Error(`There is no writer for "${format}".`);
  const notes: string[] = [];
  const name = options.name ?? "table";
  const label = options.label;
  if (label) options = { ...options, properties: { ...options.properties, keywords: `Sensitivity: ${label}`, category: label, subject: `Sensitivity: ${label}` } };
  const noPlace = format === "csv" || format === "json" || format === "ndjson";
  const done = (data: string | Uint8Array): WrittenTable => ({ bytes: typeof data === "string" ? encoder.encode(data) : data, ...(typeof data === "string" ? { text: data } : {}), extension: meta.extension, contentType: meta.contentType, rows: df.rowCount, notes, ...(label && noPlace ? { sidecar: labelSidecar(label) } : {}) });
  switch (format) {
    case "csv": {
      const result = csvWrite(df.columns.map((c) => ({ name: c.name, type: c.type })), rowsOf(df), options.csv);
      if (result.forcedQuotes > 0) notes.push(`${result.forcedQuotes} field${result.forcedQuotes === 1 ? "" : "s"} held a separator, a quote or a line break and had to be quoted although quoting was switched off.`);
      notes.push("A CSV holds text only: types, formats and the difference between an empty cell and an empty text are not kept.");
      return done(result.text);
    }
    case "json": {
      const objects = Array.from({ length: df.rowCount }, (_, r) => Object.fromEntries(df.columns.map((c) => [c.name, jsonValue(c.values[r], c.type)])));
      return done(`${JSON.stringify(objects, null, options.pretty ? 2 : undefined)}\n`);
    }
    case "ndjson": {
      const lines = Array.from({ length: df.rowCount }, (_, r) => JSON.stringify(Object.fromEntries(df.columns.map((c) => [c.name, jsonValue(c.values[r], c.type)]))));
      return done(lines.length > 0 ? `${lines.join("\n")}\n` : "");
    }
    case "xml": return done(xmlText(df, name, label));
    case "html": return done(htmlText(df, name, label));
    case "xlsx": {
      const formats = (df.metadata?.columnFormats ?? {}) as Record<string, ColumnFormatSpec>;
      const bytes = writeXlsx([{ name: options.excel?.sheetName ?? "Sheet1", columns: df.columns.map((c) => ({ name: c.name, type: c.type, format: formats[c.name] })), rows: rowsOf(df), startCell: options.excel?.startCell, freezeHeader: options.excel?.freezeHeader, autofilter: options.excel?.autofilter, autoSize: options.excel?.autoSize, title: options.excel?.title, headerFill: options.excel?.headerFill }], options.properties);
      return done(bytes);
    }
    case "xls":
    case "xlsb":
    case "xlsm":
    case "ods": {
      notes.push(`${meta.label} is written without cell styles: no bold header, frozen row, filter or column widths (use .xlsx for those).`);
      if (format === "xlsm") notes.push("The workbook can hold macros but contains none.");
      if (format === "xls" && df.rowCount > 65535) notes.push("The old .xls format holds at most 65,536 rows; the rest are cut off.");
      return done(await sheetJsBytes(df, format, options));
    }
    case "pdf": {
      const formats = (df.metadata?.columnFormats ?? {}) as Record<string, ColumnFormatSpec>;
      const label = options.properties?.category;
      const printed = printTable(df.columns.map((c) => ({ name: c.name, type: c.type, format: formats[c.name] })), rowsOf(df), { title: name, label, info: { title: name, author: options.properties?.creator, subject: options.properties?.subject, keywords: options.properties?.keywords }, ...options.print });
      notes.push(...printed.notes, "The PDF has Latin script only: other characters are printed as ?.");
      return { ...done(printed.bytes), rows: df.rowCount };
    }
    case "arrow": {
      notes.push("Numbers are written as 64-bit floats, dates as millisecond timestamps, everything else as text.");
      return done(await arrowBytes(df, label));
    }
    case "avro": {
      notes.push("Every field can be empty (a union with null); whole-number columns are longs, other numbers doubles, dates millisecond timestamps.");
      return done(avroBytes(df, name, label));
    }
  }
}

// ── folders and files by value ────────────────────────────────────────────────

const DEFAULT_PARTITION = "__HIVE_DEFAULT_PARTITION__";

/** A value as a folder or file name: characters a file system or a URL would trip on are written as %XX, as Hive does. */
export function pathPiece(value: CellValue | undefined): string {
  if (isNullish(value) || value === "") return DEFAULT_PARTITION;
  return String(value).replace(/[\\/:*?"<>|%\u0000-\u001f=#]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`).replace(/^\.+$/, (dots) => dots.replace(/\./g, "%2E")).slice(0, 120);
}

export interface PartitionSpec {
  column: string;
  /** For a date column: the part of the date to partition by. */
  part?: "year" | "quarter" | "month" | "day";
}

/** Reads "order_date:year" or "region" as a partition. */
export function parsePartition(text: string): PartitionSpec {
  const [column, part] = text.split(":");
  if (part && !["year", "quarter", "month", "day"].includes(part)) throw new Error(`"${part}" is not a part of a date. Use year, quarter, month or day.`);
  return { column: column.trim(), ...(part ? { part: part as PartitionSpec["part"] } : {}) };
}

function datePart(value: CellValue | undefined, part: NonNullable<PartitionSpec["part"]>): string {
  const ms = isNullish(value) ? null : momentOf(value);
  if (ms === null) return DEFAULT_PARTITION;
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  if (part === "year") return String(d.getUTCFullYear());
  if (part === "quarter") return `Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
  if (part === "month") return two(d.getUTCMonth() + 1);
  return two(d.getUTCDate());
}

export interface PartitionedTable {
  /** Folders below the one chosen: ["year=2024", "month=01"]. */
  folders: string[];
  df: DataFrame;
}

/** The table split into Hive-style folders: one for each combination of the partition columns' values, in the order they first appear. The partition columns of the file are left out of it (the folder says them), the date parts are not columns. */
export function partitionTable(df: DataFrame, specs: readonly PartitionSpec[], keepColumns = false): PartitionedTable[] {
  const columns = specs.map((s) => {
    const col = df.columns.find((c) => c.name === s.column);
    if (!col) throw new Error(`There is no column "${s.column}" to split the files by.`);
    return col;
  });
  const groups = new Map<string, { folders: string[]; rows: number[] }>();
  for (let r = 0; r < df.rowCount; r++) {
    const folders = specs.map((s, i) => `${s.part ? s.part : s.column}=${s.part ? datePart(columns[i].values[r], s.part) : pathPiece(columns[i].values[r])}`);
    const key = folders.join("/");
    if (!groups.has(key)) groups.set(key, { folders, rows: [] });
    groups.get(key)!.rows.push(r);
  }
  const dropped = new Set(keepColumns ? [] : specs.filter((s) => !s.part).map((s) => s.column));
  return [...groups.values()].map(({ folders, rows }) => ({
    folders,
    df: { ...df, rowCount: rows.length, columns: df.columns.filter((c) => !dropped.has(c.name)).map((c) => ({ ...c, values: rows.map((r) => c.values[r]) })) },
  }));
}

/** One table for each value of a column, for a file named by it. */
export function splitByValue(df: DataFrame, column: string): { value: string; df: DataFrame }[] {
  const col = df.columns.find((c) => c.name === column);
  if (!col) throw new Error(`There is no column "${column}" to name the files by.`);
  const groups = new Map<string, number[]>();
  for (let r = 0; r < df.rowCount; r++) {
    const key = isNullish(col.values[r]) || col.values[r] === "" ? "" : String(col.values[r]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups.entries()].map(([value, rows]) => ({ value, df: { ...df, rowCount: rows.length, columns: df.columns.map((c) => ({ ...c, values: rows.map((r) => c.values[r]) })) } }));
}
