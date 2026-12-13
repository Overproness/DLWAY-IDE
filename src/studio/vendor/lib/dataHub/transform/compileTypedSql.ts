// Folders that need the column TYPES of the table they fold onto, which compileSql.ts's string-only folders never have. They ask the engine (DESCRIBE costs no scan)
// and refuse, like every folder, when the step is outside what they can write as SQL with the same meaning. compileMultiInputSql.ts's async compiler runs them in
// order with the others, so a Custom column no longer ends the folded prefix of a recipe.
//
// Only the formula language needs this: it is dynamically typed (numbers written as text, Yes/No words, empty cells), so a faithful SQL translation depends on what
// each column holds. See lib/formula/sql.ts for what is translated, and __tests__/live/formulaSqlParity.live.test.ts for the proof that it matches.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { columnFromDuckType, formulaToSql, type SqlColumn } from "../../formula/sql";
import type { FilterCondition, PipelineStep } from "../../ml/preprocessing/types";
import { dayOfIso, isoOfDay, parseDatePrefix } from "../../ml/preprocessing/transforms/row/filterDates";
import { editsOf, type CellEdit } from "../../ml/preprocessing/transforms/structural/editCells";
import type { EngineHandle } from "../engine/types";
import { filterWhere, foldStep, translateCondition, type FoldResult } from "./compileSql";
import { foldBin } from "./foldBin";
import { CLEAN_FOLDERS } from "./foldClean";
import { foldRowSplit } from "./foldRowSplit";
import { CHECK_FOLDERS } from "./foldChecks";
import { BUILD_FOLDERS } from "./foldBuild";
import { STATS_FOLDERS } from "./foldStats";
import { SPECIAL_FOLDERS } from "./foldSpecial";
import { COLUMN_FOLDERS } from "./foldColumns";
import { parseFormulaLines } from "../../ml/preprocessing/transforms/derive/deriveColumns";
import { FIT_FOLDERS } from "./foldFit";
import { SERIES_FOLDERS } from "./foldSeries";
import { WRANGLE_FOLDERS } from "./foldWrangle";
import { FILTER_FOLDERS } from "./foldFilter";
import { DATE_FOLDERS } from "./foldDates";
import { RESHAPE_FOLDERS } from "./foldReshape";
import { BY_VALUE_FOLDERS } from "./foldByValue";
import { REPORT_FOLDERS } from "./foldReport";
import { SCHEMA_FOLDERS } from "./foldSchema";
import { foldUseRecipe } from "./foldRecipe";

export type TypedFolder = (step: PipelineStep, fromSql: string, engine: EngineHandle, given?: Record<string, unknown>) => Promise<FoldResult | null>;

/** Every column of `sql` and the ones whose type a formula can be translated on. */
async function describeColumns(engine: EngineHandle, sql: string): Promise<{ names: string[]; columns: Record<string, SqlColumn> }> {
  const described = await engine.query(`DESCRIBE ${sql}`);
  const names: string[] = [];
  const columns: Record<string, SqlColumn> = {};
  for (const row of described.rows) {
    const name = String(row[0]);
    names.push(name);
    const column = columnFromDuckType(String(row[1]));
    if (column) columns[name] = column;
  }
  return { names, columns };
}

