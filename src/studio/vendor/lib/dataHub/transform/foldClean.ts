// More of the cleaning and reshaping tools written as SQL, so a recipe that uses them still runs inside DuckDB on a table too big for the browser's memory:
// Conditional column, Remove empty rows and columns, Remove constant columns, Clean column names, Unpivot (melt), Remove errors, Replace errors, Missing value imputation (constant) and Explode a delimited column to rows.
// Each gives the same table as the step in memory (wrangle/wrangleTools.ts, structural/dropEmptyRecords.ts, cleaning/dropConstantColumns.ts, structural/sanitizeColumnNames.ts,
// structural/melt.ts, wrangle/errorTools.ts, cleaning/imputeConstant.ts, structural/explodeToRows.ts); live proof in __tests__/live/cleanFold.live.test.ts.
//
// Left in memory on purpose, because what they give depends on reading the whole table in a way SQL does not: Pivot (its columns are the values found, sorted by
// JavaScript's string order, and its numbers are read with the looser rules of Number()), Transpose, Promote / Demote header (every column's type is worked out again from the
// rows below the header), Regex extract (RE2 reads a pattern differently from JavaScript), Extract date parts and Date difference (dates are text in layouts of their own), and
// the three Assert tools (their result is a pass or fail verdict on the rows, not rows).

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { formulaToSql, type SqlColumn } from "../../formula/sql";
import { sanitizeName } from "../../ml/preprocessing/transforms/structural/sanitizeColumnNames";
import type { FilterCondition } from "../../ml/preprocessing/types";
import { translateCondition } from "./compileSql";
import { describe, firstName, names, numberOf, numeric, onlyAscii, text, type Described, type Folder, type Params } from "./foldWrangle";

/** A number written so that reading it back gives the same double. */
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;

/** The columns of the table a formula can be written on, by name. */
function formulaColumns(d: Described): Record<string, SqlColumn> {
  const out: Record<string, SqlColumn> = {};
  for (const name of d.names) {
    const kind = d.kinds[name];
    if (kind) out[name] = kind;
  }
  return out;
}

/** A name no column and no other name in use has: `_rn`, then `_rn1`, `_rn2`. */
function rowNumberName(used: readonly string[]): string {
  let name = "_rn";
  for (let i = 1; used.includes(name); i++) name = `_rn${i}`;
  return name;
}

// ---- Conditional column -------------------------------------------------------------------------------------------------------------------

const asValue = (v: string): string | number => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v);

const foldConditionalColumn: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const column = firstName(p.column);
  const outputName = text(p.outputName);
  if (outputName === "" || !d.names.includes(column)) return null;
  // A true/false cell is the number 1 or 0 to an ordering in memory (Number(true)), and text that is not a number to the database.
  if (d.kinds[column]?.kind === "boolean" && ["gt", "gte", "lt", "lte"].includes(text(p.operator, "eq"))) return null;
  const clause = translateCondition({ column, operator: text(p.operator, "eq"), value: text(p.value) } as FilterCondition, fromSql);
  if (clause === null) return null;

  const thenValue = asValue(text(p.thenValue));
  const elseText = text(p.elseValue);
  const elseValue = elseText !== "" ? asValue(elseText) : null;
  const isNumber = typeof thenValue === "number";
  const literal = (v: string | number): string => (typeof v === "number" ? dbl(v) : quoteLiteral(v));
  const exists = d.names.includes(outputName);

  // The cell for a row that does not meet the condition: the other value if one is given, else what the column already holds, else nothing. A number in one and text in the
  // other would be a column of both in memory, which SQL does not have.
  let otherwise: string;
  if (elseValue !== null) {
    if (typeof elseValue !== typeof thenValue) return null;
    otherwise = literal(elseValue);
  } else if (exists) {
    const held = isNumber ? numeric(outputName, d.kinds[outputName]) : d.types[outputName] === "VARCHAR" ? quoteIdent(outputName) : null;
    if (held === null) return null;
    otherwise = held;
  } else otherwise = isNumber ? `CAST(NULL AS DOUBLE)` : `CAST(NULL AS VARCHAR)`;

  const made = `(CASE WHEN COALESCE(${clause}, FALSE) THEN ${literal(thenValue)} ELSE ${otherwise} END) AS ${quoteIdent(outputName)}`;
  // A column that is already there is changed where it stands; a new one goes last.
  return { sql: exists ? `SELECT * REPLACE (${made}) FROM (${fromSql})` : `SELECT *, ${made} FROM (${fromSql})` };
};

