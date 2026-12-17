// Writes a DataFrame the engine can keep: a Parquet file whose columns have the types the DataFrame says
// they have. This replaces the CSV round trip the JavaScript path used to end in (dataFrameToCsv.ts), which
// threw the types away — the file was re-read by guessing, so text like "00123" came back as the number 123
// and a column the person had changed to Text could turn back into numbers.
//
// How: the rows go into DuckDB as a CSV read entirely as text (under made-up column names, so a name with a
// quote, a comma or nothing at all can't confuse the reader, and a repeated name can't be renamed behind our
// back), and the COPY casts each column to its DataFrame type with TRY_CAST. A value that doesn't fit its
// type becomes NULL rather than failing the whole write. Heavy-import-free like convert.ts: it takes an
// engine that is already running.

import type { ColumnType, DataFrame } from "../../ml/preprocessing/types";
import { quoteIdent, quoteLiteral } from "./sql";
import type { EngineHandle } from "./types";

/** The DuckDB type each DataFrame column type is stored as. null means keep the text as it is. */
function storageType(type: ColumnType, values: readonly unknown[]): string | null {
  switch (type) {
    case "float64":
      return "DOUBLE";
    case "int64":
      // A column declared integer that holds a fraction (an inference slip upstream) must not lose it.
      return values.some((v) => typeof v === "number" && Number.isFinite(v) && !Number.isInteger(v)) ? "DOUBLE" : "BIGINT";
    case "boolean":
      return "BOOLEAN";
    case "datetime":
      return "TIMESTAMP";
    default:
      return null;
  }
}

function csvCell(value: unknown, type: ColumnType): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "number") {
    // NaN and the infinities have no spelling every reader agrees on: they are "no value".
    if (!Number.isFinite(value)) return "";
    // A date-time is held as milliseconds; the engine reads it back as the date it is, not as a number it cannot cast.
    const day = type === "datetime" ? new Date(value) : null;
    text = day && !Number.isNaN(day.getTime()) ? day.toISOString().replace("T", " ").replace("Z", "") : String(value);
  } else if (typeof value === "boolean") {
    text = value ? "true" : "false";
  } else {
    text = String(value);
  }
  if ((type === "float64" || type === "int64") && typeof value !== "number") text = text.trim();
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One row of the CSV, without its line break. A finite number or a true/false never needs quoting, so those skip the check. */
function csvRow(columns: DataFrame["columns"], r: number): string {
  let line = "";
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    const value = column.values[r];
    let cell: string;
    if (typeof value === "number" && column.type !== "datetime") cell = Number.isFinite(value) ? String(value) : "";
    else if (typeof value === "boolean") cell = value ? "true" : "false";
    else cell = csvCell(value, column.type);
    line = c === 0 ? cell : line + "," + cell;
  }
  return line;
}

export function dataFrameCsvForParquet(df: DataFrame): string {
  const header = df.columns.map((_, i) => `c${i}`).join(",");
  const lines = [header];
  for (let r = 0; r < df.rowCount; r++) lines.push(csvRow(df.columns, r));
  return lines.join("\n") + "\n";
}

/** How many cells are written between pauses: about a few tens of milliseconds of work, so the page stays responsive. */
const CELLS_PER_SLICE = 200_000;

/** The same CSV as `dataFrameCsvForParquet`, as parts for a File, made in slices with a pause between them so a large table does
 *  not freeze the page while it is written. */
export async function dataFrameCsvPartsForParquet(df: DataFrame): Promise<string[]>;
export async function dataFrameCsvPartsForParquet(df: DataFrame, options: { encode: true }): Promise<Uint8Array[]>;
export async function dataFrameCsvPartsForParquet(df: DataFrame, options?: { encode: true }): Promise<(string | Uint8Array)[]> {
  // Encoded slice by slice when asked: making a File from one large string encodes it all at once, which blocks the page.
  const encoder = options?.encode ? new TextEncoder() : null;
  const out = (text: string) => (encoder ? encoder.encode(text) : text);
  const parts: (string | Uint8Array)[] = [out(df.columns.map((_, i) => `c${i}`).join(",") + "\n")];
  const rowsPerSlice = Math.max(1, Math.floor(CELLS_PER_SLICE / Math.max(1, df.columns.length)));
  for (let start = 0; start < df.rowCount; start += rowsPerSlice) {
    const end = Math.min(df.rowCount, start + rowsPerSlice);
    const lines: string[] = [];
    for (let r = start; r < end; r++) lines.push(csvRow(df.columns, r));
    parts.push(out(lines.join("\n") + "\n"));
    if (end < df.rowCount) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return parts;
}

const MAGIC = [0x50, 0x41, 0x52, 0x31];

export function hasParquetMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  return MAGIC.every((b, i) => bytes[i] === b && bytes[bytes.length - 4 + i] === b);
}

export interface DataFrameParquet {
  bytes: Uint8Array;
  rowCount: number;
  /** The names the Parquet file's columns have — the DataFrame's, with a repeated name numbered. */
  columns: string[];
}

export async function dataFrameToParquet(engine: EngineHandle, df: DataFrame): Promise<DataFrameParquet> {
  if (df.columns.length === 0) throw new Error("A table with no columns can't be written.");

  const used = new Set<string>();
  const outputNames = df.columns.map((c) => {
    let name = c.name === "" ? "column" : c.name;
    for (let n = 2; used.has(name); n++) name = `${c.name === "" ? "column" : c.name}_${n}`;
    used.add(name);
    return name;
  });

  const source = `df2pq-${crypto.randomUUID()}.csv`;
  const target = `df2pq-${crypto.randomUUID()}.parquet`;
  const csv = await dataFrameCsvPartsForParquet(df, { encode: true });
  await engine.registerFile(source, new File(csv as BlobPart[], source, { type: "text/csv" }));
  try {
    const names = df.columns.map((_, i) => quoteLiteral(`c${i}`)).join(", ");
    const formats = (df.metadata?.columnFormats ?? {}) as Record<string, { kind?: string }>;
    const select = df.columns
      .map((c, i) => {
        const cast = storageType(c.type, c.values);
        const ident = quoteIdent(`c${i}`);
        // bytes are held as hex text and written as bytes (a BLOB column); text that is not hex becomes empty
        if (formats[c.name]?.kind === "binary") return `CASE WHEN regexp_matches(${ident}, '^([0-9a-fA-F]{2})+$') THEN unhex(${ident}) ELSE NULL END AS ${quoteIdent(outputNames[i])}`;
        return `${cast ? `TRY_CAST(${ident} AS ${cast})` : ident} AS ${quoteIdent(outputNames[i])}`;
      })
      .join(", ");
    const reader = `read_csv(${quoteLiteral(source)}, header=true, names=[${names}], all_varchar=true, quote='"', escape='"')`;
    await engine.query(`COPY (SELECT ${select} FROM ${reader}) TO ${quoteLiteral(target)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await engine.readFile(target);
    // A Parquet file starts and ends with "PAR1". Anything else means the engine didn't write what it was asked to, and
    // saving it would store a file nothing can read.
    if (!hasParquetMagic(bytes)) throw new Error("the engine didn't produce a Parquet file");
    return { bytes, rowCount: df.rowCount, columns: outputNames };
  } finally {
    await engine.dropFile(source).catch(() => {});
    await engine.dropFile(target).catch(() => {});
  }
}
