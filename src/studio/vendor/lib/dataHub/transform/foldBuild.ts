// Steps that make or reshape rows, written as SQL (plan 19 P step 4b): Generate Sequence, Blank Table, Expand Rows, Headers as first row, Sample rows and Date/Time Component Extraction.
// Each gives the same table as the step in memory (lib/ml/preprocessing/transforms/structural/generateRows.ts, wrangle/wrangleTools.ts, row/sampleRows.ts, datetime/extractDateParts.ts);
// live proof in __tests__/live/buildFold.live.test.ts.
//
// What makes one refuse (the step then runs in memory, as with every folder): a table with a column called like one the folders use (`_rn`, `_k`, `_f`, `_t`); a date written any way but
// yyyy-mm-dd; a column of a type the step reads differently in memory (the text of a decimal, a date held as text, a time zone); a result of a million rows or more (the step in memory stops
// there); a draw too large to write into the query (more than 100,000 rows).
//
// Three steps make their table from their settings alone (Generate Date Table, Random Data, Sample Size and Power): the table they make is the step's own, worked out by the step on an empty table and
// written into the query as values. Transpose turns a table of up to 200 rows around. Dataset Split (random and sequential) gives each row its place from a shuffle that depends only on the row
// count and the seed, so it is worked out here and the label of every row is written into the query as one string.
//
// Sample rows draws the same rows as the step: the seeded shuffle it uses depends only on the number of rows and the seed, so it is worked out here (the engine is asked only how many rows
// there are) and the rows are picked by their place. Stratified samples need the groups' rows and stay in memory.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { parseBlankSchema, BLANK_TABLE_EXAMPLE, MAX_GENERATED_ROWS } from "../generate/tableGenerator";
import { MONTHS, DAYS } from "../../formula/textDate";
import { seededRandom } from "../../ml/preprocessing/transforms/row/sampleRows";
import { makeLcg } from "../../ml/preprocessing/transforms/imbalance/smote";
import { getTransform } from "../../ml/preprocessing/registry";
import type { ColumnType, DataFrame } from "../../ml/preprocessing/types";
import { describe, numbered, numberOf, numeric, text, type Described, type Folder, type Params } from "./foldWrangle";
import type { EngineHandle } from "../engine/types";

const MAX_ROWS = 1_000_000;
const MAX_DRAW = 100_000;
const OWN_NAMES = new Set(["_rn", "_k", "_f", "_t"]);
const reserved = (d: Described): boolean => d.names.some((n) => OWN_NAMES.has(n));
const one = async (engine: EngineHandle, sql: string): Promise<unknown[]> => (await engine.query(sql)).rows[0] ?? [];
const list = (n: string[]): string => n.map(quoteIdent).join(", ");

// ---- Generate Sequence ----------------------------------------------------------------------------------------------------------------------

/** The moment `k` units after `start` (calendar months for month, quarter and year, so the 31st becomes the end of a short month), as the step counts it. */
function plus(start: number, k: number, unit: string): number {
  if (unit === "day") return start + k * 86_400_000;
  if (unit === "week") return start + k * 7 * 86_400_000;
  const d = new Date(start);
  const months = unit === "month" ? k : unit === "quarter" ? 3 * k : 12 * k;
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return first.getTime();
}

/** A date written exactly as yyyy-mm-dd (a real day of a year from 1000 to 9999): its milliseconds since 1970, else null. */
function plainDate(value: string): { ms: number; iso: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m || +m[1] < 1000) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const check = new Date(ms);
  return check.getUTCFullYear() === +m[1] && check.getUTCMonth() === +m[2] - 1 && check.getUTCDate() === +m[3] ? { ms, iso: `${m[1]}-${m[2]}-${m[3]}` } : null;
}

/** A number as the step reads a parameter (a number or text of one), else the fallback. */
const num = (v: unknown, fallback: number): number => numberOf(v, fallback);