// ---- Remove empty rows and columns --------------------------------------------------------------------------------------------------------

/** A cell with nothing in it, as the tool counts them: missing, or empty text. */
const emptyCell = (name: string, d: Described): string => (d.types[name] === "VARCHAR" ? `(${quoteIdent(name)} IS NULL OR ${quoteIdent(name)} = '')` : `(${quoteIdent(name)} IS NULL)`);

const foldDropEmptyRecords: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const direction = text(p.direction, "both");
  const threshold = numberOf(p.threshold, 1);
  if (!(direction === "rows" || direction === "columns" || direction === "both") || !(threshold > 0) || threshold > 1) return null;
  const d = await describe(engine, fromSql);
  if (d.names.length === 0) return null;

  let kept = d.names;
  if (direction !== "rows") {
    // A column is dropped when its share of empty cells reaches the threshold.
    const counted = await engine.query(`SELECT count(*), ${d.names.map((n) => `count(*) FILTER (WHERE ${emptyCell(n, d)})`).join(", ")} FROM (${fromSql})`);
    const row = counted.rows[0] ?? [];
    if (row.length !== d.names.length + 1) return null;
    const total = Number(row[0]);
    kept = d.names.filter((_, i) => Number(row[i + 1]) / (total || 1) < threshold);
    // A table with no columns left cannot be written as a SELECT.
    if (kept.length === 0) return null;
  }
  let where = "";
  if (direction !== "columns") {
    const empties = kept.map((n) => `CASE WHEN ${emptyCell(n, d)} THEN 1 ELSE 0 END`).join(" + ");
    // A row is dropped when its share of empty cells, among the columns that are left, reaches the threshold.
    where = ` WHERE CAST(${empties} AS DOUBLE) / ${kept.length}.0 < ${dbl(threshold)}`;
  }
  return { sql: `SELECT ${kept.map(quoteIdent).join(", ")} FROM (${fromSql})${where}` };
};

// ---- Remove constant columns --------------------------------------------------------------------------------------------------------------

const foldDropConstantColumns: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const ignore = new Set(names(p.ignoreColumns));
  const d = await describe(engine, fromSql);
  if (d.names.length === 0) return null;
  let row: unknown[];
  try {
    // How many cells hold a value, and whether the smallest equals the largest (every value the same).
    const counted = await engine.query(`SELECT count(*), ${d.names.map((n) => `count(${quoteIdent(n)}), (min(${quoteIdent(n)}) = max(${quoteIdent(n)}))`).join(", ")} FROM (${fromSql})`);
    row = counted.rows[0] ?? [];
    if (row.length !== 1 + 2 * d.names.length) return null;
  } catch {
    // A column of a type that has no smallest and largest (a list): left to the step.
    return null;
  }
  // With no rows, or one, nothing can vary: nothing is judged.
  if (Number(row[0]) < 2) return { sql: `SELECT * FROM (${fromSql})` };
  const kept = d.names.filter((n, i) => ignore.has(n) || (Number(row[1 + 2 * i]) > 0 && row[2 + 2 * i] === false));
  if (kept.length === 0) return null;
  return { sql: `SELECT ${kept.map(quoteIdent).join(", ")} FROM (${fromSql})` };
};

// ---- Clean column names -------------------------------------------------------------------------------------------------------------------

