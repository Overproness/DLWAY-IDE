// The everyday wrangling tools written as SQL, so a recipe that uses them still runs inside DuckDB on a table too big for the browser's memory:
// reverse rows, keep or remove rows by position, keep duplicates, count rows, index column, duplicate column, fill down / up, rank, running total and percent of total.
// Each gives the same table as the step in memory (lib/ml/preprocessing/transforms/wrangle/wrangleTools.ts and cleaning/fillForwardBackward.ts); live proof in
// __tests__/live/wrangleFold.live.test.ts.
//
// What they rely on, and what makes one refuse (the step then runs in memory, as with every folder):
//  - the rows' own order is a number taken once, `row_number() OVER ()`, before anything is reordered. That holds for a table read from a file by the single-threaded DuckDB
//    the app ships, the same assumption the folders for Remove duplicates and Edited cells make;
//  - a step that names a column the table does not have, or a column of a type the step reads differently in memory (a rank of text that looks like numbers), is refused;
//  - decimals that are NaN or infinite count as empty, as the formula engine reads them.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { columnFromDuckType, type SqlColumn } from "../../formula/sql";
import type { PipelineStep } from "../../ml/preprocessing/types";
import type { EngineHandle } from "../engine/types";
import type { FoldResult } from "./compileSql";

/** `given`: what the step has learned before (a fitted state): a folder of a step that learns then writes it into the SQL instead of learning again, and answers with the same state. */
export type Folder = (step: PipelineStep, fromSql: string, engine: EngineHandle, given?: Record<string, unknown>) => Promise<FoldResult | null>;
export type Params = Record<string, unknown>;

export interface Described {
  names: string[];
  kinds: Record<string, SqlColumn | null>;
  /** The DuckDB type of each column, upper case ("VARCHAR", "DECIMAL(18,3)"). */
  types: Record<string, string>;
}

export async function describe(engine: EngineHandle, sql: string): Promise<Described> {
  const result = await engine.query(`DESCRIBE ${sql}`);
  const names: string[] = [];
  const kinds: Record<string, SqlColumn | null> = {};
  const types: Record<string, string> = {};
  // A DESCRIBE is answered with column_name, column_type and more; an engine that answers anything else cannot say what the table holds, so no column is known and every folder refuses.
  if (result.columns[0]?.name !== "column_name") return { names, kinds, types };
  for (const row of result.rows) {
    names.push(String(row[0]));
    kinds[String(row[0])] = columnFromDuckType(String(row[1]));
    types[String(row[0])] = String(row[1]).trim().toUpperCase();
  }
  return { names, kinds, types };
}

// ---- the step's own readings of its parameters (the same as in wrangleTools.ts) ----------------------------------------------------------------

export const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : value === undefined || value === null ? fallback : String(value));
export const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : []);
export const numberOf = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
export const firstName = (value: unknown): string => (Array.isArray(value) ? text(value[0]) : text(value));
/** A whole number written into SQL: kept inside what a BIGINT and a JavaScript number both hold exactly. */
const whole = (n: number): number => Math.max(-9e15, Math.min(9e15, Math.trunc(n)));

