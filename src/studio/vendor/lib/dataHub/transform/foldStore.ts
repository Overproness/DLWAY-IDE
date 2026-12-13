// A result too big to be written into a query as values (foldReport.ts: more than MAX_REPORT_CELLS values or MAX_REPORT_CHARS characters, a wide embedding of a long table, a table of
// documents) is written into a table of the data engine, and the query reads that table. Every cell is what the step made, to the last digit: a number as the text that gives that very
// double (`0.1`), a NaN and the infinities as the engine's own spelling, a text as itself (an empty text and an empty cell stay apart).
//
// The values go in as CSV files, a few million characters each, that the engine reads with every column's type given (`read_csv`, nothing guessed): D-66. They used to be written as INSERTs
// of literals, which the engine parses one value at a time, and that cost 3 to 7 seconds for every million values (a result of 24,000,000 values took 171 s in DuckDB-WASM); the same
// values read as CSV take 0.14 s for every million (3.5 s), which is what lets a result of any size the page can hold be written. The file is registered under a name of its own, read once
// and dropped, so nothing stays of it.
//
// The table is named by what is in it (a hash of the columns, their types, every cell), so the same result is the same table: a flow run again with nothing changed writes nothing, and two steps
// that made the same table share it. It is written under another name and renamed when whole, so a run that stops half way (a cell that cannot be written, a statement the engine refuses, an
// engine that runs out of memory) leaves no half of a table under the name a later run would trust. The tables stay for the session of the engine, as the pictures and the files PrepFlow
// registers do, and are held to a budget of values per engine: past it the oldest are dropped, so a flow edited and run a hundred times does not fill the engine. (A result that is shown on the
// canvas from a table that was dropped is a query that no longer reads: running the flow writes it again.)
import type { CellValue, ColumnType } from "../../ml/preprocessing/types";
import { tableId } from "../../ml/preprocessing/heldRuns";
import { DAY_MS, momentOf } from "../../ml/preprocessing/transforms/datetime/moment";
import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";

export { momentOf };

/** What the engine holds each column type of a result as. A JSON or long text is text in the engine: it comes back as text, which is what the engine holds a column of either as. A column of dates is not here: what it is held as depends on its values (`reportType`). */
export const REPORT_TYPES: Partial<Record<ColumnType, string>> = { string: "VARCHAR", text: "VARCHAR", json: "VARCHAR", int64: "BIGINT", float64: "DOUBLE", boolean: "BOOLEAN" };

// ---- dates ---------------------------------------------------------------------------------------------------------------------------------------------------
// A column of dates (`datetime`) holds a count of milliseconds since 1970 where it came from the engine, and the text a step wrote ("2024-01-05", "2024-01-05 10:11:12") where a step made it; the steps
// read either as the same moment (`readDate`, the calendar clock with no time zone). A result with such a column is written as the moments: a DATE when every moment is a whole day, else a TIMESTAMP, which
// the engine reads back as a count of milliseconds, so the column is what the engine's own date column is. A cell that is no moment (text that is not a date, a number with a fraction, a year
// outside 1 to 9999, true) is not written, and the result stays with the step in memory.

/** What the engine holds a column of dates as: a DATE when no cell has a time of day, else a TIMESTAMP; undefined when a cell is not a moment. */
export function datetimeKind(values: readonly unknown[]): "DATE" | "TIMESTAMP" | undefined {
  let whole = true;
  let any = false;
  for (const v of values) {
    const ms = momentOf(v);
    if (ms === undefined) return undefined;
    if (ms === null) continue;
    any = true;
    if (ms % DAY_MS !== 0) whole = false;
  }
  return any && whole ? "DATE" : "TIMESTAMP";
}