/** True when none of these text columns holds a character outside ASCII. One pass over just those columns. */
async function onlyAscii(engine: EngineHandle, fromSql: string, columns: readonly string[]): Promise<boolean> {
  if (columns.length === 0) return true;
  const outsideAscii = quoteLiteral(String.raw`[^\x{0}-\x{7f}]`);
  const any = columns.map((column) => `regexp_matches(${quoteIdent(column)}, ${outsideAscii})`).join(" OR ");
  const result = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${any}`);
  return Number(result.rows[0]?.[0] ?? 0) === 0;
}

/** Custom column (derive-column): the formula as SQL when it has the same meaning on this table's column types. A new column goes last; one that replaces a column
 *  of the same name moves to the end too, as in the in-memory step. */
const foldDeriveColumn: TypedFolder = async (step, fromSql, engine) => {
  const params = step.params as { outputName?: string; formulaExpression?: string };
  if (!params.outputName || !params.formulaExpression) return null;
  const { names, columns } = await describeColumns(engine, fromSql);
  // The name of the column that numbers the rows for the functions of the rows around a row: one nothing else in the table is called.
  let rowOrder = "_rn";
  for (let i = 1; names.includes(rowOrder) || rowOrder === params.outputName; i++) rowOrder = `_rn${i}`;
  const translated = formulaToSql(params.formulaExpression, columns, { rowOrder });
  if (!translated.ok) return null;
  if (!(await onlyAscii(engine, fromSql, translated.asciiOnly))) return null;
  const out = quoteIdent(params.outputName);
  const order = quoteIdent(rowOrder);
  const left = [...(names.includes(params.outputName) ? [out] : []), ...(translated.needsOrder ? [order] : [])];
  const keep = left.length > 0 ? `* EXCLUDE (${left.join(", ")})` : "*";
  if (!translated.needsOrder) return { sql: `SELECT ${keep}, (${translated.sql}) AS ${out} FROM (${fromSql})` };
  // The rows are numbered once, in the table's own order, and put back in it: a window reads the numbers, and the window operator does not hand rows on in that order.
  return { sql: `SELECT ${keep}, (${translated.sql}) AS ${out} FROM (SELECT *, row_number() OVER () AS ${order} FROM (${fromSql})) ORDER BY ${order}` };
};

/** Custom columns (derive-columns): one custom column after the other, a line able to use the column the line above made. Each line is a derive-column step, which moves a column of
 *  the same name to the end as the step in memory does; the table is the same as steps in a row. A line with no name stays in memory (the step says what is wrong with it). */
const foldDeriveColumns: TypedFolder = async (step, fromSql, engine) => {
  const lines = parseFormulaLines((step.params as { formulas?: unknown }).formulas);
  if (lines.length === 0 || lines.some((l) => l.name === "")) return null;
  let sql = fromSql;
  for (const line of lines) {
    const folded = await foldDeriveColumn({ ...step, transformId: "derive-column", params: { outputName: line.name, formulaExpression: line.expression } }, sql, engine);
    if (!folded) return null;
    sql = folded.sql;
  }
  return { sql };
};

const DATE_OPERATORS = new Set(["date_before", "date_after", "date_between", "date_in"]);

/** The types a date condition can be written on: a calendar day (DATE) or a moment without a time zone (TIMESTAMP and its finer or coarser forms). A moment WITH a time zone
 *  falls on different days by where it is read, so it stays in memory, as does text. */
const NAIVE_DATE_TYPES = new Set(["DATE", "TIMESTAMP", "TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP_NS"]);

function dateClause(cond: FilterCondition): string {
  const day = `CAST(${quoteIdent(cond.column)} AS DATE)`;
  const literal = (iso: string) => `DATE ${quoteLiteral(iso)}`;
  switch (cond.operator) {
    case "date_before":
    case "date_after": {
      const bound = dayOfIso(cond.value);
      return bound === null ? "FALSE" : `${day} ${cond.operator === "date_before" ? "<" : ">"} ${literal(isoOfDay(bound)!)}`;
    }
    case "date_between": {
      const from = dayOfIso(cond.value);
      const to = dayOfIso(cond.valueTo);
      return from === null || to === null ? "FALSE" : `(${day} >= ${literal(isoOfDay(from)!)} AND ${day} <= ${literal(isoOfDay(to)!)})`;
    }
    default: {
      // date_in: each ticked branch is a year, a month of a year or one day.
      const branches: string[] = [];
      for (const text of cond.values ?? []) {
        const prefix = parseDatePrefix(text);
        if (!prefix) continue;
        if (prefix.kind === "year") branches.push(`year(${day}) = ${prefix.year}`);
        else if (prefix.kind === "month") branches.push(`(year(${day}) = ${prefix.year} AND month(${day}) = ${prefix.month})`);
        else branches.push(`${day} = ${literal(text)}`);
      }
      if (cond.includeBlank) branches.push(`${quoteIdent(cond.column)} IS NULL`);
      return branches.length === 0 ? "FALSE" : `(${branches.join(" OR ")})`;
    }
  }
}

/** The conditions that read a cell as a number. A true/false cell is 1 or 0 to them in memory (Number(true)); to the database it is text. */
const NUMBER_OPERATORS = new Set(["gt", "gte", "lt", "lte", "between", "top_n", "bottom_n", "above_average", "below_average"]);

/** Filter rows. The conditions about dates (before, after, between, in a year or month or day) need to know the column is a DATE or a TIMESTAMP, and the ones that compare numbers
 *  need to know it is not a true/false column; everything else is the string-only folder's. */
const foldFilterRowsTyped: TypedFolder = async (step, fromSql, engine) => {
  const params = step.params as { conditions?: FilterCondition[]; logic?: "AND" | "OR"; action?: "keep" | "remove" };
  const conditions = params.conditions ?? [];
  if (!conditions.some((c) => DATE_OPERATORS.has(c.operator) || NUMBER_OPERATORS.has(c.operator))) return foldStep(fromSql, step);
  const described = await engine.query(`DESCRIBE ${fromSql}`);
  const types = new Map(described.rows.map((row) => [String(row[0]), String(row[1]).toUpperCase()]));
  if (conditions.some((c) => NUMBER_OPERATORS.has(c.operator) && types.get(c.column) === "BOOLEAN")) return null;
  if (!conditions.some((c) => DATE_OPERATORS.has(c.operator))) return foldStep(fromSql, step);
  const clauses: string[] = [];
  for (const cond of conditions) {
    if (DATE_OPERATORS.has(cond.operator)) {
      if (!NAIVE_DATE_TYPES.has(types.get(cond.column) ?? "")) return null;
      clauses.push(dateClause(cond));
    } else {
      // The other conditions of the step are translated by compileSql.ts's, one at a time, so a mix stays one step.
      const clause = translateCondition(cond, fromSql);
      if (clause === null) return null;
      clauses.push(`(${clause})`);
    }
  }
  return { sql: `SELECT * FROM (${fromSql}) WHERE ${filterWhere(clauses, params.logic, params.action)}` };
};

type EditKind = "number" | "text" | "boolean";
const editKindOf = (duckType: string): EditKind | null => {
  const t = duckType.toUpperCase();
  if (/^(DOUBLE|FLOAT|REAL|DECIMAL|TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT)/.test(t)) return "number";
  if (t === "VARCHAR") return "text";
  if (t === "BOOLEAN") return "boolean";
  return null;
};

/** A value written into SQL for a column of this kind, or null when it has no honest spelling there (a number in a text column, infinity). */
function editLiteral(value: unknown, kind: EditKind): string | null {
  if (value === null || value === undefined) return "NULL";
  if (kind === "number") return typeof value === "number" && Number.isFinite(value) ? String(value) : null;
  if (kind === "boolean") return typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : null;
  return typeof value === "string" ? quoteLiteral(value) : null;
}

/** Most edits a CASE carries before the step goes back to the in-memory path, which handles any number. */
const MAX_FOLDED_EDITS = 500;

/** Edited cells. Each edit that names the id of its row ("key") is a CASE on that id, applied only while the cell still holds what was edited, exactly as the step does it in
 *  memory. It stays in memory when an edit has no id (a position means nothing to SQL), when the id is not unique in the table (the step edits the first row, a CASE all of
 *  them), when an edit changes a column another edit finds its row by (the step applies them one after the other), or when a value has no honest spelling in the column's type. */
const foldEditCells: TypedFolder = async (step, fromSql, engine) => {
  const edits = editsOf((step.params as { edits?: unknown }).edits);
  if (edits.length === 0) return { sql: `SELECT * FROM (${fromSql})` };
  if (edits.length > MAX_FOLDED_EDITS) return null;
  const keyColumns = new Set<string>();
  for (const e of edits) {
    if (!e.key || e.key.value === null || e.key.value === undefined || e.key.value === "") return null;
    keyColumns.add(e.key.column);
  }
  if (edits.some((e) => keyColumns.has(e.column))) return null;
  const described = await engine.query(`DESCRIBE ${fromSql}`);
  const kinds = new Map<string, EditKind | null>(described.rows.map((r) => [String(r[0]), editKindOf(String(r[1]))]));
  if (edits.some((e) => !kinds.get(e.key!.column) || !kinds.get(e.column))) return null;
  const blank = (v: unknown) => v === null || v === undefined || v === "";
  const clauses = new Map<string, string[]>();
  for (const e of edits as (CellEdit & { key: NonNullable<CellEdit["key"]> })[]) {
    const keyKind = kinds.get(e.key.column)!;
    const kind = kinds.get(e.column)!;
    const key = editLiteral(e.key.value, keyKind);
    const to = editLiteral(e.to, kind);
    if (key === null || key === "NULL" || to === null) return null;
    const cell = quoteIdent(e.column);
    let held: string | null;
    if (blank(e.from)) held = kind === "text" ? `(${cell} IS NULL OR ${cell} = '')` : `${cell} IS NULL`;
    else {
      const literal = editLiteral(e.from, kind);
      if (literal === null) return null;
      held = `${cell} = ${literal}`;
    }
    const list = clauses.get(e.column) ?? [];
    list.push(`WHEN ${quoteIdent(e.key.column)} = ${key} AND ${held} THEN ${to}`);
    clauses.set(e.column, list);
  }
  // A key that is not unique, or one that is blank somewhere in the table, would let the CASE edit more rows than the step does.
  for (const column of keyColumns) {
    const values = edits.filter((e) => e.key!.column === column).map((e) => editLiteral(e.key!.value, kinds.get(column)!));
    if (values.some((v) => v === null)) return null;
    const ident = quoteIdent(column);
    const probe = await engine.query(`SELECT count(*), count(DISTINCT ${ident}) FROM (${fromSql}) WHERE ${ident} IN (${[...new Set(values)].join(", ")})`);
    if (Number(probe.rows[0]?.[0]) !== Number(probe.rows[0]?.[1])) return null;
  }
  const replaced = [...clauses].map(([column, whens]) => `CASE ${whens.join(" ")} ELSE ${quoteIdent(column)} END AS ${quoteIdent(column)}`);
  return { sql: `SELECT * REPLACE (${replaced.join(", ")}) FROM (${fromSql})` };
};

/** Group by with "keep every row": each row gets its group's result, written as a window over the group. Only for what the in-memory step computes the same way: sums, averages,
 *  minimums, maximums, medians and standard deviations of numeric columns (the step ignores anything that is not a number, which a text column would not do in SQL). */
const WINDOW_NUMERIC = new Set(["sum", "avg", "min", "max", "median", "std_dev"]);
const foldGroupBy: TypedFolder = async (step, fromSql, engine) => {
  const params = step.params as { groupByColumns?: string[]; aggregations?: { column?: string; function?: string; outputName?: string }[]; keepAllRows?: boolean };
  if (!params.keepAllRows) return foldStep(fromSql, step);
  const groupBy = params.groupByColumns ?? [];
  const aggregations = params.aggregations ?? [];
  if (groupBy.length === 0 || aggregations.length === 0) return null;
  const { names, columns } = await describeColumns(engine, fromSql);
  if (groupBy.some((g) => !names.includes(g))) return null;
  const partition = `PARTITION BY ${groupBy.map(quoteIdent).join(", ")}`;
  // first and last follow the rows' own order, held in a number taken before anything is reordered.
  const frame = `${partition} ORDER BY _rn ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING`;
  const exprs: string[] = [];
  for (const a of aggregations) {
    if (!a.column || !a.outputName || !a.function || !names.includes(a.column)) return null;
    const c = quoteIdent(a.column);
    const kind = columns[a.column]?.kind;
    if (WINDOW_NUMERIC.has(a.function) && kind !== "number" && kind !== "integer") return null;
    switch (a.function) {
      case "count":
        exprs.push(`count(${c}) OVER (${partition})`);
        break;
      case "count_distinct":
        exprs.push(`count(DISTINCT ${c}) OVER (${partition})`);
        break;
      case "sum":
        exprs.push(`COALESCE(sum(${c}) OVER (${partition}), 0)`);
        break;
      case "avg":
      case "min":
      case "max":
      case "median":
        exprs.push(`${a.function}(${c}) OVER (${partition})`);
        break;
      case "std_dev":
        exprs.push(`COALESCE(stddev_samp(${c}) OVER (${partition}), 0)`);
        break;
      case "first":
        exprs.push(`first_value(${c} IGNORE NULLS) OVER (${frame})`);
        break;
      case "last":
        exprs.push(`last_value(${c} IGNORE NULLS) OVER (${frame})`);
        break;
      default:
        return null;
    }
  }
  const outputs = aggregations.map((a) => a.outputName as string);
  const replaced = outputs.filter((o) => names.includes(o));
  const exclude = replaced.length > 0 ? ` EXCLUDE (${replaced.map(quoteIdent).join(", ")})` : "";
  const list = aggregations.map((a, i) => `${exprs[i]} AS ${quoteIdent(a.outputName as string)}`).join(", ");
  return {
    sql: `SELECT * EXCLUDE (_rn) FROM (SELECT *${exclude}, ${list} FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql}))) ORDER BY _rn`,
  };
};

const TYPED_FOLDERS: Record<string, TypedFolder> = {
  ...WRANGLE_FOLDERS,
  ...CLEAN_FOLDERS,
  ...SERIES_FOLDERS,
  ...FIT_FOLDERS,
  ...CHECK_FOLDERS,
  ...COLUMN_FOLDERS,
  ...BUILD_FOLDERS,
  ...STATS_FOLDERS,
  ...SPECIAL_FOLDERS,
  ...FILTER_FOLDERS,
  ...DATE_FOLDERS,
  ...RESHAPE_FOLDERS,
  ...BY_VALUE_FOLDERS,
  ...REPORT_FOLDERS,
  ...SCHEMA_FOLDERS,
  "aggregate-group-by": foldGroupBy,
  "edit-cells": foldEditCells,
  "row-split": foldRowSplit,
  "derive-column": foldDeriveColumn,
  "derive-columns": foldDeriveColumns,
  bin: foldBin,
  "filter-rows": foldFilterRowsTyped,
  "use-recipe": (step, fromSql, engine) => foldUseRecipe(step, fromSql, engine, async (inner, sql, e) => {
    const typed = await foldTypedStep(inner, sql, e);
    return typed !== undefined ? typed : foldStep(sql, inner);
  }),
};

export function isTypedFoldable(transformId: string): boolean {
  return transformId in TYPED_FOLDERS;
}

/** The typed folder's answer for a step: null when it cannot fold, undefined when the transform has no typed folder at all. Never throws: a failed probe just means
 *  "do not fold this step", like every folder. */
export async function foldTypedStep(step: PipelineStep, fromSql: string, engine: EngineHandle, given?: Record<string, unknown>): Promise<FoldResult | null | undefined> {
  const folder = TYPED_FOLDERS[step.transformId];
  if (!folder) return undefined;
  try {
    return await folder(step, fromSql, engine, given);
  } catch {
    return null;
  }
}