/** A name no column of the table has: `base`, then `base 2`, `base 3` (as freeName in wrangleTools.ts). */
function freeName(used: readonly string[], base: string): string {
  const taken = new Set(used);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** The rows with their own order as a number, `_rn`, counted from 1. */
export const numbered = (fromSql: string): string => `SELECT *, row_number() OVER () AS _rn FROM (${fromSql})`;

/** A column as a number the way `toNumber` reads a decimal or whole-number column: an infinity or NaN is empty. Null for a column of another kind. */
export function numeric(column: string, kind: SqlColumn | null | undefined): string | null {
  if (!kind || (kind.kind !== "number" && kind.kind !== "integer")) return null;
  const ident = quoteIdent(column);
  return kind.floating ? `(CASE WHEN isfinite(${ident}) THEN ${ident} END)` : `CAST(${ident} AS DOUBLE)`;
}

/** The PARTITION BY of some group columns (none: the whole table). Null when one is not in the table or has a type a group key cannot be compared on the same way. */
function partitionOf(d: Described, columns: string[]): { clause: string } | null {
  if (columns.length === 0) return { clause: "" };
  const parts: string[] = [];
  for (const name of columns) {
    const kind = d.kinds[name];
    if (!d.names.includes(name) || !kind) return null;
    const ident = quoteIdent(name);
    // A decimal that is NaN or infinite is written "null" as a key in memory, so it falls in the group of the empty cells.
    parts.push(kind.floating ? `(CASE WHEN isfinite(${ident}) THEN ${ident} END)` : ident);
  }
  return { clause: `PARTITION BY ${parts.join(", ")}` };
}

// ---- rows --------------------------------------------------------------------------------------------------------------------------------

const foldReverseRows: Folder = async (_step, fromSql) => ({ sql: `SELECT * EXCLUDE (_rn) FROM (${numbered(fromSql)}) ORDER BY _rn DESC` });

const foldKeepRows: Folder = async (step, fromSql) => {
  const p = step.params as Params;
  const part = text(p.part, "top");
  const count = whole(Math.max(0, numberOf(p.count, 10)));
  const start = whole(Math.max(0, numberOf(p.start, 0)));
  const skip = whole(Math.max(0, numberOf(p.skip, 1)));
  const position = "(_rn - 1)";
  let mask: string;
  if (part === "top") mask = `${position} < ${count}`;
  else if (part === "bottom") mask = `${position} >= _total - ${count}`;
  else if (part === "range") mask = `(${position} >= ${start} AND ${position} < ${start + count})`;
  else {
    // Every other group: from the start row, `count` rows in, `skip` rows out, again and again.
    const period = count + skip;
    mask = count > 0 && period > 0 ? `(${position} >= ${start} AND (${position} - ${start}) % ${period} < ${count})` : "false";
  }
  const keep = text(p.action, "keep") === "keep";
  return { sql: `SELECT * EXCLUDE (_rn, _total) FROM (SELECT *, count(*) OVER () AS _total FROM (${numbered(fromSql)})) WHERE ${keep ? mask : `NOT (${mask})`} ORDER BY _rn` };
};

const foldCountRows: Folder = async (step, fromSql) => {
  const name = text((step.params as Params).outputName, "Rows") || "Rows";
  return { sql: `SELECT CAST(count(*) AS BIGINT) AS ${quoteIdent(name)} FROM (${fromSql})` };
};

const foldKeepDuplicates: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const chosen = names(p.columns);
  const partition = partitionOf(d, chosen.length > 0 ? chosen : d.names);
  if (!partition || partition.clause === "") return null;
  const extra = text(p.keep, "all") === "extra";
  const twin = `count(*) OVER (${partition.clause}) >= 2`;
  const later = `row_number() OVER (${partition.clause} ORDER BY _rn) > 1`;
  return { sql: `SELECT * EXCLUDE (_rn) FROM (${numbered(fromSql)}) QUALIFY ${extra ? `${twin} AND ${later}` : twin} ORDER BY _rn` };
};

// ---- new columns ------------------------------------------------------------------------------------------------------------------------

const foldIndexColumn: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const start = numberOf(p.start, 1);
  const stride = numberOf(p.step, 1);
  const name = text(p.outputName, "Index") || "Index";
  const integers = Number.isInteger(start) && Number.isInteger(stride) && Math.abs(start) < 1e12 && Math.abs(stride) < 1e6;
  const value = integers ? `(${start} + (_rn - 1) * ${stride})` : `(CAST(${start} AS DOUBLE) + CAST(_rn - 1 AS DOUBLE) * CAST(${stride} AS DOUBLE))`;
  const others = d.names.filter((n) => n !== name);
  const list = others.map(quoteIdent).join(", ");
  const index = `${value} AS ${quoteIdent(name)}`;
  const columns = text(p.position, "start") === "end" ? [list, index] : [index, list];
  return { sql: `SELECT ${columns.filter((c) => c !== "").join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn` };
};

