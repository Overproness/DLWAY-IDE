// Advanced filter written as SQL (lib/ml/preprocessing/transforms/row/advancedFilter.ts), so a table of criteria runs inside DuckDB on a table too big for the browser's memory.
// It gives the same rows, in the same order, as the step in memory; live proof in __tests__/live/advancedFilterFold.live.test.ts.
//
// The criteria are read by the step's own parser (lib/dataHub/series/criteria.ts: `parseCriteria`, `parseCriterion`), so the lines, the groups, the column names (capitals do not
// matter) and the operators are not re-implemented. What SQL can say with the same meaning, and the rest stays in memory (the folder refuses):
//  - a condition on a number column with a number to compare with: =, <>, >, >=, <, <= (an empty cell meets only <>, as in memory); a column holding NaN stays in memory;
//  - a condition on a text column with a word or a pattern (* and ?): = and <>, capitals ignored, an empty cell meets <> and a pattern that matches nothing. The cells and the pattern must be
//    plain ASCII (JavaScript trims, lower-cases and matches more kinds of character than SQL), and a word that reads as a number (so that the cell "12.0" would equal it) stays in memory;
//  - "=" alone (the cell is empty) and "<>" alone (it is not) on a column of any type;
//  - a comparison of a text column with <, <=, > or >=, of a number column with a word, of a yes/no or a date column with anything but "=" alone, stay in memory;
//  - "Unique records only" keeps the first of each set of rows that are the same in every column, as the step does by writing each row as JSON: it folds when every column is text, a number or
//    yes/no, no decimal holds NaN or an infinity (JSON writes them all as null), no whole number is beyond what JavaScript holds exactly and no fixed-point column has more than 15 digits.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { parseCriteria, parseCriterion } from "../series/criteria";
import { hasWildcard } from "../../ml/preprocessing/wildcard";
import type { EngineHandle } from "../engine/types";
import { describe, names, numbered, text, type Described, type Folder, type Params } from "./foldWrangle";

const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;
const count = async (engine: EngineHandle, sql: string): Promise<number> => Number((await engine.query(sql)).rows[0]?.[0] ?? 0);
/** A column whose cells are all printable ASCII (space to tilde): where trimming and lower-casing in SQL are JavaScript's. */
const PLAIN = "^[ -~]*$";

/** A wildcard pattern (* any run, ? any one character, ~ takes the next character as it is) as an RE2 pattern; null when it holds anything but printable ASCII. */
function patternOf(pattern: string): string | null {
  if (!/^[ -~]*$/.test(pattern)) return null;
  const literal = (c: string): string => (/[A-Za-z0-9 ]/.test(c) ? c : `\\${c}`);
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "~" && i + 1 < pattern.length) out += literal(pattern[++i]);
    else if (c === "*") out += ".*";
    else if (c === "?") out += ".";
    else out += literal(c);
  }
  return `(?is)${out}`;
}

type Plan = { sql: string } | { refuse: true };
const REFUSE: Plan = { refuse: true };

interface Used {
  /** Number columns a comparison reads (checked for NaN) and text columns a comparison reads (checked for plain ASCII). */
  numbers: Set<string>;
  texts: Set<string>;
}

function conditionSql(column: string, criterion: string, d: Described, used: Used): Plan {
  const c = parseCriterion(criterion);
  const ident = quoteIdent(column);
  const kind = d.kinds[column];
  if (c.kind === "empty" || c.kind === "not-empty") {
    // an empty cell is a missing one, and for text also an empty text
    const empty = kind?.kind === "text" ? `(${ident} IS NULL OR ${ident} = '')` : `(${ident} IS NULL)`;
    return { sql: c.kind === "empty" ? empty : `(NOT ${empty})` };
  }
  if (!kind) return REFUSE;
  if (kind.kind === "number" || kind.kind === "integer") {
    // a number to compare with, as the step reads it (Number() of the text), and a column read as numbers
    if (typeof c.want !== "number") return REFUSE;
    used.numbers.add(column);
    const x = `CAST(${ident} AS DOUBLE)`;
    const w = dbl(c.want);
    const test = `${x} ${c.op === "<>" ? "=" : c.op} ${w}`;
    // an empty cell is never equal and never in order, so it meets "<>" and nothing else
    return { sql: c.op === "<>" ? `(NOT COALESCE(${test}, FALSE))` : `COALESCE(${test}, FALSE)` };
  }
  if (kind.kind === "text") {
    if (c.op !== "=" && c.op !== "<>") return REFUSE;
    if (typeof c.want !== "string") return REFUSE;
    used.texts.add(column);
    let equal: string;
    if (c.wildcard) {
      const pattern = patternOf(c.rest);
      if (pattern === null) return REFUSE;
      equal = `regexp_full_match(COALESCE(${ident}, ''), ${quoteLiteral(pattern)})`;
    } else {
      if (!new RegExp(PLAIN).test(c.want) || hasWildcard(c.rest)) return REFUSE;
      equal = `COALESCE(lower(trim(${ident})) = ${quoteLiteral(c.want)} AND ${ident} <> '', FALSE)`;
    }
    return { sql: c.op === "=" ? `(${equal})` : `(NOT ${equal})` };
  }
  return REFUSE;
}