const foldGenerateSequence: Folder = async (step) => {
  const p = step.params as Params;
  const name = text(p.columnName, "value") || "value";
  const kind = text(p.kind, "numbers");
  if (kind === "numbers") {
    const [start, stop, step_] = [num(p.start, 1), num(p.stop, 10), num(p.step, 1)];
    if (step_ === 0 || (stop - start) / step_ > MAX_ROWS - 1) return null;
    const within = (v: number): boolean => (step_ > 0 ? v <= stop + 1e-12 : v >= stop - 1e-12);
    let count = 0;
    let integers = true;
    for (let i = 0; within(start + i * step_); i++) {
      count++;
      if (integers && !Number.isInteger(Math.round((start + i * step_) * 1e12) / 1e12)) integers = false;
    }
    if (count >= MAX_ROWS) return null;
    // Math.round(x) is floor(x + 0.5); the multiplication and the sum are the same IEEE doubles here as in JavaScript.
    const value = `floor((CAST(${start} AS DOUBLE) + CAST(i AS DOUBLE) * CAST(${step_} AS DOUBLE)) * 1e12 + 0.5) / 1e12`;
    const shown = integers ? `CAST(${value} AS BIGINT)` : value;
    return { sql: `SELECT ${shown} AS ${quoteIdent(name)} FROM range(0, ${count}) AS t(i) ORDER BY i`, notes: [`${count} numbers`] };
  }
  if (kind !== "dates") return null;
  const from = plainDate(text(p.startDate));
  const to = plainDate(text(p.endDate));
  const unit = text(p.unit, "day");
  if (!from || !to || !["day", "week", "month", "quarter", "year"].includes(unit)) return null;
  let count = 0;
  while (plus(from.ms, count, unit) <= to.ms && count < MAX_ROWS) count++;
  if (count >= MAX_ROWS) return null;
  const months = unit === "month" ? "i" : unit === "quarter" ? "3 * i" : "12 * i";
  const moved = unit === "day" ? "i" : unit === "week" ? "7 * i" : null;
  const date = moved !== null ? `DATE '${from.iso}' + CAST(${moved} AS INTEGER)` : `CAST(DATE '${from.iso}' + to_months(CAST(${months} AS INTEGER)) AS DATE)`;
  return { sql: `SELECT CAST(${date} AS VARCHAR) AS ${quoteIdent(name)} FROM range(0, ${count}) AS t(i) ORDER BY i`, notes: [`${count} dates`] };
};

// ---- Blank Table ------------------------------------------------------------------------------------------------------------------------------

const BLANK_TYPES: Record<string, string> = { string: "VARCHAR", int64: "BIGINT", float64: "DOUBLE", boolean: "BOOLEAN", datetime: "DATE" };

const foldCreateTable: Folder = async (step) => {
  const p = step.params as Params;
  let columns;
  try {
    columns = parseBlankSchema(text(p.columns, BLANK_TABLE_EXAMPLE));
  } catch {
    return null;
  }
  const rows = Math.max(0, Math.min(MAX_GENERATED_ROWS, Math.trunc(num(p.rows, 0))));
  const select = columns.map((c) => `CAST(NULL AS ${BLANK_TYPES[c.type] ?? "VARCHAR"}) AS ${quoteIdent(c.name)}`);
  if (columns.some((c) => !BLANK_TYPES[c.type])) return null;
  return { sql: `SELECT ${select.join(", ")} FROM range(0, ${rows})`, notes: [`${columns.length} columns, ${rows} rows`] };
};

// ---- Expand Rows ------------------------------------------------------------------------------------------------------------------------------

/** The column an Expand Rows parameter names: a name, or a list of one (as the step reads it); null for a list of several. */
function onlyName(value: unknown): string | null {
  if (Array.isArray(value)) return value.length === 1 ? text(value[0]) : value.length === 0 ? "" : null;
  return text(value);
}