/** Add the source file and line of each row (lib/ml/preprocessing/transforms/row/addRowOrigin.ts): a column of one text (empty text: empty cells), a column counting on from `firstLine`, put last; a column of either name that is there goes. */
const foldAddRowOrigin: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (d.names.length === 0 || d.names.includes("_rn")) return null;
  const fileName = text(p.fileColumn, "_source_file").trim();
  const lineName = text(p.lineColumn, "_source_line").trim();
  const source = text(p.source).trim();
  // the step reads "firstLine" only as a number, whatever else it is written as it takes 2
  const first = typeof p.firstLine === "number" ? p.firstLine : 2;
  if (fileName === "" && lineName === "") return null;
  if (fileName === lineName || !Number.isInteger(first) || Math.abs(first) > 1e12) return null;
  const kept = d.names.filter((n) => n !== fileName && n !== lineName).map(quoteIdent);
  const added = [
    ...(fileName ? [`${source === "" ? "CAST(NULL AS VARCHAR)" : quoteLiteral(source)} AS ${quoteIdent(fileName)}`] : []),
    ...(lineName ? [`CAST(${first} + _rn - 1 AS BIGINT) AS ${quoteIdent(lineName)}`] : []),
  ];
  return { sql: `SELECT ${[...kept, ...added].join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn`, notes: [`Added ${[fileName, lineName].filter((n) => n !== "").join(" and ")}`] };
};

const foldDuplicateColumn: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const source = firstName(p.column);
  if (!d.names.includes(source)) return null;
  const copy = freeName(d.names, text(p.outputName) || `${source} - Copy`);
  const select = d.names.flatMap((n) => (n === source ? [quoteIdent(n), `${quoteIdent(n)} AS ${quoteIdent(copy)}`] : [quoteIdent(n)]));
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

// ---- fill down and up --------------------------------------------------------------------------------------------------------------------

const foldFill: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  // Only the unlimited fill: "at most this many in a row" is a rule about runs that a window cannot say.
  if (numberOf(p.limit, 0) > 0) return null;
  const direction = text(p.direction, "forward");
  const d = await describe(engine, fromSql);
  const chosen = names(p.columns);
  const targets = new Set(chosen.length > 0 ? chosen : d.names);
  const down = (c: string) => `last_value(${c} IGNORE NULLS) OVER (ORDER BY _rn ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`;
  const up = (c: string) => `first_value(${c} IGNORE NULLS) OVER (ORDER BY _rn ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING)`;
  const select = d.names.map((n) => {
    const c = quoteIdent(n);
    if (!targets.has(n)) return c;
    // Both: down first, then up through what down left empty (the empty cells before the first value).
    const expr = direction === "backward" ? `COALESCE(${c}, ${up(c)})` : direction === "both" ? `COALESCE(${c}, ${down(c)}, ${up(c)})` : `COALESCE(${c}, ${down(c)})`;
    return `${expr} AS ${c}`;
  });
  return { sql: `SELECT ${select.join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn` };
};

// ---- rank, running total, percent of total ----------------------------------------------------------------------------------------------

/** What rank, running total and percent of total share: one numeric column, optional group columns, and a free name for the result. */
async function over(step: PipelineStep, fromSql: string, engine: EngineHandle, fallbackName: (column: string) => string) {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const column = firstName(p.column);
  if (!d.names.includes(column)) return null;
  const number = numeric(column, d.kinds[column]);
  if (number === null) return null;
  const partition = partitionOf(d, names(p.groupBy));
  if (!partition) return null;
  return { d, number, partition: partition.clause, name: freeName(d.names, text(p.outputName) || fallbackName(column)), params: p };
}

const foldRank: Folder = async (step, fromSql, engine) => {
  const o = await over(step, fromSql, engine, (c) => `${c} rank`);
  if (!o) return null;
  const desc = text(o.params.direction, "desc") === "desc";
  const ties = text(o.params.ties, "competition");
  const direction = desc ? "DESC" : "ASC";
  // The numbers are ranked among themselves: an empty cell sorts last and gets no rank. Equal numbers: the same rank (then a gap, or none), or table order.
  const window = ties === "sequence" ? `row_number() OVER (${o.partition} ORDER BY _n ${direction} NULLS LAST, _rn)` : `${ties === "dense" ? "dense_rank" : "rank"}() OVER (${o.partition} ORDER BY _n ${direction} NULLS LAST)`;
  const names = o.d.names.map(quoteIdent);
  const ranked = `SELECT ${names.join(", ")}, _rn, (CASE WHEN _n IS NULL THEN NULL ELSE ${window} END) AS ${quoteIdent(o.name)} FROM (SELECT *, ${o.number} AS _n FROM (${numbered(fromSql)}))`;
  return { sql: `SELECT * EXCLUDE (_rn) FROM (${ranked}) ORDER BY _rn` };
};