const foldSanitizeColumnNames: Folder = async (step, fromSql, engine) => {
  const style = text((step.params as Params).style, "snake_case") as Parameters<typeof sanitizeName>[1];
  const d = await describe(engine, fromSql);
  if (d.names.length === 0) return null;
  const taken = new Set<string>();
  const renamed = d.names.map((name) => {
    const base = sanitizeName(name, style) || "col";
    // Two names that clean to the same thing get a number, and a number never lands on a name already given.
    let final = base;
    for (let n = 2; taken.has(final); n++) final = `${base}_${n}`;
    taken.add(final);
    return final;
  });
  return { sql: `SELECT ${d.names.map((name, i) => `${quoteIdent(name)} AS ${quoteIdent(renamed[i])}`).join(", ")} FROM (${fromSql})` };
};

// ---- Unpivot (melt) -----------------------------------------------------------------------------------------------------------------------

const foldMelt: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const idColumns = names(p.idColumns);
  const chosen = names(p.valueColumns);
  // Nothing chosen to turn into rows: every column that is not kept as it is.
  const valueColumns = chosen.length > 0 || idColumns.length === 0 ? chosen : d.names.filter((n) => !idColumns.includes(n));
  const melted = new Set(valueColumns);
  const ids = idColumns.filter((n) => !melted.has(n) && d.names.includes(n));
  const values = valueColumns.filter((n) => d.names.includes(n));
  if (values.length === 0) return { sql: `SELECT * FROM (${fromSql})` };

  // One column holds the values of all of them, so they must be the same kind of value: numbers (which become decimals, as in memory), text, or true/false.
  const kinds = new Set(values.map((n) => (d.kinds[n]?.kind === "integer" || d.kinds[n]?.kind === "number" ? "number" : (d.kinds[n]?.kind ?? "other"))));
  if (kinds.size !== 1 || kinds.has("other")) return null;
  const valueOf = (n: string): string => (kinds.has("number") ? (numeric(n, d.kinds[n]) as string) : quoteIdent(n));

  const varBase = text(p.varName, "variable").trim() || "variable";
  const valueBase = text(p.valueName, "value").trim() || "value";
  // The new columns must not take the name of a column that is kept.
  const taken = new Set(ids);
  const freeName = (base: string): string => {
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
  };
  const varName = freeName(varBase);
  taken.add(varName);
  const valueName = freeName(valueBase);

  const rn = rowNumberName([...ids, varName, valueName]);
  const idList = ids.map(quoteIdent);
  const pairs = values.map((n, i) => `{'i': ${i}, 'n': ${quoteLiteral(n)}, 'v': ${valueOf(n)}}`).join(", ");
  const inner = `SELECT ${[...idList, quoteIdent(rn), `unnest([${pairs}]) AS _p`].join(", ")} FROM (SELECT *, row_number() OVER () AS ${quoteIdent(rn)} FROM (${fromSql}))`;
  // Each row's pairs stay together, in the order the columns were chosen, and the rows in the table's own order.
  return { sql: `SELECT ${[...idList, `_p.n AS ${quoteIdent(varName)}`, `_p.v AS ${quoteIdent(valueName)}`].join(", ")} FROM (${inner}) ORDER BY ${quoteIdent(rn)}, _p.i` };
};

// ---- Remove errors, Replace errors ----------------------------------------------------------------------------------------------------------

/** SQL for "this cell reads as a number / a true-false" (an empty cell does too): the same rule as the formula language's ISNUMBER and equality, which readsAs() shares. */
function readsAs(name: string, kind: "number" | "boolean", columns: Record<string, SqlColumn>): string | null {
  if (/[[\]]/.test(name)) return null;
  const cell = `[${name}]`;
  const formula = kind === "number" ? `ISNULL(${cell}) OR ISNUMBER(${cell})` : `ISNULL(${cell}) OR ${cell} == TRUE OR ${cell} == FALSE`;
  const translated = formulaToSql(formula, columns);
  return translated.ok && translated.type === "boolean" ? translated.sql : null;
}

/** The kind of cell to expect; a date is read by rules a database does not share. */
const kindOf = (value: unknown): "number" | "boolean" | null => (value === "date" ? null : value === "boolean" ? "boolean" : "number");