/** A cell of a column of dates as the text the engine reads as a DATE or a TIMESTAMP (null for an empty cell); the cell must be one `datetimeKind` accepted. */
export function datetimeText(value: unknown, kind: "DATE" | "TIMESTAMP"): string | null {
  const ms = momentOf(value);
  if (ms === null || ms === undefined) return null;
  const iso = new Date(ms).toISOString();
  return kind === "DATE" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 23)}`;
}

/** The same as the text of a literal (NULL for an empty cell). */
export function datetimeLiteral(value: unknown, kind: "DATE" | "TIMESTAMP"): string {
  const text = datetimeText(value, kind);
  return text === null ? "NULL" : `'${text}'`;
}

/** What the engine holds this column of a result as: by its type, and for a column of dates by its values. Undefined when it cannot be written. */
export function reportType(column: { type: ColumnType; values: readonly unknown[] }): string | undefined {
  return column.type === "datetime" ? datetimeKind(column.values) : REPORT_TYPES[column.type];
}

/**
 * The most values a result written into a table may have. It is no longer the limit that matters (D-66): the engine's own memory is. Measured in DuckDB-WASM (Node, one column of decimals, the values
 * already in memory): 25,000,000 values in 19 s, 100,000,000 in 62 s, 300,000,000 in 186 s (0.6 s for every million), and 500,000,000 refused by the engine (it ran out of memory after 72 s; the engine
 * stayed up and answered the next query), which leaves the step in memory as every refusal does. This number only keeps a count that cannot be a count of values from being tried at all.
 */
export const MAX_TABLE_CELLS = 2_000_000_000;
/** The values the tables written for one engine may hold together before the oldest are dropped (the table just written is never). */
export const TABLE_BUDGET_CELLS = 60_000_000;
/** The characters of one CSV file handed to the engine. */
const CHUNK_CHARS = 8_000_000;
/** The engine's own default for the longest line of a CSV file it reads, in bytes. */
const MIN_LINE_BYTES = 2_097_152;

/** A column of what is to be written. */
export interface StoredColumn {
  /** The name the table's column has. */
  name: string;
  type: ColumnType;
  values: readonly CellValue[];
}

/** A column or text the engine could not be handed back as it was written. */
export const unsafeText = (value: string): boolean => /[\0\p{Surrogate}]/u.test(value);

/** One cell as the text of a CSV field the column's type reads, or undefined when it is not what that type holds (the result is then left to the step in memory). `empty` is how an empty cell is written. */
function cell(value: unknown, type: ColumnType, empty: string): string | undefined {
  if (value === null || value === undefined) return empty;
  // a text is always quoted, so an empty text (`""`) is not an empty cell, and a comma, a quote or a line break in it is the text's own
  if (type === "string" || type === "text" || type === "json") return typeof value === "string" && !unsafeText(value) ? `"${value.includes('"') ? value.replaceAll('"', '""') : value}"` : undefined;
  if (type === "boolean") return typeof value === "boolean" ? (value ? "true" : "false") : undefined;
  if (typeof value !== "number") return undefined;
  if (type === "int64") return Number.isSafeInteger(value) && !Object.is(value, -0) ? String(value) : undefined;
  // a text read as a DOUBLE is the number nearest to it, which is the number the step made
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  return Object.is(value, -0) ? "-0.0" : String(value);
}

/** What stands for an empty cell in the file: a text that no cell of the result is (a text of that name would be read as an empty cell). Undefined when the few candidates are all cells of the result. */
function emptyToken(columns: StoredColumn[]): string | undefined {
  const candidates = ["\\N", "\u0001NULL\u0001", "<<empty cell>>", "\u0001\u0001"];
  const taken = new Set<string>();
  for (const c of columns) {
    if (c.type !== "string" && c.type !== "text" && c.type !== "json") continue;
    for (const v of c.values) if (typeof v === "string" && candidates.includes(v)) taken.add(v);
  }
  return candidates.find((t) => !taken.has(t));
}

interface Written {
  name: string;
  cells: number;
}

const written = new WeakMap<EngineHandle, Written[]>();

async function exists(engine: EngineHandle, name: string): Promise<boolean> {
  try {
    await engine.query(`SELECT 1 FROM ${quoteIdent(name)} LIMIT 0`);
    return true;
  } catch {
    return false;
  }
}

async function dropQuietly(engine: EngineHandle, name: string): Promise<void> {
  try {
    await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(name)}`);
  } catch {
    // nothing to say: a table that cannot be dropped is one more in the engine
  }
}