const foldRunningTotal: Folder = async (step, fromSql, engine) => {
  const o = await over(step, fromSql, engine, (c) => `${c} running total`);
  if (!o) return null;
  // Adds up in the rows' own order within the group; an empty cell stays empty and does not change the total.
  const sum = `sum(_n) OVER (${o.partition} ORDER BY _rn ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`;
  const names = o.d.names.map(quoteIdent);
  const total = `SELECT ${names.join(", ")}, _rn, (CASE WHEN _n IS NULL THEN NULL ELSE ${sum} END) AS ${quoteIdent(o.name)} FROM (SELECT *, ${o.number} AS _n FROM (${numbered(fromSql)}))`;
  return { sql: `SELECT * EXCLUDE (_rn) FROM (${total}) ORDER BY _rn` };
};

const foldPercentOfTotal: Folder = async (step, fromSql, engine) => {
  const o = await over(step, fromSql, engine, (c) => `${c} % of total`);
  if (!o) return null;
  const scale = o.params.asPercent === false ? 1 : 100;
  const names = o.d.names.map(quoteIdent);
  if (o.partition === "") {
    // The whole table's total is asked of the engine once and written in, and the shares are a plain projection, which keeps the rows' order. A window over
    // the whole table runs on one thread in DuckDB, and the steps under it with it: over a 9,000,000-row flow whose earlier step rounds, 25 s against 3.6 s.
    const total = Number((await engine.query(`SELECT sum(${o.number}) FROM (${fromSql})`)).rows[0]?.[0] ?? Number.NaN);
    const t = Number.isNaN(total) ? "CAST(NULL AS DOUBLE)" : `CAST(${quoteLiteral(String(total))} AS DOUBLE)`;
    const whole = `(CASE WHEN _n IS NULL OR ${t} = 0 THEN NULL ELSE (_n / ${t}) * ${scale} END)`;
    return { sql: `SELECT ${names.join(", ")}, ${whole} AS ${quoteIdent(o.name)} FROM (SELECT *, ${o.number} AS _n FROM (${fromSql}))` };
  }
  // Empty when the cell is empty or the group's total is 0; the total is of the numbers the group has.
  const share = `(CASE WHEN _n IS NULL OR sum(_n) OVER (${o.partition}) = 0 THEN NULL ELSE (_n / sum(_n) OVER (${o.partition})) * ${scale} END)`;
  const shares = `SELECT ${names.join(", ")}, _rn, ${share} AS ${quoteIdent(o.name)} FROM (SELECT *, ${o.number} AS _n FROM (${numbered(fromSql)}))`;
  return { sql: `SELECT * EXCLUDE (_rn) FROM (${shares}) ORDER BY _rn` };
};

// ---- values and text --------------------------------------------------------------------------------------------------------------------

/** Types whose text SQL writes the way JavaScript's String() does: words, true / false and whole numbers. A decimal is written differently (1.5 and 1.0, scientific notation). */
const SAME_TEXT = /^(VARCHAR|BOOLEAN|TINYINT|SMALLINT|INTEGER|BIGINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT)$/;

const foldMergeColumns: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const wanted = names(p.columns);
  const result = text(p.resultColumnName).trim();
  if (wanted.length < 2 || result === "" || wanted.some((n) => !d.names.includes(n) || !SAME_TEXT.test(d.types[n]))) return null;
  const separator = text(p.separator, " ");
  const parts = wanted.map((n) => `CAST(${quoteIdent(n)} AS VARCHAR)`);
  // Empty cells are left out (an empty text is empty too) or kept with their separator.
  const merged = p.skipEmpty ? `concat_ws(${quoteLiteral(separator)}, ${parts.map((c) => `NULLIF(${c}, '')`).join(", ")})` : `(${parts.map((c) => `COALESCE(${c}, '')`).join(` || ${quoteLiteral(separator)} || `)})`;
  const dropped = new Set(p.removeOriginal ? wanted : []);
  const kept = d.names.filter((n) => !dropped.has(n) || n === result);
  const made = `${merged} AS ${quoteIdent(result)}`;
  // A column already called that is replaced where it stands, not doubled.
  const select = d.names.includes(result) ? kept.map((n) => (n === result ? made : quoteIdent(n))) : [...kept.map(quoteIdent), made];
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