const foldRemoveErrors: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const kind = kindOf(p.as);
  if (!kind) return null;
  const d = await describe(engine, fromSql);
  const columns = formulaColumns(d);
  const mistakes: string[] = [];
  for (const name of names(p.columns)) {
    if (!d.names.includes(name)) continue;
    const reads = readsAs(name, kind, columns);
    if (reads === null) return null;
    mistakes.push(`NOT (${reads})`);
  }
  return { sql: mistakes.length === 0 ? `SELECT * FROM (${fromSql})` : `SELECT * FROM (${fromSql}) WHERE NOT (${mistakes.join(" OR ")})` };
};

const foldReplaceErrors: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const kind = kindOf(p.as);
  if (!kind) return null;
  const d = await describe(engine, fromSql);
  const columns = formulaColumns(d);
  const replacement = text(p.replaceWith);
  // What goes in: nothing, a number typed for numbers, true or false typed for a yes/no column, else the text as typed.
  const value: null | number | boolean | string =
    replacement === "" ? null : kind === "number" && Number.isFinite(Number(replacement)) ? Number(replacement) : kind === "boolean" && /^(true|false)$/i.test(replacement.trim()) ? replacement.trim().toLowerCase() === "true" : replacement;
  const changes: string[] = [];
  for (const name of new Set(names(p.columns))) {
    if (!d.names.includes(name)) continue;
    const reads = readsAs(name, kind, columns);
    if (reads === null) return null;
    const column = d.kinds[name];
    // A column holds one kind of value in SQL: a number goes into a column of numbers, text into text, true/false into true/false.
    let put: string;
    if (value === null) put = "NULL";
    else if (typeof value === "number" && (column?.kind === "number" || column?.kind === "integer")) put = dbl(value);
    else if (typeof value === "boolean" && column?.kind === "boolean") put = value ? "true" : "false";
    else if (typeof value === "string" && column?.kind === "text") put = quoteLiteral(value);
    else return null;
    changes.push(`(CASE WHEN ${reads} THEN ${quoteIdent(name)} ELSE ${put} END) AS ${quoteIdent(name)}`);
  }
  return { sql: changes.length === 0 ? `SELECT * FROM (${fromSql})` : `SELECT * REPLACE (${changes.join(", ")}) FROM (${fromSql})` };
};

// ---- Missing value imputation (constant) -------------------------------------------------------------------------------------------------