const foldExpandRows: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const mode = text(p.mode, "count");
  if (mode !== "count" && mode !== "dates") return null;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const added = text(p.newColumn) || (mode === "count" ? "copy" : "date");
  const kept = d.names.filter((n) => n !== added);
  if (mode === "count") {
    const column = onlyName(p.countColumn);
    if (!column || !d.names.includes(column)) return null;
    const x = numeric(column, d.kinds[column]);
    if (x === null) return null;
    const kind = d.kinds[column];
    if (kind?.floating && Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE NOT isfinite(${quoteIdent(column)})`))[0] ?? 0) > 0) return null;
    const total = Number((await one(engine, `SELECT coalesce(sum(greatest(trunc(CAST(${quoteIdent(column)} AS DOUBLE)), 0)), 0) FROM (${fromSql})`))[0] ?? 0);
    if (!(total <= MAX_ROWS)) return null;
    const copies = `greatest(CAST(trunc(CAST(${quoteIdent(column)} AS DOUBLE)) AS BIGINT), 0)`;
    const inner = `SELECT ${list(d.names)}, _rn, unnest(range(1, ${copies} + 1)) AS _k FROM (${numbered(fromSql)})`;
    return { sql: `SELECT ${[...kept.map(quoteIdent), `_k AS ${quoteIdent(added)}`].join(", ")} FROM (${inner}) ORDER BY _rn, _k`, notes: [`${await rowCount(engine, fromSql)} rows became ${total}`] };
  }
  const [startName, endName] = [onlyName(p.startColumn), onlyName(p.endColumn)];
  const unit = text(p.unit, "day");
  if (!startName || !endName || !d.names.includes(startName) || !d.names.includes(endName) || !["day", "week", "month"].includes(unit)) return null;
  // Only a column of dates (no time of day): a moment with a time is written with it by the step, a day without.
  if (d.types[startName] !== "DATE" || d.types[endName] !== "DATE") return null;
  const [f, t] = [quoteIdent(startName), quoteIdent(endName)];
  const span = unit === "month" ? `datediff('month', _f, _t) + 1` : unit === "week" ? `datediff('day', _f, _t) // 7 + 1` : `datediff('day', _f, _t) + 1`;
  const bound = `CASE WHEN _f IS NULL OR _t IS NULL OR _t < _f THEN 0 ELSE ${span} END`;
  const sums = await one(engine, `SELECT coalesce(sum(CASE WHEN ${f} IS NULL OR ${t} IS NULL OR ${t} < ${f} THEN 0 ELSE ${unit === "month" ? `datediff('month', ${f}, ${t}) + 1` : unit === "week" ? `datediff('day', ${f}, ${t}) // 7 + 1` : `datediff('day', ${f}, ${t}) + 1`} END), 0) FROM (${fromSql})`);
  if (!(Number(sums[0] ?? 0) <= MAX_ROWS)) return null;
  const moved = unit === "month" ? `to_months(CAST(_k AS INTEGER))` : `to_days(CAST(${unit === "week" ? "7 * _k" : "_k"} AS INTEGER))`;
  const inner = `SELECT ${list(d.names)}, _rn, _f, _t, unnest(range(0, ${bound})) AS _k FROM (SELECT *, ${f} AS _f, ${t} AS _t FROM (${numbered(fromSql)}))`;
  const stepped = `(_f + ${moved})`;
  const sql = `SELECT ${[...kept.map(quoteIdent), `CAST(CAST(${stepped} AS DATE) AS VARCHAR) AS ${quoteIdent(added)}`].join(", ")} FROM (${inner}) WHERE ${stepped} <= _t ORDER BY _rn, _k`;
  const made = Number((await one(engine, `SELECT count(*) FROM (${sql})`))[0] ?? 0);
  return { sql, notes: [`${await rowCount(engine, fromSql)} rows became ${made}`] };
};

async function rowCount(engine: EngineHandle, fromSql: string): Promise<number> {
  return Number((await one(engine, `SELECT count(*) FROM (${fromSql})`))[0] ?? 0);
}

// ---- Headers as first row ---------------------------------------------------------------------------------------------------------------------

const foldDemoteHeader: Folder = async (_step, fromSql, engine) => {
  const d = await describe(engine, fromSql);
  if (reserved(d) || d.names.length === 0) return null;
  // A cell is written as JavaScript's String(v): the same for text, true / false and small whole numbers; a decimal or a big number is not (1.0 is "1" there).
  if (d.names.some((n) => !["text", "boolean", "integer"].includes(d.kinds[n]?.kind ?? "") || d.kinds[n]?.floating)) return null;
  const header = d.names.map((n, i) => `CAST(${quoteLiteral(n)} AS VARCHAR) AS ${quoteIdent(`Column${i + 1}`)}`);
  const rows = d.names.map((n, i) => `CAST(${quoteIdent(n)} AS VARCHAR) AS ${quoteIdent(`Column${i + 1}`)}`);
  const sql = `SELECT ${d.names.map((_, i) => quoteIdent(`Column${i + 1}`)).join(", ")} FROM (SELECT 0 AS _o, ${header.join(", ")} UNION ALL SELECT _rn, ${rows.join(", ")} FROM (${numbered(fromSql)})) ORDER BY _o`;
  return { sql, notes: ["Moved the headers into the first row"] };
};

const quoteLiteralText = (value: string): string => `'${value.replace(/'/g, "''")}'`;

// ---- Sample rows ------------------------------------------------------------------------------------------------------------------------------

const foldSampleRows: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const method = typeof p.method === "string" ? p.method : "random";
  if (method !== "random" && method !== "systematic" && method !== "first") return null;
  const percent = p.sizeBy === "percent";
  if (percent ? !(num(p.percent, -1) >= 0 && num(p.percent, -1) <= 100) : !(num(p.count, -1) >= 0)) return null;
  const d = await describe(engine, fromSql);
  if (reserved(d) || d.names.length === 0) return null;
  const n = await rowCount(engine, fromSql);
  const wanted = percent ? Math.round((n * num(p.percent, 10)) / 100) : Math.floor(num(p.count, 100));
  const target = Math.min(n, Math.max(0, wanted));
  if (target > MAX_DRAW) return null;
  let chosen: number[];
  if (method === "first") chosen = Array.from({ length: target }, (_, i) => i);
  else if (method === "systematic") {
    chosen = target === 0 ? [] : Array.from({ length: target }, (_, i) => Math.min(n - 1, Math.floor(((i + 0.5) * n) / target)));
    chosen = [...new Set(chosen)];
  } else {
    // The partial Fisher-Yates shuffle of the step, over the places 0..n-1 without holding them all: only the places that were swapped are kept.
    const random = seededRandom(num(p.seed, 42));
    const moved = new Map<number, number>();
    const at = (i: number): number => moved.get(i) ?? i;
    for (let i = 0; i < target; i++) {
      const j = i + Math.floor(random() * (n - i));
      const [a, b] = [at(i), at(j)];
      moved.set(i, b);
      moved.set(j, a);
    }
    chosen = Array.from({ length: target }, (_, i) => at(i)).sort((a, b) => a - b);
  }
  const notes = [`Kept ${chosen.length} of ${n} rows`];
  if (chosen.length === 0) return { sql: `SELECT ${list(d.names)} FROM (${fromSql}) WHERE FALSE`, notes };
  const picked = method === "first" ? `_rn <= ${target}` : `_rn IN (SELECT unnest([${chosen.map((i) => i + 1).join(", ")}]))`;
  return { sql: `SELECT ${list(d.names)} FROM (${numbered(fromSql)}) WHERE ${picked} ORDER BY _rn`, notes };
};

// ---- Date/Time Component Extraction -----------------------------------------------------------------------------------------------------------

type Part = "year" | "month" | "day" | "hour" | "minute" | "second" | "weekday" | "quarter" | "unix_ms" | "is_weekend" | "month_name" | "week" | "weekday_name";
const PARTS = new Set<string>(["year", "month", "day", "hour", "minute", "second", "weekday", "quarter", "unix_ms", "is_weekend", "month_name", "week", "weekday_name"]);
/** The types of a date the engine hands over as milliseconds since 1970 (UTC): read as written, with no time zone. */
const DATE_TYPE = /^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS)$/;
/** Every type the page reads as a date: any of these that is not in DATE_TYPE keeps the step in memory. */
const ANY_DATE_TYPE = /^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_NS|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE)$/;