/** The kinds of column whose rows the step tells apart by writing them as JSON, in a way SQL tells apart the same. */
async function uniqueSafe(d: Described, fromSql: string, engine: EngineHandle): Promise<boolean> {
  for (const name of d.names) {
    const kind = d.kinds[name];
    if (!kind) return false;
    const ident = quoteIdent(name);
    const type = d.types[name] ?? "";
    if (kind.floating) {
      if ((await count(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${ident} IS NOT NULL AND NOT isfinite(${ident})`)) > 0) return false;
    } else if (/^(BIGINT|HUGEINT|UBIGINT|UHUGEINT)$/.test(type)) {
      if ((await count(engine, `SELECT count(*) FROM (${fromSql}) WHERE abs(CAST(${ident} AS HUGEINT)) > 9007199254740991`)) > 0) return false;
    } else if (/^DECIMAL\(/.test(type)) {
      const digits = Number(/^DECIMAL\((\d+)/.exec(type)?.[1] ?? 99);
      if (digits > 15) return false;
    }
  }
  return true;
}

const foldAdvancedFilter: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const criteria = text(p.criteria);
  if (criteria.trim() === "") return null;
  const d = await describe(engine, fromSql);
  if (d.names.length === 0 || d.names.some((n) => n === "_rn" || n === "_first")) return null;
  const { groups, errors } = parseCriteria(criteria, d.names);
  if (errors.length > 0) return null;
  const used: Used = { numbers: new Set(), texts: new Set() };
  const alternatives: string[] = [];
  for (const group of groups) {
    const parts: string[] = [];
    for (const condition of group.conditions) {
      const plan = conditionSql(condition.column, condition.criterion, d, used);
      if ("refuse" in plan) return null;
      parts.push(plan.sql);
    }
    alternatives.push(`(${parts.join(" AND ")})`);
  }
  for (const name of used.numbers) {
    if (d.kinds[name]?.floating && (await count(engine, `SELECT count(*) FROM (${fromSql}) WHERE isnan(${quoteIdent(name)})`)) > 0) return null;
  }
  for (const name of used.texts) {
    if ((await count(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${quoteIdent(name)} IS NOT NULL AND NOT regexp_matches(${quoteIdent(name)}, ${quoteLiteral(PLAIN)})`)) > 0) return null;
  }
  const unique = !!p.uniqueOnly;
  if (unique && !(await uniqueSafe(d, fromSql, engine))) return null;
  const wanted = names(p.keepColumns);
  const kept = d.names.filter((n) => wanted.length === 0 || wanted.includes(n));
  if (kept.length === 0) return null;
  const where = alternatives.length > 0 ? alternatives.join(" OR ") : "FALSE";
  const rows = `SELECT * FROM (${numbered(fromSql)}) WHERE ${where}`;
  const everyColumn = d.names.map(quoteIdent).join(", ");
  const chosen = unique ? `SELECT * EXCLUDE (_first) FROM (SELECT *, row_number() OVER (PARTITION BY ${everyColumn} ORDER BY _rn) AS _first FROM (${rows})) WHERE _first = 1` : rows;
  const total = await count(engine, `SELECT count(*) FROM (${fromSql})`);
  const left = await count(engine, `SELECT count(*) FROM (${chosen})`);
  return { sql: `SELECT ${kept.map(quoteIdent).join(", ")} FROM (${chosen}) ORDER BY _rn`, notes: [`Kept ${left} of ${total} rows${unique ? " (unique)" : ""}`] };
};

export const FILTER_FOLDERS: Record<string, Folder> = {
  "advanced-filter": foldAdvancedFilter,
};