/** True when none of these text columns holds a character outside ASCII (case-insensitive matching differs from JavaScript's only beyond it). */
export async function onlyAscii(engine: EngineHandle, fromSql: string, columns: readonly string[]): Promise<boolean> {
  if (columns.length === 0) return true;
  const outside = quoteLiteral(String.raw`[^\x{0}-\x{7f}]`);
  const any = columns.map((c) => `regexp_matches(${quoteIdent(c)}, ${outside})`).join(" OR ");
  const found = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${any}`);
  return Number(found.rows[0]?.[0] ?? 0) === 0;
}

const foldFindReplace: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const find = text(p.find);
  if (find === "" || p.wildcards || p.everyColumn) return null; // wildcards and searching every column run in the app, not in the SQL
  const replacement = text(p.replaceWith);
  const matchCase = !!p.matchCase;
  const whole = !!p.wholeCell;
  const d = await describe(engine, fromSql);
  const chosen = names(p.columns);
  const targets = d.names.filter((n) => (chosen.length > 0 ? chosen.includes(n) : d.types[n] === "VARCHAR"));
  // Numbers searched as text give numbers or text again in memory, which a SQL column cannot do; only text columns fold.
  if (targets.some((n) => d.types[n] !== "VARCHAR")) return null;
  if (!matchCase) {
    // Capitals are matched the way ASCII has them: elsewhere the rules for which letters are capitals of each other differ between JavaScript and SQL.
    if (/[^\x00-\x7f]/.test(find) || !(await onlyAscii(engine, fromSql, targets))) return null;
  }
  const lit = quoteLiteral;
  const escaped = find.replace(/[^A-Za-z0-9]/g, (c) => "\\" + c);
  const rewrite = replacement.replace(/\\/g, "\\\\");
  const replaced = (column: string): string => {
    const c = quoteIdent(column);
    if (whole) return matchCase ? `(CASE WHEN ${c} = ${lit(find)} THEN ${lit(replacement)} ELSE ${c} END)` : `(CASE WHEN lower(${c}) = lower(${lit(find)}) THEN ${lit(replacement)} ELSE ${c} END)`;
    return matchCase ? `replace(${c}, ${lit(find)}, ${lit(replacement)})` : `regexp_replace(${c}, ${lit(`(?i)${escaped}`)}, ${lit(rewrite)}, 'g')`;
  };
  const select = d.names.map((n) => (targets.includes(n) ? `${replaced(n)} AS ${quoteIdent(n)}` : quoteIdent(n)));
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

// ---- numbers ----------------------------------------------------------------------------------------------------------------------------

/** The number columns a tool works on: the chosen ones, or every number column. Null when a chosen column is not a number column (text that reads as numbers is read differently in memory). */
export function numberTargets(d: Described, chosen: string[]): string[] | null {
  const present = chosen.filter((n) => d.names.includes(n));
  if (present.some((n) => numeric(n, d.kinds[n]) === null)) return null;
  return d.names.filter((n) => (chosen.length > 0 ? present.includes(n) : numeric(n, d.kinds[n]) !== null));
}

const foldRoundNumbers: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, names(p.columns));
  if (targets === null) return null;
  const digits = Math.max(0, Math.min(10, Math.trunc(numberOf(p.decimals, 0))));
  const mode = text(p.mode, "nearest");
  // Up and down are shown for whole numbers only, as in the formula translator: the other digits go through JavaScript's decimal-text trick.
  if ((mode === "up" || mode === "down") && digits !== 0) return null;
  if (mode !== "nearest" && mode !== "up" && mode !== "down") return null;
  const rounded = (column: string): string => {
    const x = numeric(column, d.kinds[column])!;
    if (digits === 0) return mode === "up" ? `ceil(${x})` : mode === "down" ? `floor(${x})` : `round(${x})`;
    // The digits of the number, rounded as a decimal (half away from zero) and turned back into a double: why 1.005 gives 1.01 in both. Beyond 1e15 there is nothing to round.
    const scaled = (scale: number) => `CAST(round(CAST(CAST(${x} AS VARCHAR) AS DECIMAL(38,${scale})), ${digits}) AS DOUBLE)`;
    return `(CASE WHEN ${x} IS NULL THEN CAST(NULL AS DOUBLE) WHEN abs(${x}) < 1e8 THEN ${scaled(30)} WHEN abs(${x}) < 1e15 THEN ${scaled(18)} ELSE ${x} END)`;
  };
  const select = d.names.map((n) => (targets.includes(n) ? `${rounded(n)} AS ${quoteIdent(n)}` : quoteIdent(n)));
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

const MATH_LABELS: Record<string, { label: string; needsValue: boolean }> = {
  add: { label: "+", needsValue: true },
  subtract: { label: "\u2212", needsValue: true },
  multiply: { label: "\u00d7", needsValue: true },
  divide: { label: "\u00f7", needsValue: true },
  power: { label: "^", needsValue: true },
  modulo: { label: "mod", needsValue: true },
  "percent-of": { label: "% of", needsValue: true },
  abs: { label: "absolute", needsValue: false },
  negate: { label: "negated", needsValue: false },
  sqrt: { label: "square root", needsValue: false },
};

const foldColumnMath: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const operation = MATH_LABELS[text(p.operation, "multiply")] ? text(p.operation, "multiply") : "multiply";
  const { label, needsValue } = MATH_LABELS[operation];
  const value = numberOf(p.value, 1);
  const v = `CAST(${quoteLiteral(String(value))} AS DOUBLE)`;
  const chosen = names(p.columns);
  if (chosen.length === 0) return null;
  const present = chosen.filter((n) => d.names.includes(n));
  if (present.some((n) => numeric(n, d.kinds[n]) === null)) return null;
  const makeNew = text(p.outputMode, "replace") === "new";
  const apply = (x: string): string => {
    switch (operation) {
      case "add":
        return `(${x} + ${v})`;
      case "subtract":
        return `(${x} - ${v})`;
      case "multiply":
        return `(${x} * ${v})`;
      case "divide":
        return value === 0 ? "CAST(NULL AS DOUBLE)" : `(${x} / ${v})`;
      case "power":
        return `(CASE WHEN isfinite(pow(${x}, ${v})) THEN pow(${x}, ${v}) END)`;
      case "modulo":
        // The % operator is C's exact remainder for decimals; the fmod() function is not (it gives 0 for 1e20 % 3).
        return value === 0 ? "CAST(NULL AS DOUBLE)" : `((((${x}) % ${v}) + ${v}) % ${v})`;
      case "percent-of":
        return value === 0 ? "CAST(NULL AS DOUBLE)" : `((${x} / ${v}) * 100)`;
      case "abs":
        return `abs(${x})`;
      case "negate":
        return `(-${x})`;
      default:
        return `(CASE WHEN ${x} < 0 THEN NULL ELSE sqrt(${x}) END)`;
    }
  };
  // Column by column, as in memory: a new column joins the table before the next one is named.
  const used = [...d.names];
  const replaced = new Map<string, string>();
  const added: string[] = [];
  for (const name of present) {
    const result = apply(numeric(name, d.kinds[name])!);
    if (makeNew) {
      const out = freeName(used, `${name} (${needsValue ? `${label} ${value}` : label})`);
      used.push(out);
      added.push(`${result} AS ${quoteIdent(out)}`);
    } else replaced.set(name, `${result} AS ${quoteIdent(name)}`);
  }
  const select = [...d.names.map((n) => replaced.get(n) ?? quoteIdent(n)), ...added];
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

// ---- split column ------------------------------------------------------------------------------------------------------------------------

/** True when the text can overlap itself ("aa", "aba"), so that cutting at its last occurrence differs from cutting at the end of a left-to-right split. */
const overlapsItself = (delimiter: string): boolean => Array.from({ length: delimiter.length - 1 }, (_, i) => i + 1).some((k) => delimiter.slice(0, k) === delimiter.slice(delimiter.length - k));

const foldSplitColumn: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const column = firstName(p.column);
  const resultNames = Array.isArray(p.resultColumnNames) ? p.resultColumnNames.filter((n): n is string => typeof n === "string") : [];
  if (!d.names.includes(column) || d.types[column] !== "VARCHAR" || resultNames.length === 0) return null;
  // New names that clash with a column, with each other or with nothing at all would give two columns of one name: those stay in memory.
  const rows = p.into === "rows";
  if (resultNames.some((n, i) => n === "" || resultNames.indexOf(n) !== i)) return null;
  if (!rows && resultNames.some((n) => d.names.includes(n))) return null;
  const mode = text(p.mode, "delimiter");
  const v = quoteIdent(column);
  let parts: string;
  let needsAscii = false;
  if (mode === "delimiter") {
    const delimiter = text(p.delimiter, ",");
    // An empty delimiter cuts into the characters, which JavaScript counts as UTF-16 units and SQL as characters.
    if (delimiter === "") return null;
    const occurrence = p.occurrence === "first" || p.occurrence === "last" ? p.occurrence : "each";
    if (occurrence === "last" && overlapsItself(delimiter)) return null;
    const all = `string_split(${v}, ${quoteLiteral(delimiter)})`;
    const joined = (slice: string) => `array_to_string(${slice}, ${quoteLiteral(delimiter)})`;
    if (occurrence === "each") parts = all;
    else if (occurrence === "first") parts = `(CASE WHEN ${v} IS NULL THEN NULL WHEN len(${all}) = 1 THEN [${v}] ELSE [(${all})[1], ${joined(`(${all})[2:]`)}] END)`;
    else parts = `(CASE WHEN ${v} IS NULL THEN NULL WHEN len(${all}) = 1 THEN [${v}] ELSE [${joined(`(${all})[1:len(${all}) - 1]`)}, (${all})[len(${all})]] END)`;
  } else if (mode === "everyN") {
    const size = Math.floor(Number(p.size));
    if (!(size >= 1) || size > 1e6) return null;
    needsAscii = true;
    parts = `(CASE WHEN ${v} IS NULL THEN NULL WHEN length(${v}) = 0 THEN [''] ELSE list_transform(range(0, CAST(ceil(length(${v}) / ${size}.0) AS BIGINT)), k -> substr(${v}, k * ${size} + 1, ${size})) END)`;
  } else if (mode === "fixedPositions") {
    const raw = Array.isArray(p.positions) ? p.positions : String(p.positions ?? "").split(/[\s,;]+/);
    const cuts = [...new Set(raw.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
    if (cuts.length === 0 || cuts[cuts.length - 1] > 1e6) return null;
    needsAscii = true;
    const bounds = [0, ...cuts];
    const pieces = bounds.map((b, i) => (i + 1 < bounds.length ? `substr(${v}, ${b + 1}, ${bounds[i + 1] - b})` : `substr(${v}, ${b + 1})`));
    parts = `(CASE WHEN ${v} IS NULL THEN NULL ELSE [${pieces.join(", ")}] END)`;
  } else return null;
  if (needsAscii && !(await onlyAscii(engine, fromSql, [column]))) return null;

  if (rows) {
    // Each piece is a row of its own, the other cells repeating; a cell with nothing to split is one row with an empty piece.
    const name = resultNames[0];
    const others = d.names.filter((n) => n !== name).map(quoteIdent).join(", ");
    return {
      sql: `SELECT ${others}, _parts[_i] AS ${quoteIdent(name)} FROM (SELECT *, unnest(generate_series(1, greatest(len(_parts), 1))) AS _i FROM (SELECT *, row_number() OVER () AS _rn, ${parts} AS _parts FROM (${fromSql}))) ORDER BY _rn, _i`,
    };
  }
  const made = resultNames.map((n, i) => `_parts[${i + 1}] AS ${quoteIdent(n)}`);
  return { sql: `SELECT ${[...d.names.map(quoteIdent), ...made].join(", ")} FROM (SELECT *, ${parts} AS _parts FROM (${fromSql}))` };
};

export const WRANGLE_FOLDERS: Record<string, Folder> = {
  "split-column": foldSplitColumn,
  "merge-columns": foldMergeColumns,
  "find-replace": foldFindReplace,
  "round-numbers": foldRoundNumbers,
  "column-math": foldColumnMath,
  "reverse-rows": foldReverseRows,
  "keep-rows": foldKeepRows,
  "count-rows": foldCountRows,
  "keep-duplicates": foldKeepDuplicates,
  "index-column": foldIndexColumn,
  "duplicate-column": foldDuplicateColumn,
  "add-row-origin": foldAddRowOrigin,
  "fill-forward-backward": foldFill,
  "rank-column": foldRank,
  "running-total": foldRunningTotal,
  "percent-of-total": foldPercentOfTotal,
};