const stringList = (value: unknown): string[] | null => (value === undefined || value === null ? [] : Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null);

function partSql(ts: string, part: Part): string {
  const array = (values: string[]): string => `[${values.map(quoteLiteralText).join(", ")}]`;
  switch (part) {
    case "year": return `year(${ts})`;
    case "month": return `month(${ts})`;
    case "day": return `day(${ts})`;
    case "hour": return `hour(${ts})`;
    case "minute": return `minute(${ts})`;
    case "second": return `CAST(floor(date_part('second', ${ts})) AS BIGINT)`;
    case "weekday": return `dayofweek(${ts})`;
    case "quarter": return `quarter(${ts})`;
    case "unix_ms": return `epoch_ms(${ts})`;
    case "is_weekend": return `CAST(dayofweek(${ts}) IN (0, 6) AS INTEGER)`;
    case "month_name": return `(${array(MONTHS)})[month(${ts})]`;
    case "week": return `weekofyear(${ts})`;
    case "weekday_name": return `(${array(DAYS)})[dayofweek(${ts}) + 1]`;
  }
}

const foldExtractDateParts: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const listed = stringList(given !== undefined ? given.columns : p.columns);
  const components = given !== undefined ? given.components : (p.components ?? ["year", "month", "day"]);
  if (listed === null || !Array.isArray(components) || components.length === 0 || components.some((c) => typeof c !== "string" || !PARTS.has(c))) return null;
  const removeOriginal = given !== undefined ? given.removeOriginal : (p.removeOriginal ?? false);
  if (typeof removeOriginal !== "boolean") return null;
  // The columns the step reads: the ones named, or every column the page reads as a date.
  const targets = listed.length > 0 ? listed : d.names.filter((n) => ANY_DATE_TYPE.test(d.types[n] ?? ""));
  const state = { columns: targets, components, removeOriginal };
  const present = targets.filter((c) => d.names.includes(c));
  // A column that is not a date the engine hands over in milliseconds (a text column, a time zone, nanoseconds) is read by the step in memory.
  if (present.some((c) => !DATE_TYPE.test(d.types[c] ?? ""))) return null;
  // The page reads a moment as whole milliseconds: one with a part of a millisecond (a microsecond) is left to the step in memory, which rounds it its own way.
  for (const column of present.filter((c) => d.types[c] === "TIMESTAMP")) {
    const fine = await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE date_part('microsecond', ${quoteIdent(column)}) % 1000 <> 0`);
    if (Number(fine[0] ?? 0) > 0) return null;
  }
  if (targets.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state, notes: ["No date columns to read: none of the columns has the date type. Pick the columns that hold dates, or set their type to Date first."] };
  const notes: string[] = [];
  // The table's columns as they stand: a part's column replaces one of the same name, in its place, and a new one goes at the end.
  const output: { name: string; expr: string }[] = d.names.map((n) => ({ name: n, expr: quoteIdent(n) }));
  for (const column of targets) {
    if (!d.names.includes(column)) {
      notes.push(`Column "${column}" not found`);
      continue;
    }
    const ts = `CAST(${quoteIdent(column)} AS TIMESTAMP)`;
    for (const part of components as Part[]) {
      const made = { name: `${column}_${part}`, expr: partSql(ts, part) };
      const at = output.findIndex((o) => o.name === made.name);
      if (at >= 0) output[at] = made;
      else output.push(made);
    }
  }
  const dropped = new Set(removeOriginal ? targets : []);
  const kept = output.filter((o) => !dropped.has(o.name));
  notes.push(`Extracted ${(components as string[]).join(", ")} from ${targets.length} column(s)`);
  return { sql: `SELECT ${kept.map((o) => `${o.expr} AS ${quoteIdent(o.name)}`).join(", ")} FROM (${fromSql})`, state, notes };
};

// ---- Steps that make a table from their settings ----------------------------------------------------------------------------------------------

/** How many cells of values are written into a query (more stays in memory). */
const MAX_VALUE_CELLS = 200_000;
const VALUE_TYPES: Partial<Record<ColumnType, string>> = { string: "VARCHAR", int64: "BIGINT", float64: "DOUBLE", boolean: "BOOLEAN", datetime: "VARCHAR" };

/** One cell written as SQL, or undefined when it is not what its column's type holds (the table is then left to the step in memory). */
export function valueLiteral(value: unknown, type: ColumnType): string | undefined {
  if (value === null || value === undefined) return "NULL";
  if (type === "string" || type === "datetime" || type === "text" || type === "json") return typeof value === "string" ? quoteLiteral(value) : undefined;
  if (type === "boolean") return typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : undefined;
  if (typeof value !== "number") return undefined;
  if (type === "int64") return Number.isSafeInteger(value) && !Object.is(value, -0) ? String(value) : undefined;
  if (Number.isNaN(value)) return "CAST('nan' AS DOUBLE)";
  if (!Number.isFinite(value)) return value > 0 ? "CAST('inf' AS DOUBLE)" : "CAST('-inf' AS DOUBLE)";
  return `CAST(${quoteLiteral(Object.is(value, -0) ? "-0.0" : String(value))} AS DOUBLE)`;
}

const foldMadeFromParameters: Folder = async (step) => {
  const t = getTransform(step.transformId);
  if (!t || t.mainThreadOnly || t.validateParams?.(step.params as never)) return null;
  const empty: DataFrame = { columns: [], rowCount: 0 };
  let made;
  try {
    made = t.fitTransform(empty, step.params as never).result;
  } catch {
    return null;
  }
  const { columns, rowCount } = made.df;
  if (made.assertionPassed === false || columns.length === 0 || rowCount * columns.length > MAX_VALUE_CELLS || new Set(columns.map((c) => c.name)).size !== columns.length) return null;
  if (columns.some((c) => !VALUE_TYPES[c.type] || c.values.length !== rowCount)) return null;
  const cast = columns.map((c) => `CAST(c${columns.indexOf(c)} AS ${VALUE_TYPES[c.type]}) AS ${quoteIdent(c.name)}`);
  if (rowCount === 0) return { sql: `SELECT ${columns.map((c) => `CAST(NULL AS ${VALUE_TYPES[c.type]}) AS ${quoteIdent(c.name)}`).join(", ")} WHERE false`, notes: made.diagnostics };
  const rows: string[] = [];
  for (let r = 0; r < rowCount; r++) {
    const cells = columns.map((c) => valueLiteral(c.values[r], c.type));
    if (cells.some((c) => c === undefined)) return null;
    rows.push(`(${cells.join(", ")})`);
  }
  return { sql: `SELECT ${cast.join(", ")} FROM (VALUES ${rows.join(", ")}) AS t(${columns.map((_, i) => `c${i}`).join(", ")})`, notes: made.diagnostics };
};

// ---- Transpose -----------------------------------------------------------------------------------------------------------------------------

/** Columns that hold the same kind of cell, so that the cells of a column of the result can be one SQL type; null when the columns mix kinds or hold a type that is read another way in memory. */
function sameKind(d: Described, columns: string[]): "text" | "number" | "boolean" | null {
  const kind = (c: string): "text" | "number" | "boolean" | null => {
    const t = d.types[c] ?? "";
    if (t === "VARCHAR") return "text";
    if (t === "BOOLEAN") return "boolean";
    return /^(TINYINT|SMALLINT|INTEGER|INT|UTINYINT|USMALLINT|UINTEGER|FLOAT|REAL|DOUBLE)$/.test(t) ? "number" : null;
  };
  const first = columns.length > 0 ? kind(columns[0]) : null;
  return first !== null && columns.every((c) => kind(c) === first) ? first : null;
}

const MAX_TRANSPOSE_ROWS = 200;

const foldTranspose: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (d.names.length === 0 || d.names.some((n) => n === "_rn" || n.startsWith("__"))) return null;
  const asHeaders = !!p.firstColumnAsHeaders;
  const source = asHeaders ? d.names.slice(1) : d.names;
  const kind = sameKind(d, source);
  if (source.length === 0 || kind === null || (asHeaders && d.types[d.names[0]] !== "VARCHAR")) return null;
  const n = Number((await one(engine, `SELECT count(*) FROM (${fromSql})`))[0] ?? 0);
  if (n === 0 || n > MAX_TRANSPOSE_ROWS || n * source.length > 20_000) return null;
  const headers = asHeaders
    ? (await engine.query(`SELECT ${quoteIdent(d.names[0])} FROM (${numbered(fromSql)}) ORDER BY _rn`)).rows.map((r, i) => text(r[0], `Column${i + 1}`) || `Column${i + 1}`)
    : Array.from({ length: n }, (_, i) => `Column${i + 1}`);
  // Names that repeat are numbered, as the step does.
  const seen = new Map<string, number>();
  const unique = headers.map((h) => {
    const k = (seen.get(h) ?? 0) + 1;
    seen.set(h, k);
    return k === 1 ? h : `${h} ${k}`;
  });
  if (new Set([...unique, "Field"]).size !== unique.length + 1) return null;
  const read = (c: string): string => (kind === "number" ? `CAST(${quoteIdent(c)} AS DOUBLE)` : quoteIdent(c));
  const branches = source.map((c, o) => `SELECT ${[`${o} AS _o`, `${quoteLiteral(c)} AS "Field"`, ...unique.map((u, i) => `any_value(${read(c)}) FILTER (WHERE _rn = ${i + 1}) AS ${quoteIdent(u)}`)].join(", ")} FROM _t`);
  const sql = `WITH _t AS MATERIALIZED (${numbered(fromSql)}) SELECT ${["\"Field\"", ...unique.map(quoteIdent)].join(", ")} FROM (${branches.join(" UNION ALL ")}) ORDER BY _o`;
  return { sql, notes: [`Turned ${n} rows and ${d.names.length} columns around`] };
};

// ---- Dataset Split ---------------------------------------------------------------------------------------------------------------------------

const foldSplitDataset: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const [trainFraction, valFraction, mode, seed] = [p.trainFraction ?? 0.7, p.valFraction ?? 0.15, p.splitMode ?? "random", p.randomSeed ?? 42];
  if (typeof trainFraction !== "number" || typeof valFraction !== "number" || typeof seed !== "number" || !Number.isFinite(trainFraction) || !Number.isFinite(valFraction) || !Number.isFinite(seed)) return null;
  if (d.names.some((c) => c === "split" || c === "_rn")) return null;
  // A stratified split with a target column shuffles each class on its own: it stays in memory.
  const target = (p as Record<string, unknown>)._targetColumn;
  if (mode !== "random" && mode !== "sequential" && mode !== "stratified") return null;
  if (mode === "stratified" && typeof target === "string" && target !== "" && d.names.includes(target)) return null;
  const n = Number((await one(engine, `SELECT count(*) FROM (${fromSql})`))[0] ?? 0);
  if (n > MAX_ROWS) return null;
  const [t, v] = [Math.round(n * trainFraction), Math.round(n * valFraction)];
  let train: number[];
  let val: number[];
  let test: number[];
  if (mode === "sequential") {
    const all = Array.from({ length: n }, (_, i) => i);
    [train, val, test] = [all.slice(0, t), all.slice(t, t + v), all.slice(t + v)];
  } else {
    const rng = makeLcg(seed);
    const order = Array.from({ length: n }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    [train, val, test] = [order.slice(0, t), order.slice(t, t + v), order.slice(t + v)];
  }
  const state = { trainIndices: train, valIndices: val, testIndices: test };
  if (train.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state, notes: ["split-dataset: no-op at inference"] };
  const notes = [`Split: train=${train.length}, val=${val.length}, test=${test.length}`];
  const label = (): string => {
    // One letter for each row, in the table's own order: t(rain), v(al) or s(test).
    const letters = new Array<string>(n).fill("s");
    for (const i of train) letters[i] = "t";
    for (const i of val) letters[i] = "v";
    return letters.join("");
  };
  const part =
    mode === "sequential"
      ? `CASE WHEN _rn <= ${train.length} THEN 'train' WHEN _rn <= ${train.length + val.length} THEN 'val' ELSE 'test' END`
      : `CASE substr(${quoteLiteral(label())}, CAST(_rn AS BIGINT), 1) WHEN 't' THEN 'train' WHEN 'v' THEN 'val' ELSE 'test' END`;
  return { sql: `SELECT * EXCLUDE (_rn), ${part} AS "split" FROM (${numbered(fromSql)}) ORDER BY _rn`, state, notes };
};

export const BUILD_FOLDERS: Record<string, Folder> = {
  "generate-sequence": foldGenerateSequence,
  "create-table": foldCreateTable,
  "expand-rows": foldExpandRows,
  "demote-header": foldDemoteHeader,
  "sample-rows": foldSampleRows,
  "extract-date-parts": foldExtractDateParts,
  "generate-date-table": foldMadeFromParameters,
  "generate-random-data": foldMadeFromParameters,
  "sample-size-calculator": foldMadeFromParameters,
  transpose: foldTranspose,
  "split-dataset": foldSplitDataset,
};