/** The empty cells of the chosen columns (every column when none are chosen) filled with one value, as the column's own kind of value: 0 into a number column is the number 0. */
const foldImputeConstant: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const fillValue = p.fillValue;
  if (typeof fillValue !== "string" && !(typeof fillValue === "number" && Number.isFinite(fillValue))) return null;
  const chosen = p.columns === undefined || p.columns === null ? [] : p.columns;
  if (!Array.isArray(chosen) || chosen.some((c) => typeof c !== "string")) return null;
  const d = await describe(engine, fromSql);
  const targets = chosen.length > 0 ? new Set<string>(chosen as string[]) : null;
  const written = String(fillValue).trim();
  const asNumber = written === "" ? null : Number(written);
  const number = typeof fillValue === "number" ? fillValue : asNumber !== null && Number.isFinite(asNumber) ? asNumber : null;
  const select: string[] = [];
  const unknown: string[] = [];
  for (const name of d.names) {
    const c = quoteIdent(name);
    const kind = d.kinds[name];
    if (targets && !targets.has(name)) {
      select.push(c);
      continue;
    }
    if (!kind) {
      // A column of a kind SQL cannot fill the way memory does (a date): fine while it has no empty cell, which is checked below.
      unknown.push(name);
      select.push(c);
    } else if (kind.kind === "text") {
      // Only text goes into a text column as it is written; a number given as a number would sit among the text in memory.
      if (typeof fillValue !== "string") return null;
      select.push(`COALESCE(${c}, ${quoteLiteral(fillValue)}) AS ${c}`);
    } else if (kind.kind === "boolean") {
      select.push(/^(true|false)$/i.test(written) ? `COALESCE(${c}, ${written.toLowerCase() === "true" ? "TRUE" : "FALSE"}) AS ${c}` : c);
    } else if (number === null) {
      // "Unknown" cannot be held by a number column: it is left as it was.
      select.push(c);
    } else if (kind.floating) {
      select.push(`COALESCE(CAST(${c} AS DOUBLE), ${dbl(number)}) AS ${c}`);
    } else if (Number.isInteger(number) && Math.abs(number) <= 9e15) {
      select.push(`COALESCE(${c}, ${number}) AS ${c}`);
    } else if (Math.abs(number) <= 9e15) {
      // A fraction into whole numbers: the column becomes a decimal one, the numbers it had unchanged.
      select.push(`COALESCE(CAST(${c} AS DOUBLE), ${dbl(number)}) AS ${c}`);
    } else return null;
  }
  if (unknown.length > 0) {
    const any = unknown.map((n) => `${quoteIdent(n)} IS NULL`).join(" OR ");
    const found = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${any}`);
    if (Number(found.rows[0]?.[0] ?? 0) > 0) return null;
  }
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

// ---- Explode a delimited column to rows -----------------------------------------------------------------------------------------------------

/** A true/false setting as the step reads it: left out is false (the step in memory tests it as it stands). Null for a value that is not true or false. */
const flagOf = (value: unknown): boolean | null => (value === undefined || value === null ? false : typeof value === "boolean" ? value : null);

const foldExplodeToRows: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const column = firstName(p.column);
  // Only a text column: a number or a date is written by JavaScript's own rules before it is cut.
  if (!d.names.includes(column) || d.types[column] !== "VARCHAR") return null;
  if (p.delimiter !== undefined && p.delimiter !== null && typeof p.delimiter !== "string") return null;
  const delimiter = typeof p.delimiter === "string" && p.delimiter !== "" ? p.delimiter : ",";
  const trim = flagOf(p.trimWhitespace);
  const dropEmpty = flagOf(p.dropEmpty);
  if (trim === null || dropEmpty === null) return null;
  // JavaScript trims every kind of space, SQL only the ones of ASCII: the same where the text is ASCII.
  if (trim && !(await onlyAscii(engine, fromSql, [column]))) return null;
  if (d.names.some((n) => n === "_rn" || n === "_parts" || n === "_i")) return null;
  const v = quoteIdent(column);
  const spaces = quoteLiteral(String.raw`^[ \t\n\x0B\f\r]+|[ \t\n\x0B\f\r]+$`);
  // An empty cell is one empty piece; a cell with nothing left once the empty pieces are dropped is one empty piece too.
  let pieces = `string_split(${v}, ${quoteLiteral(delimiter)})`;
  if (trim) pieces = `list_transform(${pieces}, s -> regexp_replace(s, ${spaces}, '', 'g'))`;
  if (dropEmpty) pieces = `list_filter(${pieces}, s -> s <> '')`;
  const parts = `(CASE WHEN ${v} IS NULL THEN [''] WHEN len(${pieces}) = 0 THEN [''] ELSE ${pieces} END)`;
  const select = d.names.map((n) => (n === column ? `_parts[_i] AS ${quoteIdent(n)}` : quoteIdent(n)));
  return {
    sql: `SELECT ${select.join(", ")} FROM (SELECT *, unnest(generate_series(1, len(_parts))) AS _i FROM (SELECT *, row_number() OVER () AS _rn, ${parts} AS _parts FROM (${fromSql}))) ORDER BY _rn, _i`,
  };
};

export const CLEAN_FOLDERS: Record<string, Folder> = {
  "conditional-column": foldConditionalColumn,
  "drop-empty-records": foldDropEmptyRecords,
  "drop-constant-columns": foldDropConstantColumns,
  "sanitize-column-names": foldSanitizeColumnNames,
  melt: foldMelt,
  "remove-errors": foldRemoveErrors,
  "replace-errors": foldReplaceErrors,
  "impute-constant": foldImputeConstant,
  "explode-to-rows": foldExplodeToRows,
};