/** The table of the engine that has these columns (with a column `_rn` of the rows' numbers, from 1, in front when `numbered`): written when it is not there, else the one that is. The name to read it by; null when a cell is not what its column's type holds, there are more values than MAX_TABLE_CELLS, or the engine could not write it (it ran out of memory, a text it cannot read back). */
export async function storeColumns(engine: EngineHandle, columns: StoredColumn[], rowCount: number, options: { numbered?: boolean; budget?: number; chunkChars?: number } = {}): Promise<string | null> {
  const numbered = options.numbered === true;
  const cells = rowCount * (columns.length + (numbered ? 1 : 0));
  if (columns.length === 0 || rowCount === 0 || cells > MAX_TABLE_CELLS) return null;
  const types = columns.map(reportType);
  if (types.some((t) => t === undefined) || columns.some((c) => c.values.length !== rowCount || unsafeText(c.name)) || new Set(columns.map((c) => c.name)).size !== columns.length) return null;
  const token = emptyToken(columns);
  if (token === undefined) return null;
  const id = tableId({ columns: columns.map((c) => ({ name: c.name, type: c.type, values: c.values as CellValue[] })), rowCount });
  const name = `fold_${numbered ? "n" : "p"}_${id}`;
  const list = written.get(engine) ?? [];
  written.set(engine, list);
  const known = list.findIndex((w) => w.name === name);
  if (known >= 0 && (await exists(engine, name))) {
    // the same result: it is the newest again
    list.push(...list.splice(known, 1));
    return name;
  }
  if (known >= 0) list.splice(known, 1);
  if (await exists(engine, name)) {
    list.push({ name, cells });
    return name;
  }

  const temporary = `${name}_${Math.random().toString(36).slice(2)}`;
  const file = `${temporary}.csv`;
  const chunkChars = options.chunkChars ?? CHUNK_CHARS;
  try {
    const defined = [...(numbered ? [{ name: "_rn", sql: "BIGINT" }] : []), ...columns.map((c, i) => ({ name: c.name, sql: types[i] as string }))];
    await engine.query(`CREATE TABLE ${quoteIdent(temporary)} (${defined.map((d) => `${quoteIdent(d.name)} ${d.sql}`).join(", ")})`);
    // every column's type is given, so nothing is guessed from the values; the names are positional (the table's own are the ones above). A line longer than the engine's `max_line_size` (2 MB) is refused, and a
    // result of long texts (a document of the whole table, waveforms as text) has lines of many MB: the limit is raised to what the longest line of the file needs (a character is up to 3 bytes).
    const readOf = (longestLine: number) => `read_csv(${quoteLiteral(file)}, header = false, auto_detect = false, delim = ',', quote = '"', escape = '"', nullstr = ${quoteLiteral(token)}, max_line_size = ${Math.max(MIN_LINE_BYTES, longestLine * 3 + 1024)}, columns = {${defined.map((d, i) => `'c${i}': '${d.sql}'`).join(", ")}})`;
    let lines: string[] = [];
    let size = 0;
    let longest = 0;
    const flush = async () => {
      if (lines.length === 0) return;
      const blob = new Blob([`${lines.join("\n")}\n`], { type: "text/csv" });
      const read = readOf(longest);
      lines = [];
      size = 0;
      longest = 0;
      await engine.registerFile(file, blob);
      try {
        await engine.query(`INSERT INTO ${quoteIdent(temporary)} SELECT * FROM ${read}`);
      } finally {
        await engine.dropFile(file).catch(() => undefined);
      }
    };
    for (let r = 0; r < rowCount; r++) {
      const parts: string[] = numbered ? [String(r + 1)] : [];
      for (const [i, c] of columns.entries()) {
        let text: string | undefined;
        if (c.type === "datetime") text = datetimeText(c.values[r], types[i] as "DATE" | "TIMESTAMP") ?? token;
        else text = cell(c.values[r], c.type, token);
        if (text === undefined) {
          await dropQuietly(engine, temporary);
          return null;
        }
        parts.push(text);
      }
      const line = parts.join(",");
      lines.push(line);
      size += line.length + 1;
      if (line.length > longest) longest = line.length;
      if (size >= chunkChars) await flush();
    }
    await flush();
    try {
      await engine.query(`ALTER TABLE ${quoteIdent(temporary)} RENAME TO ${quoteIdent(name)}`);
    } catch (error) {
      // another run wrote the same table in the meantime: that is the table
      await dropQuietly(engine, temporary);
      if (!(await exists(engine, name))) throw error;
    }
  } catch {
    await dropQuietly(engine, temporary);
    return null;
  }

  list.push({ name, cells });
  const budget = options.budget ?? TABLE_BUDGET_CELLS;
  let held = list.reduce((sum, w) => sum + w.cells, 0);
  while (held > budget && list.length > 1) {
    const oldest = list.shift()!;
    held -= oldest.cells;
    await dropQuietly(engine, oldest.name);
  }
  return name;
}

/** Drops the tables written for the engine (a test, or the end of a session's work). */
export async function dropStoredTables(engine: EngineHandle): Promise<void> {
  for (const w of written.get(engine) ?? []) await dropQuietly(engine, w.name);
  written.delete(engine);
}
