// The semantic model's DAX as SQL (docs/native-port/19 Part B step 2): a SUMMARIZECOLUMNS query (or one formula) over the model's tables in a SQL
// engine (DuckDB), giving the numbers the JavaScript evaluator (interp.ts) gives, for the common forms: aggregations, CALCULATE with its filter
// arguments (a predicate on a column, ALL / REMOVEFILTERS / ALLEXCEPT, FILTER over a table or a column, VALUES, KEEPFILTERS, USERELATIONSHIP),
// SUMX / AVERAGEX / MINX / MAXX / COUNTX over a table or FILTER of one (RELATED inside), DIVIDE, IF, VAR, and time intelligence over a date column
// (TOTALYTD / QTD / MTD, DATESYTD / QTD / MTD, SAMEPERIODLASTYEAR, DATEADD, PREVIOUS / NEXT MONTH / QUARTER / YEAR, DATESINPERIOD). Anything else
// is refused with the reason (`DaxSqlRefusal`), and the caller keeps the JavaScript evaluator for it. `DAX_SQL_FUNCTIONS` lists what lowers.
//
// How the context becomes SQL. Each combination of the grouped columns is a row of a frame (`__f`); every measure is an expression over that row,
// and every aggregation in it a correlated subquery over the rows of its table that the filter context leaves in view. The filter context is kept
// as DAX keeps it (context.ts): a list of conditions per column (CALCULATE replaces a column's list, KEEPFILTERS adds to it) and per table (row
// filters), and a condition on a table reaches the rows of every table that points at it along the relationships in force (a LEFT JOIN per path:
// a row whose key matches nothing meets the conditions as the blank member, its columns NULL). A table that rows of another point at with no match
// has the blank member as a row of its own (`loadModelIntoEngine`), so it is counted and iterated as the evaluator counts it.
//
// BLANK is NULL, and the operators are written out as the evaluator works them (value.ts: BLANK equals 0 and "", text compares without regard to
// capitals; BLANK + BLANK is BLANK, BLANK + 1 is 1). Dates are the model's day numbers (doubles).

import type { Model, RelRt, TableRt, ColRt } from "../model";
import type { Cell, ColumnType } from "../types";
import type { Node } from "./ast";
import { parseExpression, parseQuery } from "./parser";
import { serialFromYmd } from "./dates";

export class DaxSqlRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaxSqlRefusal";
  }
}

const refuse = (why: string): never => {
  throw new DaxSqlRefusal(why);
};

/** The functions that lower to SQL (the rest of the evaluator's functions do not: the JavaScript evaluator works them out). */
export const DAX_SQL_FUNCTIONS = [
  "SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "COUNTBLANK", "COUNTROWS", "DISTINCTCOUNT", "DISTINCTCOUNTNOBLANK",
  "SUMX", "AVERAGEX", "MINX", "MAXX", "COUNTX", "FILTER", "ALL", "REMOVEFILTERS", "ALLNOBLANKROW", "ALLEXCEPT", "VALUES", "KEEPFILTERS", "USERELATIONSHIP",
  "CALCULATE", "RELATED", "DIVIDE", "IF", "NOT", "ISBLANK", "BLANK", "TRUE", "FALSE", "ABS", "DATE",
  "TOTALYTD", "TOTALQTD", "TOTALMTD", "DATESYTD", "DATESQTD", "DATESMTD", "SAMEPERIODLASTYEAR", "DATEADD",
  "PREVIOUSMONTH", "PREVIOUSQUARTER", "PREVIOUSYEAR", "NEXTMONTH", "NEXTQUARTER", "NEXTYEAR", "DATESINPERIOD",
] as const;

const qi = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const ql = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const colKey = (table: string, column: string): string => `${table.toLowerCase()}\u0000${column.toLowerCase()}`;

// ---- the model's tables in the engine ----------------------------------------------------------------------------------------------------

export interface SqlRunner {
  query(sql: string): Promise<{ rows: unknown[][] }>;
}

export interface ModelInEngine {
  /** The SQL name of each table, by lower-cased model name. */
  names: Map<string, string>;
  /** Tables given a blank-member row: an active relationship has rows that point at nothing in them. */
  blankRow: Set<string>;
  /** Per relationship id: whether rows of its many side point at nothing (or at BLANK). */
  orphans: Map<string, boolean>;
  /** Relationship ids whose one side has a key more than once (it is matched to its first row, as the evaluator does). */
  duplicateKeys: Set<string>;
  /** Columns (`colKey`) whose cells are not all of the column's type: they are not lowered. */
  mixed: Set<string>;
  /** Columns of dates that hold a time of day somewhere (the period functions need whole days). */
  fractionalDates: Set<string>;
}

const SQL_TYPE: Record<ColumnType, string> = { number: "DOUBLE", date: "DOUBLE", text: "VARCHAR", boolean: "BOOLEAN" };

function literal(v: Cell, type: ColumnType): string {
  if (v === null) return "NULL";
  if (type === "text") return typeof v === "string" ? ql(v) : "NULL";
  if (type === "boolean") return typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : "NULL";
  if (typeof v !== "number") return "NULL";
  if (Number.isNaN(v)) return "'NaN'::DOUBLE";
  if (!Number.isFinite(v)) return v > 0 ? "'Infinity'::DOUBLE" : "'-Infinity'::DOUBLE";
  return `${Object.is(v, -0) ? "-0.0" : String(v)}::DOUBLE`;
}

const fitsType = (v: Cell, type: ColumnType): boolean =>
  v === null || (type === "text" ? typeof v === "string" : type === "boolean" ? typeof v === "boolean" : typeof v === "number");

/** The key a value is matched and grouped by: text without regard to capitals (ColRt.keys). */
const keyOf = (sql: string, type: ColumnType): string => (type === "text" ? `lower(${sql})` : sql);

/** From how many rows a table of the model is written as JSON text (one `from_json` statement for each slice) rather than as `INSERT ... VALUES`: DuckDB takes a VALUES list at about 35 µs
 *  a row and the same rows as JSON at about 6 µs (100,000 rows of 7 columns on the native engine: 3.4 s against 0.6 s; a table of 200,000 rows took 10.5 s in the real window). */
export const BULK_LOAD_ROWS = 2_000;
const BULK_SLICE = 20_000;

export interface LoadOptions {
  /** Overrides `BULK_LOAD_ROWS` (a test sets 0 to write every table as JSON, or Infinity to write none). */
  bulkFrom?: number;
}

/** Text that JSON carries to DuckDB as it is: no NUL and no unpaired surrogate (the INSERT path writes those as it can). */
const BULK_SAFE_TEXT = /^(?:[^\u0000\ud800-\udfff]|[\ud800-\udbff][\udc00-\udfff])*$/;

/** Whether a column's cells can go through JSON unchanged: a number that is finite and not -0 (JSON has no NaN, no infinity and writes -0 as 0), text of BULK_SAFE_TEXT. */
function bulkable(values: readonly Cell[], type: ColumnType): boolean {
  for (const v of values) {
    if (v === null) continue;
    if (type === "text") {
      if (typeof v === "string" && !BULK_SAFE_TEXT.test(v)) return false;
    } else if (type !== "boolean" && typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) return false;
  }
  return true;
}

/** The cell as `literal` would write it, in JSON: a cell that does not fit its column's type is NULL. */
function jsonCell(v: Cell, type: ColumnType): string | number | boolean | null {
  if (v === null) return null;
  if (type === "text") return typeof v === "string" ? v : null;
  if (type === "boolean") return typeof v === "boolean" ? v : null;
  return typeof v === "number" ? v : null;
}

/**
 * Writes the model's tables (calculated columns and calculated tables as the model has worked them out) into the engine as tables of their own,
 * each row numbered (`__id`) in the model's order, and a blank-member row where an active relationship needs one.
 */
export async function loadModelIntoEngine(model: Model, engine: SqlRunner, prefix = "dax_model", options: LoadOptions = {}): Promise<ModelInEngine> {
  const bulkFrom = options.bulkFrom ?? BULK_LOAD_ROWS;
  const names = new Map<string, string>();
  const mixed = new Set<string>();
  const fractionalDates = new Set<string>();
  let n = 0;
  for (const table of model.tables.values()) {
    const name = qi(`${prefix}_${n++}`);
    names.set(table.lower, name);
    const cols = table.cols.map((c) => ({ c, values: model.valuesOf(c) }));
    for (const { c, values } of cols) {
      if (values.some((v) => !fitsType(v, c.type))) mixed.add(colKey(table.name, c.name));
      if (c.type === "date" && values.some((v) => typeof v === "number" && v !== Math.floor(v))) fractionalDates.add(colKey(table.name, c.name));
    }
    const defs = [`__id INTEGER`, ...cols.map(({ c }) => `${qi(c.name)} ${SQL_TYPE[c.type]}`)];
    await engine.query(`CREATE OR REPLACE TEMP TABLE ${name} (${defs.join(", ")})`);
    if (table.n > 0 && table.n >= bulkFrom && cols.every(({ c, values }) => bulkable(values, c.type))) {
      // The rows as JSON text, a slice at a time: the fields are c0, c1, ... in the order of the columns, and the type of each is the column's.
      const spec = `[{${[`"__id":"INTEGER"`, ...cols.map(({ c }, k) => `"c${k}":"${SQL_TYPE[c.type]}"`)].join(",")}}]`;
      const fields = ["s.__id", ...cols.map((_, k) => `s.c${k}`)].join(", ");
      for (let start = 0; start < table.n; start += BULK_SLICE) {
        const rows: Record<string, string | number | boolean | null>[] = [];
        for (let i = start; i < Math.min(table.n, start + BULK_SLICE); i++) {
          const row: Record<string, string | number | boolean | null> = { __id: i };
          cols.forEach(({ c, values }, k) => {
            row[`c${k}`] = jsonCell(values[i], c.type);
          });
          rows.push(row);
        }
        await engine.query(`INSERT INTO ${name} SELECT ${fields} FROM (SELECT unnest(from_json(${ql(JSON.stringify(rows))}, ${ql(spec)})) AS s)`);
      }
      continue;
    }
    const BATCH = 500;
    for (let start = 0; start < table.n; start += BATCH) {
      const rows: string[] = [];
      for (let i = start; i < Math.min(table.n, start + BATCH); i++) {
        rows.push(`(${[String(i), ...cols.map(({ c, values }) => literal(values[i], c.type))].join(", ")})`);
      }
      await engine.query(`INSERT INTO ${name} VALUES ${rows.join(", ")}`);
    }
  }
  // Rows that point at nothing, worked out on the real rows only (before any blank-member row is added).
  const orphans = new Map<string, boolean>();
  const duplicateKeys = new Set<string>();
  for (const rel of model.relationships()) {
    if (rel.kind === "many-to-many") continue;
    const many = names.get(rel.many.table.lower) as string;
    const one = names.get(rel.one.table.lower) as string;
    const fk = keyOf(`m.${qi(rel.many.name)}`, rel.many.type);
    const pk = keyOf(`o.${qi(rel.one.name)}`, rel.one.type);
    const typesMatch = sameKind(rel.many.type, rel.one.type);
    const found = await engine.query(
      typesMatch
        ? `SELECT EXISTS (SELECT 1 FROM ${many} m WHERE ${fk} IS NULL OR NOT EXISTS (SELECT 1 FROM ${one} o WHERE ${pk} = ${fk})), ` +
            `EXISTS (SELECT 1 FROM ${one} o WHERE ${pk} IS NOT NULL GROUP BY ${pk} HAVING count(*) > 1)`
        : `SELECT (SELECT count(*) FROM ${many}) > 0, FALSE`,
    );
    orphans.set(rel.id, Boolean(found.rows[0]?.[0]));
    if (found.rows[0]?.[1]) duplicateKeys.add(rel.id);
  }
  const blankRow = new Set<string>();
  for (const rel of model.relationships()) {
    if (rel.active && rel.kind !== "many-to-many" && orphans.get(rel.id)) blankRow.add(rel.one.table.lower);
  }
  for (const lower of blankRow) {
    const table = model.tables.get(lower) ?? [...model.tables.values()].find((t) => t.lower === lower);
    await engine.query(`INSERT INTO ${names.get(lower)} (__id) VALUES (${table?.n ?? 0})`);
  }
  return { names, blankRow, orphans, duplicateKeys, mixed, fractionalDates };
}

const sameKind = (a: ColumnType, b: ColumnType): boolean => (a === "text") === (b === "text") && (a === "boolean") === (b === "boolean");

// ---- the filter context ------------------------------------------------------------------------------------------------------------------

/** A condition on a row of a table, written for the alias the table has in a query. */
type Render = (alias: string) => string;

/** What one CALCULATE's own filter arguments have set so far: the column keys and the tables (lower-cased) whose rows they restrict. A later argument narrows these (two filters on one column intersect), and replaces only what the outer context had. */
interface Touched {
  cols: Set<string>;
  rows: Set<string>;
}

/** What a filter argument does to the context. */
type Apply = (ctx: Ctx, t: Touched) => Ctx;

class Ctx {
  constructor(
    readonly cols: ReadonlyMap<string, { table: string; list: Render[] }> = new Map(),
    readonly rows: ReadonlyMap<string, Render[]> = new Map(),
    readonly relUse: ReadonlySet<string> = new Set(),
  ) {}

  withCol(table: TableRt, column: ColRt, r: Render, keep = false): Ctx {
    const cols = new Map(this.cols);
    const key = colKey(table.name, column.name);
    const have = cols.get(key);
    cols.set(key, { table: table.lower, list: keep && have ? [...have.list, r] : [r] });
    return new Ctx(cols, this.rows, this.relUse);
  }

  withoutCol(table: TableRt, column: ColRt): Ctx {
    const key = colKey(table.name, column.name);
    if (!this.cols.has(key)) return this;
    const cols = new Map(this.cols);
    cols.delete(key);
    return new Ctx(cols, this.rows, this.relUse);
  }

  withoutTable(table: TableRt): Ctx {
    const cols = new Map([...this.cols].filter(([, v]) => v.table !== table.lower));
    const rows = new Map(this.rows);
    rows.delete(table.lower);
    return new Ctx(cols, rows, this.relUse);
  }

  /** withoutTable, except what the same CALCULATE's earlier filter arguments set. */
  withoutTableExcept(table: TableRt, t: Touched): Ctx {
    const cols = new Map([...this.cols].filter(([k, v]) => v.table !== table.lower || t.cols.has(k)));
    const rows = new Map(this.rows);
    if (!t.rows.has(table.lower)) rows.delete(table.lower);
    return new Ctx(cols, rows, this.relUse);
  }

  withRows(table: TableRt, r: Render): Ctx {
    const rows = new Map(this.rows);
    rows.set(table.lower, [...(rows.get(table.lower) ?? []), r]);
    return new Ctx(this.cols, rows, this.relUse);
  }

  cleared(): Ctx {
    return new Ctx(new Map(), new Map(), this.relUse);
  }

  using(id: string): Ctx {
    return new Ctx(this.cols, this.rows, new Set([...this.relUse, id]));
  }

  /** The tables something is filtered on. */
  tables(): Set<string> {
    const out = new Set<string>();
    for (const v of this.cols.values()) out.add(v.table);
    for (const k of this.rows.keys()) out.add(k);
    return out;
  }

  conditions(table: string): Render[] {
    const out: Render[] = [];
    for (const v of this.cols.values()) if (v.table === table) out.push(...v.list);
    out.push(...(this.rows.get(table) ?? []));
    return out;
  }
}

// ---- values ------------------------------------------------------------------------------------------------------------------------------

type Ty = "number" | "text" | "boolean" | "blank";
interface Sx {
  sql: string;
  ty: Ty;
}

const BLANK: Sx = { sql: "NULL", ty: "blank" };

function asNumber(x: Sx): string {
  if (x.ty === "number") return x.sql;
  if (x.ty === "boolean") return `CAST(${x.sql} AS DOUBLE)`;
  if (x.ty === "blank") return "CAST(NULL AS DOUBLE)";
  return refuse("a text used as a number (the evaluator reads the text at run time)");
}

function asBool(x: Sx): string {
  if (x.ty === "boolean") return `COALESCE(${x.sql}, FALSE)`;
  if (x.ty === "number") return `COALESCE(${x.sql} <> 0, FALSE)`;
  if (x.ty === "blank") return "FALSE";
  return refuse("a text used as TRUE or FALSE");
}

/** The type two values share for a comparison (BLANK takes the other's). */
function common(a: Sx, b: Sx): Ty {
  if (a.ty === "blank") return b.ty;
  if (b.ty === "blank" || a.ty === b.ty) return a.ty;
  return refuse(`a comparison of a ${a.ty} with a ${b.ty} (the evaluator stops with an error)`);
}

const DEFAULT_OF: Record<Exclude<Ty, "blank">, string> = { number: "CAST(0 AS DOUBLE)", text: "''", boolean: "FALSE" };

function filled(x: Sx, ty: Ty): string {
  if (ty === "blank") return "0";
  const sql = x.ty === "blank" ? "NULL" : x.sql;
  const plain = ty === "text" ? `lower(COALESCE(${sql}, ''))` : `COALESCE(${sql}, ${DEFAULT_OF[ty]})`;
  return plain;
}

// ---- dates -------------------------------------------------------------------------------------------------------------------------------

const toDate = (serial: string): string => `(DATE '1899-12-30' + CAST(${serial} AS INTEGER))`;
const fromDate = (date: string): string => `CAST(date_diff('day', DATE '1899-12-30', ${date}) AS DOUBLE)`;
type Unit = "day" | "week" | "month" | "quarter" | "year";
const MONTHS: Record<string, number> = { month: 1, quarter: 3, year: 12 };

/** A day number moved by n units (dates.ts shift: a month further keeps the day, or the month's last one). */
function shiftSql(serial: string, n: string, unit: Unit): string {
  if (unit === "day") return `(${serial} + ${n})`;
  if (unit === "week") return `(${serial} + 7 * ${n})`;
  return fromDate(`CAST(${toDate(serial)} + to_months(CAST(${MONTHS[unit]} * ${n} AS INTEGER)) AS DATE)`);
}
const periodStartSql = (serial: string, unit: "month" | "quarter" | "year"): string => fromDate(`CAST(date_trunc('${unit}', ${toDate(serial)}) AS DATE)`);
const periodEndSql = (serial: string, unit: "month" | "quarter" | "year"): string =>
  `(${fromDate(`CAST(date_trunc('${unit}', ${toDate(serial)}) + to_months(${MONTHS[unit]}) AS DATE)`)} - 1)`;

/** The first day of the (fiscal) year a day falls in, the year ending on month m, day d. */
function yearStartSql(serial: string, end: { m: number; d: number }): string {
  if (end.m === 12 && end.d === 31) return periodStartSql(serial, "year");
  const dt = toDate(serial);
  const endYear = `(CASE WHEN month(${dt}) < ${end.m} OR (month(${dt}) = ${end.m} AND day(${dt}) <= ${end.d}) THEN year(${dt}) ELSE year(${dt}) + 1 END)`;
  return `(${fromDate(`make_date(CAST(${endYear} - 1 AS BIGINT), ${end.m}, ${end.d})`)} + 1)`;
}

function intervalOf(node: Node | undefined): Unit {
  const name = node?.t === "ident" ? node.name.toLowerCase().replace(/s$/, "") : node?.t === "str" ? node.v.toLowerCase().replace(/s$/, "") : "";
  if (name === "day" || name === "week" || name === "month" || name === "quarter" || name === "year") return name;
  return refuse("a period that is not DAY, WEEK, MONTH, QUARTER or YEAR");
}

// ---- the lowering ------------------------------------------------------------------------------------------------------------------------

interface RowScope {
  table: TableRt;
  /** The table's alias in the query, or ROW_TOKEN when the condition is written for any alias later. */
  alias: string;
  /** Where RELATED adds its joins (null: RELATED is not allowed here). */
  rows: RowsQuery | null;
  /** The filter context aggregations inside the row expression are worked out in. */
  ctx: Ctx;
}

interface Env {
  ctx: Ctx;
  row: RowScope | null;
  vars: Map<string, Sx>;
  depth: number;
}

const ROW_TOKEN = "\u0001row\u0001";
const forAlias = (sql: string): Render => (alias) => sql.split(ROW_TOKEN).join(alias);

class Lowerer {
  private n = 0;
  constructor(readonly model: Model, readonly loaded: ModelInEngine) {
    if ((model.def.calculationGroups ?? []).length > 0) refuse("calculation groups");
  }

  fresh(): string {
    return `a${this.n++}`;
  }

  tableSql(t: TableRt): string {
    return this.loaded.names.get(t.lower) ?? refuse(`the table ${t.name} is not in the engine`);
  }

  col(t: TableRt, name: string): ColRt {
    const c = t.column(name) ?? refuse(`the column ${t.name}[${name}] is not in the model`);
    if (this.loaded.mixed.has(colKey(t.name, c.name))) refuse(`the column ${t.name}[${c.name}] holds values of more than one type`);
    return c;
  }

  table(name: string): TableRt {
    return this.model.findTable(name) ?? refuse(`the table ${name} is not in the model`);
  }

  colOf(node: Node | undefined): ColRt {
    if (!node || node.t !== "col" || node.table === null) return refuse("a column of a table (Table[Column]) was expected");
    return this.col(this.table(node.table), node.name);
  }

  /** The relationships in force (context.ts effectiveRelationships), many side to one side; the kinds the SQL cannot follow are refused. */
  relationships(ctx: Ctx): RelRt[] {
    const all = this.model.relationships();
    const used = all.filter((r) => ctx.relUse.has(r.id));
    const pair = (r: RelRt): string => [r.many.table.lower, r.one.table.lower].sort().join("|");
    const out: RelRt[] = [];
    for (const rel of all) {
      let on = rel.active || ctx.relUse.has(rel.id);
      if (on && rel.active && !ctx.relUse.has(rel.id) && used.some((u) => u.id !== rel.id && pair(u) === pair(rel))) on = false;
      if (!on) continue;
      if (rel.kind === "many-to-many") refuse("a many-to-many relationship");
      if (rel.kind === "one-to-one" || rel.crossFilter === "both") refuse("a relationship that filters both ways");
      if (!sameKind(rel.many.type, rel.one.type)) refuse("a relationship between columns of different types");
      out.push(rel);
    }
    return out;
  }

  // ---- scalars -------------------------------------------------------------------------------------------------------------------------

  scalar(node: Node, env: Env): Sx {
    if (env.depth > 60) refuse("measures nested too deeply");
    switch (node.t) {
      case "num":
        return { sql: `${Object.is(node.v, -0) ? "-0.0" : String(node.v)}::DOUBLE`, ty: "number" };
      case "str":
        return { sql: ql(node.v), ty: "text" };
      case "bool":
        return { sql: node.v ? "TRUE" : "FALSE", ty: "boolean" };
      case "empty":
        return BLANK;
      case "ident": {
        const v = env.vars.get(node.name.toLowerCase());
        if (v) return v;
        return refuse(`the name ${node.name} used as a value`);
      }
      case "col":
        return this.column(node, env);
      case "unary": {
        const a = this.scalar(node.a, env);
        if (node.op === "not") return { sql: `(NOT ${asBool(a)})`, ty: "boolean" };
        const v = `COALESCE(${asNumber(a)}, CAST(0 AS DOUBLE))`;
        return { sql: node.op === "-" ? `(-${v})` : v, ty: "number" };
      }
      case "bin":
        return this.binary(node, env);
      case "in": {
        if (node.b.t !== "ctor" || node.b.rows.some((r) => r.length !== 1)) return refuse("IN over a table (only a list of values lowers)");
        const a = this.scalar(node.a, env);
        const parts = node.b.rows.map((r) => this.equal(a, this.scalar(r[0], env)));
        return { sql: parts.length ? `(${parts.join(" OR ")})` : "FALSE", ty: "boolean" };
      }
      case "ctor":
        return refuse("a table constructor used as a value");
      case "let": {
        if (env.row) refuse("VAR inside a row expression");
        const vars = new Map(env.vars);
        for (const d of node.decls) vars.set(d.name.toLowerCase(), this.scalar(d.value, { ...env, vars }));
        return this.scalar(node.body, { ...env, vars });
      }
      case "call":
        return this.call(node, env);
    }
  }

  private column(node: Extract<Node, { t: "col" }>, env: Env): Sx {
    if (node.table === null) {
      const m = this.model.measure(node.name);
      if (m) return this.measure(node.name, env);
      if (env.row) return this.rowColumn(env.row.table, node.name, env.row);
      return refuse(`[${node.name}] is not a measure`);
    }
    const t = this.table(node.table);
    if (env.row && env.row.table === t && t.column(node.name)) return this.rowColumn(t, node.name, env.row);
    if (!t.column(node.name) && this.model.measure(node.name)) return this.measure(node.name, env);
    return refuse(`the column ${node.table}[${node.name}] read outside a row of its table`);
  }

  private rowColumn(t: TableRt, name: string, row: RowScope): Sx {
    const c = this.col(t, name);
    return { sql: `${row.alias}.${qi(c.name)}`, ty: c.type === "date" ? "number" : c.type };
  }

  private measure(name: string, env: Env): Sx {
    if (env.row) refuse(`the measure [${name}] inside a row expression (the context transition does not lower)`);
    const m = this.model.measure(name);
    if (!m?.ast) return refuse(`the measure [${name}] has an error`);
    return this.scalar(m.ast, { ctx: env.ctx, row: null, vars: new Map(), depth: env.depth + 1 });
  }

  equal(a: Sx, b: Sx): string {
    const ty = common(a, b);
    return `(${filled(a, ty)} = ${filled(b, ty)})`;
  }

  private binary(node: Extract<Node, { t: "bin" }>, env: Env): Sx {
    const a = this.scalar(node.a, env);
    const b = this.scalar(node.b, env);
    switch (node.op) {
      case "&&":
        return { sql: `(${asBool(a)} AND ${asBool(b)})`, ty: "boolean" };
      case "||":
        return { sql: `(${asBool(a)} OR ${asBool(b)})`, ty: "boolean" };
      case "&": {
        if ((a.ty !== "text" && a.ty !== "blank") || (b.ty !== "text" && b.ty !== "blank")) return refuse("& with a number (the evaluator writes numbers its own way)");
        return { sql: `(COALESCE(${a.ty === "blank" ? "NULL" : a.sql}, '') || COALESCE(${b.ty === "blank" ? "NULL" : b.sql}, ''))`, ty: "text" };
      }
      case "=":
        return { sql: this.equal(a, b), ty: "boolean" };
      case "<>":
        return { sql: `(NOT ${this.equal(a, b)})`, ty: "boolean" };
      case "==": {
        const ty = common(a, b);
        const as = a.ty === "blank" ? "NULL" : a.sql;
        const bs = b.ty === "blank" ? "NULL" : b.sql;
        const same = ty === "text" ? `lower(${as}) = lower(${bs})` : `${as} = ${bs}`;
        return { sql: `((${as}) IS NULL AND (${bs}) IS NULL OR COALESCE(${same}, FALSE))`, ty: "boolean" };
      }
      case "<":
      case ">":
      case "<=":
      case ">=": {
        const ty = common(a, b);
        return { sql: `(${filled(a, ty)} ${node.op} ${filled(b, ty)})`, ty: "boolean" };
      }
    }
    const x = asNumber(a);
    const y = asNumber(b);
    switch (node.op) {
      case "+":
      case "-":
        return { sql: `(CASE WHEN (${x}) IS NULL AND (${y}) IS NULL THEN NULL ELSE COALESCE(${x}, 0) ${node.op} COALESCE(${y}, 0) END)`, ty: "number" };
      case "*":
        return { sql: `(${x} * ${y})`, ty: "number" };
      case "/":
        // JavaScript's division: x / 0 is Infinity (or NaN for 0 / 0); a BLANK divisor is 0.
        return {
          sql: `(CASE WHEN (${x}) IS NULL THEN NULL WHEN COALESCE(${y}, 0) = 0 THEN (CASE WHEN (${x}) > 0 THEN 'Infinity'::DOUBLE WHEN (${x}) < 0 THEN '-Infinity'::DOUBLE ELSE 'NaN'::DOUBLE END) ELSE (${x}) / (${y}) END)`,
          ty: "number",
        };
      case "^":
        return { sql: `power(COALESCE(${x}, 0), COALESCE(${y}, 0))`, ty: "number" };
    }
    return refuse(`the operator ${node.op}`);
  }

  private call(node: Extract<Node, { t: "call" }>, env: Env): Sx {
    const a = node.args;
    switch (node.name) {
      case "BLANK":
        return BLANK;
      case "TRUE":
        return { sql: "TRUE", ty: "boolean" };
      case "FALSE":
        return { sql: "FALSE", ty: "boolean" };
      case "NOT":
        return { sql: `(NOT ${asBool(this.scalar(a[0], env))})`, ty: "boolean" };
      case "ISBLANK": {
        const v = this.scalar(a[0], env);
        return { sql: v.ty === "blank" ? "TRUE" : `((${v.sql}) IS NULL)`, ty: "boolean" };
      }
      case "ABS":
        return { sql: `abs(${asNumber(this.scalar(a[0], env))})`, ty: "number" };
      case "DATE": {
        if (a.length !== 3 || a.some((x) => x.t !== "num")) return refuse("DATE of values worked out at run time");
        const [y, m, d] = a.map((x) => (x as { v: number }).v);
        return { sql: `${serialFromYmd(y, m, d)}::DOUBLE`, ty: "number" };
      }
      case "IF": {
        const c = asBool(this.scalar(a[0], env));
        const yes = this.scalar(a[1], env);
        const no = a.length > 2 && a[2].t !== "empty" ? this.scalar(a[2], env) : BLANK;
        const ty = common(yes, no);
        const val = (x: Sx): string => (x.ty === "blank" ? "NULL" : ty === "number" ? asNumber(x) : x.sql);
        return { sql: `(CASE WHEN ${c} THEN ${val(yes)} ELSE ${val(no)} END)`, ty };
      }
      case "DIVIDE": {
        const x = asNumber(this.scalar(a[0], env));
        const d = asNumber(this.scalar(a[1], env));
        const alt = a.length > 2 && a[2].t !== "empty" ? asNumber(this.scalar(a[2], env)) : "NULL";
        return { sql: `(CASE WHEN (${x}) IS NULL OR (${d}) IS NULL OR (${d}) = 0 THEN ${alt} ELSE (${x}) / (${d}) END)`, ty: "number" };
      }
      case "MIN":
      case "MAX":
        if (a.length === 2) {
          const x = this.scalar(a[0], env);
          const y = this.scalar(a[1], env);
          const ty = common(x, y);
          if (ty !== "number") return refuse(`${node.name} of two values that are not numbers`);
          const xs = asNumber(x);
          const ys = asNumber(y);
          const pick = node.name === "MIN" ? "<=" : ">=";
          return { sql: `(CASE WHEN (${xs}) IS NULL THEN ${ys} WHEN (${ys}) IS NULL THEN ${xs} WHEN (${xs}) ${pick} (${ys}) THEN ${xs} ELSE ${ys} END)`, ty: "number" };
        }
        return this.aggregateColumn(node.name, a, env);
      case "SUM":
      case "AVERAGE":
      case "COUNT":
      case "COUNTA":
      case "COUNTBLANK":
      case "DISTINCTCOUNT":
      case "DISTINCTCOUNTNOBLANK":
        return this.aggregateColumn(node.name, a, env);
      case "COUNTROWS": {
        const rows = this.tableRows(a[0], env.ctx);
        const zero = this.model.def.countRowsOfNothing === "zero";
        return { sql: `(SELECT ${zero ? "CAST(count(*) AS DOUBLE)" : "CAST(NULLIF(count(*), 0) AS DOUBLE)"} ${rows.sql()})`, ty: "number" };
      }
      case "SUMX":
      case "AVERAGEX":
      case "MINX":
      case "MAXX":
      case "COUNTX":
        return this.iterate(node.name, a, env);
      case "CALCULATE": {
        if (env.row) refuse("CALCULATE inside a row expression (the context transition does not lower)");
        const ctx = this.calculate(a.slice(1), env);
        return this.scalar(a[0], { ...env, ctx });
      }
      case "TOTALYTD":
      case "TOTALQTD":
      case "TOTALMTD": {
        if (env.row) refuse(`${node.name} inside a row expression`);
        const unit = node.name === "TOTALYTD" ? "year" : node.name === "TOTALQTD" ? "quarter" : "month";
        const third = a[2] && a[2].t !== "empty" ? a[2] : null;
        const thirdIsYearEnd = unit === "year" && third?.t === "str";
        const filterNode = third && !thirdIsYearEnd ? third : null;
        const yearEnd = unit === "year" ? (thirdIsYearEnd ? third : a.length > 3 ? a[3] : undefined) : undefined;
        const dates = this.toDate(a[1], env.ctx, unit, yearEnd);
        const inner = filterNode ? this.calculate([filterNode], env) : env.ctx;
        return this.scalar(a[0], { ...env, ctx: dates(inner, { cols: new Set(), rows: new Set() }) }); // the dates replace the inner filters on the date table, as TOTALYTD does in the evaluator
      }
      case "RELATED": {
        const row = env.row ?? refuse("RELATED outside a row expression");
        const target = this.colOf(a[0]);
        if (target.table === row.table) return this.rowColumn(row.table, target.name, row);
        const rows = row.rows ?? refuse("RELATED inside a filter condition");
        const alias = rows.related(target.table);
        return { sql: `${alias}.${qi(target.name)}`, ty: target.type === "date" ? "number" : target.type };
      }
    }
    return refuse(`the function ${node.name}`);
  }

  private aggregateColumn(name: string, a: Node[], env: Env): Sx {
    const col = this.colOf(a[0]);
    const rows = new RowsQuery(this, col.table, env.ctx);
    const c = `${rows.alias}.${qi(col.name)}`;
    const ty = col.type;
    const empty = (sql: string): string => `(SELECT CASE WHEN count(*) = 0 THEN NULL ELSE ${sql} END ${rows.sql()})`;
    switch (name) {
      case "SUM":
      case "AVERAGE":
        if (ty === "text") return refuse(`${name} of a text column`);
        return { sql: `(SELECT ${name === "SUM" ? "sum" : "avg"}(CAST(${c} AS DOUBLE)) ${rows.sql()})`, ty: "number" };
      case "MIN":
      case "MAX": {
        if (ty === "text") return { sql: `(SELECT ${name === "MIN" ? "arg_min" : "arg_max"}(${c}, lower(${c})) FILTER (WHERE ${c} IS NOT NULL) ${rows.sql()})`, ty: "text" };
        if (ty === "boolean") return { sql: `(SELECT ${name === "MIN" ? "bool_and" : "bool_or"}(${c}) ${rows.sql()})`, ty: "boolean" };
        return { sql: `(SELECT ${name.toLowerCase()}(${c}) ${rows.sql()})`, ty: "number" };
      }
      case "COUNT":
        return { sql: empty(ty === "text" ? "CAST(0 AS DOUBLE)" : `CAST(count(${c}) AS DOUBLE)`), ty: "number" };
      case "COUNTA":
        return { sql: empty(`CAST(count(${c}) AS DOUBLE)`), ty: "number" };
      case "COUNTBLANK":
        return { sql: empty(`CAST(count(*) FILTER (WHERE ${c} IS NULL${ty === "text" ? ` OR ${c} = ''` : ""}) AS DOUBLE)`), ty: "number" };
      case "DISTINCTCOUNT":
      case "DISTINCTCOUNTNOBLANK": {
        const blank = name === "DISTINCTCOUNT" ? ` + (CASE WHEN bool_or(${c} IS NULL) THEN 1 ELSE 0 END)` : "";
        return { sql: empty(`CAST(count(DISTINCT ${keyOf(c, ty)})${blank} AS DOUBLE)`), ty: "number" };
      }
    }
    return refuse(`the function ${name}`);
  }

  /** The rows a table expression gives, in a filter context: a table, or FILTER of one. */
  tableRows(node: Node | undefined, ctx: Ctx, conditions: Node[] = []): RowsQuery {
    if (node?.t === "ident") {
      const rows = new RowsQuery(this, this.table(node.name), ctx);
      for (const cond of conditions) rows.where.push(asBool(this.scalar(cond, { ctx, row: { table: rows.table, alias: rows.alias, rows, ctx }, vars: new Map(), depth: 0 })));
      return rows;
    }
    if (node?.t === "call" && node.name === "FILTER") return this.tableRows(node.args[0], ctx, [node.args[1], ...conditions]);
    if (node?.t === "call" && node.name === "ALL" && node.args.length === 1 && node.args[0].t === "ident") {
      // ALL(T) as a table: every row of it, whatever is filtered anywhere.
      return this.tableRows(node.args[0], ctx.cleared(), conditions);
    }
    return refuse("an iteration over a table expression other than a table or FILTER of one");
  }

  private iterate(name: string, a: Node[], env: Env): Sx {
    if (env.row) refuse(`${name} inside a row expression`);
    const rows = this.tableRows(a[0], env.ctx);
    const v = this.scalar(a[1], { ...env, row: { table: rows.table, alias: rows.alias, rows, ctx: env.ctx } });
    if (v.ty === "text") return refuse(`${name} of a text expression`);
    const x = v.ty === "blank" ? "CAST(NULL AS DOUBLE)" : v.ty === "boolean" ? `CAST(${v.sql} AS DOUBLE)` : v.sql;
    switch (name) {
      case "SUMX":
        return { sql: `(SELECT sum(${x}) ${rows.sql()})`, ty: "number" };
      case "AVERAGEX":
        return { sql: `(SELECT avg(${x}) ${rows.sql()})`, ty: "number" };
      case "MINX":
      case "MAXX":
        if (v.ty === "boolean") return refuse(`${name} of TRUE / FALSE`);
        return { sql: `(SELECT ${name === "MINX" ? "min" : "max"}(${x}) ${rows.sql()})`, ty: "number" };
      case "COUNTX":
        return { sql: `(SELECT CASE WHEN count(*) = 0 THEN NULL ELSE CAST(count(${x}) AS DOUBLE) END ${rows.sql()})`, ty: "number" };
    }
    return refuse(`the function ${name}`);
  }

  // ---- CALCULATE's filter arguments ----------------------------------------------------------------------------------------------------

  /** The filter context CALCULATE's arguments make from the one it is in (filter.ts calculateEnv: relationships first, then removals, then filters). */
  calculate(filters: Node[], env: Env): Ctx {
    const outer = env.ctx;
    const ops = filters.filter((n) => n.t !== "empty").map((n) => this.filterOp(n, outer, env, false));
    let ctx = outer;
    const done: Touched = { cols: new Set(), rows: new Set() };
    for (const op of ops) if (op.stage === 0) ctx = op.apply(ctx, done);
    for (const op of ops) if (op.stage === 1) ctx = op.apply(ctx, done);
    for (const op of ops) if (op.stage === 2) ctx = op.apply(ctx, done);
    return ctx;
  }

  private filterOp(node: Node, outer: Ctx, env: Env, keep: boolean): { stage: 0 | 1 | 2; apply: Apply } {
    if (node.t === "call") {
      const a = node.args;
      switch (node.name) {
        case "ALL":
        case "REMOVEFILTERS":
        case "ALLNOBLANKROW": {
          if (a.length === 0) return { stage: 1, apply: (ctx) => ctx.cleared() };
          if (a[0].t === "ident" && a.length === 1) {
            const t = this.table(a[0].name);
            return { stage: 1, apply: (ctx) => ctx.withoutTable(t) };
          }
          if (a.every((x) => x.t === "col")) {
            const cols = a.map((x) => this.colOf(x));
            return { stage: 1, apply: (ctx) => cols.reduce((c, col) => c.withoutCol(col.table, col), ctx) };
          }
          return refuse(`${node.name} of a table expression`);
        }
        case "ALLEXCEPT": {
          if (a[0]?.t !== "ident") return refuse("ALLEXCEPT without a table first");
          const t = this.table(a[0].name);
          const kept = new Set(a.slice(1).map((x) => colKey(t.name, this.colOf(x).name)));
          return {
            stage: 1,
            apply: (ctx) => {
              if (ctx.rows.has(t.lower)) refuse("ALLEXCEPT on a table filtered by rows");
              return t.cols.reduce((c, col) => (kept.has(colKey(t.name, col.name)) ? c : c.withoutCol(t, col)), ctx);
            },
          };
        }
        case "USERELATIONSHIP": {
          const x = this.colOf(a[0]);
          const y = this.colOf(a[1]);
          const rel = this.model.relationships().find((r) => (r.many === x && r.one === y) || (r.many === y && r.one === x)) ?? refuse("USERELATIONSHIP of two columns with no relationship");
          return { stage: 0, apply: (ctx) => ctx.using(rel.id) };
        }
        case "KEEPFILTERS":
          return this.filterOp(a[0], outer, env, true);
        case "CROSSFILTER":
        case "ALLSELECTED":
        case "TREATAS":
          return refuse(node.name);
      }
      const dates = this.datesFilter(node, outer);
      if (dates) return { stage: 2, apply: dates };
      if (node.name === "FILTER") return { stage: 2, apply: this.filterTable(node, outer, env, keep) };
      if (node.name === "VALUES") {
        const col = this.colOf(a[0]);
        const values = this.visibleValues(col, outer, []);
        return { stage: 2, apply: (ctx, t) => this.setCol(ctx, t, col, values, keep) };
      }
    }
    if (node.t === "bin" || node.t === "in" || (node.t === "unary" && node.op === "not") || (node.t === "call" && !TABLE_LIKE.has(node.name))) {
      return { stage: 2, apply: this.predicate(node, outer, keep) };
    }
    return refuse("a filter argument of this kind");
  }

  /** The model columns a condition reads (filter.ts columnsRead): a measure in it does not lower. */
  private columnsRead(node: Node, found: ColRt[] = []): ColRt[] {
    switch (node.t) {
      case "col": {
        if (node.table === null || !this.table(node.table).column(node.name)) return refuse("a measure in a filter condition");
        const c = this.col(this.table(node.table), node.name);
        if (!found.includes(c)) found.push(c);
        return found;
      }
      case "unary":
        return this.columnsRead(node.a, found);
      case "bin":
        this.columnsRead(node.a, found);
        return this.columnsRead(node.b, found);
      case "in":
        return this.columnsRead(node.a, found);
      case "call":
        for (const x of node.args) this.columnsRead(x, found);
        return found;
      default:
        return found;
    }
  }

  /** `Orders[status] <> "Cancelled"`: the column keeps the values that make it true (one column), or the table the rows (more than one). */
  private predicate(node: Node, outer: Ctx, keep: boolean): Apply {
    const cols = this.columnsRead(node);
    if (cols.length === 0) refuse("a filter condition that reads no column");
    const table = cols[0].table;
    if (cols.some((c) => c.table !== table)) refuse("a filter condition over two tables");
    const cond = forAlias(asBool(this.scalar(node, { ctx: outer, row: { table, alias: ROW_TOKEN, rows: null, ctx: outer }, vars: new Map(), depth: 0 })));
    if (cols.length === 1) return (ctx, t) => this.setCol(ctx, t, cols[0], cond, keep);
    return (ctx, t) => {
      t.rows.add(table.lower);
      return (keep ? ctx : cols.reduce((c, col) => (t.cols.has(colKey(table.name, col.name)) ? c : c.withoutCol(table, col)), ctx)).withRows(table, cond);
    };
  }

  /** A condition on one column: it replaces what the outer context had on the column, and narrows what an earlier filter argument of this CALCULATE set (or what the outer context had, under KEEPFILTERS). */
  private setCol(ctx: Ctx, t: Touched, col: ColRt, r: Render, keep: boolean): Ctx {
    const key = colKey(col.table.name, col.name);
    const out = ctx.withCol(col.table, col, r, keep || t.cols.has(key));
    t.cols.add(key);
    return out;
  }

  /** FILTER as a filter argument: over a table, the rows it keeps (filter.ts applyFilterTable: they replace the table's filters); over ALL or VALUES of a column, the values. */
  private filterTable(node: Extract<Node, { t: "call" }>, outer: Ctx, env: Env, keep: boolean): Apply {
    const [source, condition] = node.args;
    if (source.t === "call" && (source.name === "ALL" || source.name === "VALUES") && source.args.length === 1 && source.args[0].t === "col") {
      const col = this.colOf(source.args[0]);
      const cond = forAlias(asBool(this.scalar(condition, { ctx: outer, row: { table: col.table, alias: ROW_TOKEN, rows: null, ctx: outer }, vars: new Map(), depth: 0 })));
      if (this.columnsRead(condition).some((c) => c !== col)) refuse("FILTER over a column with a condition on another column");
      const r: Render = source.name === "ALL" ? cond : this.visibleValues(col, outer, [cond]);
      return (ctx, t) => this.setCol(ctx, t, col, r, keep);
    }
    const all = source.t === "call" && source.name === "ALL" && source.args.length === 1 && source.args[0].t === "ident";
    const tableNode = all ? (source as Extract<Node, { t: "call" }>).args[0] : source;
    if (tableNode.t !== "ident") return refuse("FILTER over a table expression other than a table, ALL of one, or ALL / VALUES of a column");
    const table = this.table(tableNode.name);
    let r: Render;
    if (all) {
      // Every row of the table (the blank member too), those the condition keeps: the condition on the row itself.
      r = forAlias(asBool(this.scalar(condition, { ctx: outer, row: { table, alias: ROW_TOKEN, rows: null, ctx: outer }, vars: new Map(), depth: 0 })));
    } else {
      // The rows in view in the context CALCULATE is in, those the condition keeps.
      const rows = this.tableRows(tableNode, outer, [condition]);
      const inner = `SELECT ${rows.alias}.__id ${rows.sql()}`;
      r = (alias) => `${alias}.__id IN (${inner})`;
    }
    return (ctx, t) => {
      const base = keep ? ctx : ctx.withoutTableExcept(table, t);
      t.rows.add(table.lower);
      return base.withRows(table, r);
    };
  }

  /** The values of a column in view in a context (VALUES), those every condition keeps, as a condition on a row of the column's table. */
  private visibleValues(col: ColRt, ctx: Ctx, conditions: Render[]): Render {
    const rows = new RowsQuery(this, col.table, ctx);
    const c = `${rows.alias}.${qi(col.name)}`;
    for (const cond of conditions) rows.where.push(cond(rows.alias));
    const values = `SELECT ${keyOf(c, col.type)} ${rows.sql()}`;
    const blank = `EXISTS (SELECT 1 ${rows.sql([`${c} IS NULL`])})`;
    return (alias) => `(${keyOf(`${alias}.${qi(col.name)}`, col.type)} IN (${values}) OR (${alias}.${qi(col.name)} IS NULL AND ${blank}))`;
  }

  // ---- time intelligence ---------------------------------------------------------------------------------------------------------------

  /** A date column whose days the period functions read. */
  private dateColumn(node: Node | undefined): ColRt {
    const col = this.colOf(node);
    if (col.type !== "date" && col.type !== "number") refuse("a period function over a column that is not of dates");
    if (this.loaded.fractionalDates.has(colKey(col.table.name, col.name))) refuse("a period function over dates with a time of day");
    return col;
  }

  /** The day numbers in view of a date column, as `SELECT floor(...) AS d FROM ... WHERE ...`, and its first and last. */
  private daysInView(col: ColRt, ctx: Ctx): { list: (day: (d: string) => string) => string; first: string; last: string } {
    const rows = new RowsQuery(this, col.table, ctx);
    const c = `${rows.alias}.${qi(col.name)}`;
    const from = rows.sql([`${c} IS NOT NULL`]);
    return { list: (day) => `SELECT ${day(`floor(${c})`)} ${from}`, first: `(SELECT min(floor(${c})) ${from})`, last: `(SELECT max(floor(${c})) ${from})` };
  }

  /** A table of dates as a filter (time.ts datesTable): every other filter of the date table goes, the date column keeps these days. */
  private datesOn(col: ColRt, r: Render): Apply {
    return (ctx, t) => this.setCol(ctx.withoutTableExcept(col.table, t), t, col, (alias) => `(${alias}.${qi(col.name)} = floor(${alias}.${qi(col.name)}) AND ${r(alias)})`, false);
  }

  private between(col: ColRt, from: string, to: string): Apply {
    return this.datesOn(col, (alias) => `${alias}.${qi(col.name)} BETWEEN ${from} AND ${to}`);
  }

  private toDate(dates: Node, ctx: Ctx, unit: "year" | "quarter" | "month", yearEnd?: Node): Apply {
    const col = this.dateColumn(dates);
    const { last } = this.daysInView(col, ctx);
    let start: string;
    if (unit === "year") {
      let end = { m: 12, d: 31 };
      if (yearEnd && yearEnd.t !== "empty") {
        const m = yearEnd.t === "str" ? /^(\d{1,2})\s*[-/]\s*(\d{1,2})$/.exec(yearEnd.v.trim()) : null;
        if (!m) return refuse("a year end that is not a date written as text");
        let month = +m[1];
        let day = +m[2];
        if (month > 12 && day <= 12) [month, day] = [day, month];
        end = { m: month, d: day };
      }
      start = yearStartSql(last, end);
    } else start = periodStartSql(last, unit);
    return this.between(col, start, last);
  }

  /** The functions that give a table of dates, as filters; null for anything else. */
  private datesFilter(node: Extract<Node, { t: "call" }>, outer: Ctx): Apply | null {
    const a = node.args;
    switch (node.name) {
      case "DATESYTD":
        return this.toDate(a[0], outer, "year", a[1]);
      case "DATESQTD":
        return this.toDate(a[0], outer, "quarter");
      case "DATESMTD":
        return this.toDate(a[0], outer, "month");
      case "SAMEPERIODLASTYEAR":
      case "DATEADD": {
        const col = this.dateColumn(a[0]);
        const { list } = this.daysInView(col, outer);
        let n = "-1";
        let unit: Unit = "year";
        if (node.name === "DATEADD") {
          if (a[1]?.t !== "num" && !(a[1]?.t === "unary" && a[1].op === "-" && a[1].a.t === "num")) return refuse("DATEADD by a number worked out at run time");
          n = a[1].t === "num" ? String(a[1].v) : `-${(a[1] as { a: { v: number } }).a.v}`;
          unit = intervalOf(a[2]);
        }
        const moved = list((d) => shiftSql(d, n, unit));
        return this.datesOn(col, (alias) => `${alias}.${qi(col.name)} IN (${moved})`);
      }
      case "PREVIOUSMONTH":
      case "PREVIOUSQUARTER":
      case "PREVIOUSYEAR":
      case "NEXTMONTH":
      case "NEXTQUARTER":
      case "NEXTYEAR": {
        if (a.length > 1) return refuse(`${node.name} with a year end`);
        const col = this.dateColumn(a[0]);
        const unit = node.name.endsWith("MONTH") ? "month" : node.name.endsWith("QUARTER") ? "quarter" : "year";
        const back = node.name.startsWith("PREVIOUS");
        const { first, last } = this.daysInView(col, outer);
        const target = shiftSql(back ? first : last, back ? "-1" : "1", unit);
        return this.between(col, periodStartSql(target, unit), periodEndSql(target, unit));
      }
      case "DATESINPERIOD": {
        const col = this.dateColumn(a[0]);
        const start = asNumber(this.scalar(a[1], { ctx: outer, row: null, vars: new Map(), depth: 0 }));
        const n = a[2]?.t === "num" ? a[2].v : a[2]?.t === "unary" && a[2].op === "-" && a[2].a.t === "num" ? -a[2].a.v : refuse("DATESINPERIOD by a number worked out at run time");
        const unit = intervalOf(a[3]);
        const s = `floor(${start})`;
        const moved = shiftSql(s, String(n), unit);
        return n < 0 ? this.between(col, `(${moved} + 1)`, s) : this.between(col, s, `(${moved} - 1)`);
      }
    }
    return null;
  }
}

/** The functions the evaluator treats as giving a table (as a filter argument, they are not conditions). */
const TABLE_LIKE = new Set(["FILTER", "VALUES", "DISTINCT", "ALL", "ALLEXCEPT", "ALLSELECTED", "ALLNOBLANKROW", "REMOVEFILTERS", "TREATAS", "CALCULATETABLE", "SUMMARIZE", "SUMMARIZECOLUMNS", "ADDCOLUMNS", "SELECTCOLUMNS", "TOPN", "DATESYTD", "DATESQTD", "DATESMTD", "SAMEPERIODLASTYEAR", "DATEADD", "PARALLELPERIOD", "DATESINPERIOD", "DATESBETWEEN", "USERELATIONSHIP", "CROSSFILTER", "KEEPFILTERS"]);

/**
 * The rows of a table in view in a filter context, as `FROM … WHERE …`: the table, LEFT JOINed along every path of the relationships in force to
 * each table something is filtered on (a filter flows from the one side to the many side), and the conditions on each.
 */
class RowsQuery {
  readonly alias: string;
  readonly where: string[] = [];
  private readonly joins: string[] = [];
  private readonly joined = new Map<string, string>();
  private readonly rels: RelRt[];

  constructor(
    private readonly lw: Lowerer,
    readonly table: TableRt,
    private readonly ctx: Ctx,
  ) {
    this.alias = lw.fresh();
    this.rels = lw.relationships(ctx);
    // The table's blank-member row is there for the active relationships; where USERELATIONSHIP changes whether rows point at nothing in it, its rows are not those the evaluator reads.
    const blankNow = this.rels.some((r) => r.one.table === table && lw.loaded.orphans.get(r.id));
    if (blankNow !== lw.loaded.blankRow.has(table.lower)) refuse(`the rows of ${table.name} under USERELATIONSHIP (its blank member changes)`);
  }

  /** The alias of the table at the end of a path of relationships from this table (joined once per path). */
  private at(path: RelRt[]): string {
    let alias = this.alias;
    let key = "";
    for (const rel of path) {
      key += `/${rel.id}`;
      const have = this.joined.get(key);
      if (have) {
        alias = have;
        continue;
      }
      const next = this.lw.fresh();
      const one = this.lw.tableSql(rel.one.table);
      const source = this.lw.loaded.duplicateKeys.has(rel.id)
        ? `(SELECT * FROM ${one} QUALIFY row_number() OVER (PARTITION BY ${keyOf(qi(rel.one.name), rel.one.type)} ORDER BY __id) = 1)`
        : one;
      this.joins.push(`LEFT JOIN ${source} ${next} ON ${keyOf(`${alias}.${qi(rel.many.name)}`, rel.many.type)} = ${keyOf(`${next}.${qi(rel.one.name)}`, rel.one.type)}`);
      this.joined.set(key, next);
      alias = next;
    }
    return alias;
  }

  /** Every path from this table to another along the relationships in force (many side to one side). */
  private paths(to: string): RelRt[][] {
    const out: RelRt[][] = [];
    const walk = (at: TableRt, path: RelRt[]): void => {
      if (at.lower === to) out.push(path);
      if (path.length >= 6) return;
      for (const rel of this.rels) {
        if (rel.many.table !== at || path.includes(rel)) continue;
        walk(rel.one.table, [...path, rel]);
      }
    };
    walk(this.table, []);
    return out;
  }

  /** RELATED: the alias of the related row (the shortest path, as filter.ts pathTo finds it). */
  related(target: TableRt): string {
    const queue: { at: TableRt; path: RelRt[] }[] = [{ at: this.table, path: [] }];
    const seen = new Set([this.table.lower]);
    while (queue.length) {
      const { at, path } = queue.shift() as { at: TableRt; path: RelRt[] };
      if (at === target) return this.at(path);
      for (const rel of this.rels) {
        if (rel.many.table !== at || seen.has(rel.one.table.lower)) continue;
        seen.add(rel.one.table.lower);
        queue.push({ at: rel.one.table, path: [...path, rel] });
      }
    }
    return refuse(`no relationship path from ${this.table.name} to ${target.name} for RELATED`);
  }

  sql(extra: string[] = []): string {
    const conditions = [...this.where, ...extra];
    for (const table of this.ctx.tables()) {
      const list = this.ctx.conditions(table);
      if (list.length === 0) continue;
      for (const path of this.paths(table)) {
        const alias = this.at(path);
        for (const r of list) conditions.push(r(alias));
      }
    }
    return `FROM ${this.lw.tableSql(this.table)} ${this.alias}${this.joins.length ? ` ${this.joins.join(" ")}` : ""}${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}`;
  }
}

// ---- queries -----------------------------------------------------------------------------------------------------------------------------

export interface LoweredQuery {
  sql: string;
  /** The result's columns: the grouped columns (their values), then the measures. */
  columns: { name: string; kind: "group" | "measure"; type: ColumnType | "number" | "text" | "boolean"; /** The table of a grouped column (the evaluator lists the combinations of one table's columns together). */ table?: string }[];
}

/** `EVALUATE SUMMARIZECOLUMNS(T[c], …, filter, …, "name", expr, …)` (or SUMMARIZECOLUMNS(…) alone) as one SQL query. Throws DaxSqlRefusal for what does not lower. */
export function lowerSummarizeColumns(model: Model, loaded: ModelInEngine, dax: string | Node): LoweredQuery {
  const node = typeof dax === "string" ? summarizeNode(dax) : dax;
  if (node.t !== "call" || node.name !== "SUMMARIZECOLUMNS") return refuse("a query other than SUMMARIZECOLUMNS");
  const lw = new Lowerer(model, loaded);
  const groups: ColRt[] = [];
  const measures: { name: string; expr: Node }[] = [];
  const filters: Node[] = [];
  for (let i = 0; i < node.args.length; i++) {
    const n = node.args[i];
    if (n.t === "col") groups.push(lw.colOf(n));
    else if (n.t === "str") {
      if (i + 1 >= node.args.length) refuse(`the column "${n.v}" has no expression`);
      measures.push({ name: n.v, expr: node.args[++i] });
    } else filters.push(n);
  }
  if (measures.length === 0) return refuse("SUMMARIZECOLUMNS without a measure");
  const env0: Env = { ctx: new Ctx(), row: null, vars: new Map(), depth: 0 };
  const ctx0 = filters.length ? lw.calculate(filters, env0) : env0.ctx;
  // A column the query filters on can leave out the blank member (summarizeColumns' blankFiltered); that case does not lower.
  for (const g of groups) if (ctx0.cols.has(colKey(g.table.name, g.name)) || ctx0.rows.has(g.table.lower)) refuse("SUMMARIZECOLUMNS filtering a column it groups by");

  // The frame: per table of the grouped columns, the combinations its rows in view have (the first row's values for each, matched without regard to capitals), and the blank member
  // when rows of another table point at nothing in it; the tables crossed.
  const units = new Map<string, ColRt[]>();
  for (const g of groups) units.set(g.table.lower, [...(units.get(g.table.lower) ?? []), g]);
  const slots = new Map<ColRt, number>();
  groups.forEach((g, i) => slots.set(g, i));
  const parts: string[] = [];
  for (const cols of units.values()) {
    const table = cols[0].table;
    const rows = new RowsQuery(lw, table, ctx0);
    const keys = cols.map((c) => keyOf(`${rows.alias}.${qi(c.name)}`, c.type));
    const picks = cols.map((c, j) => `${rows.alias}.${qi(c.name)} AS d${slots.get(c)}, ${keys[j]} AS k${slots.get(c)}`);
    const options = `SELECT ${picks.join(", ")} ${rows.sql()} QUALIFY row_number() OVER (PARTITION BY ${keys.join(", ")} ORDER BY ${rows.alias}.__id) = 1`;
    const blankPossible = model.relationships().some((rel) => rel.one.table === table && rel.kind !== "many-to-many" && loaded.orphans.get(rel.id));
    const nulls = cols.map((c) => `NULL AS d${slots.get(c)}, NULL AS k${slots.get(c)}`).join(", ");
    const allNull = cols.map((c) => `o.k${slots.get(c)} IS NULL`).join(" AND ");
    parts.push(blankPossible ? `(WITH o AS (${options}) SELECT * FROM o UNION ALL SELECT ${nulls} WHERE NOT EXISTS (SELECT 1 FROM o WHERE ${allNull}))` : `(${options})`);
  }
  const frame = parts.length ? parts.map((p, i) => `${p} u${i}`).join(" CROSS JOIN ") : "(SELECT 1 AS __one) u0";

  // Each grouped column filtered to its value in the frame's row.
  let ctx = ctx0;
  for (const g of groups) {
    const k = `__f.k${slots.get(g)}`;
    ctx = ctx.withCol(g.table, g, (alias) => `${keyOf(`${alias}.${qi(g.name)}`, g.type)} IS NOT DISTINCT FROM ${k}`);
  }
  const values = measures.map((m) => lw.scalar(m.expr, { ...env0, ctx }));
  const valueSql = values.map((v, i) => `${v.ty === "blank" ? "CAST(NULL AS DOUBLE)" : v.sql} AS m${i}`);
  const groupSql = groups.map((g, i) => `d${i}`);
  const sql =
    `SELECT ${[...groupSql, ...measures.map((_, i) => `m${i}`)].join(", ")} FROM (SELECT ${[...groupSql, ...valueSql].join(", ")} FROM (SELECT * FROM ${frame}) __f) ` +
    `WHERE ${measures.map((_, i) => `m${i} IS NOT NULL`).join(" OR ")}`;
  return {
    sql,
    columns: [
      ...groups.map((g) => ({ name: g.name, kind: "group" as const, type: g.type, table: g.table.name })),
      ...measures.map((m, i) => ({ name: m.name, kind: "measure" as const, type: values[i].ty === "blank" ? ("number" as const) : (values[i].ty as "number" | "text" | "boolean") })),
    ],
  };
}

function summarizeNode(dax: string): Node {
  const text = dax.trim();
  if (/^EVALUATE\b/i.test(text) || /^DEFINE\b/i.test(text)) {
    const q = parseQuery(text);
    if (q.defines.length) refuse("DEFINE in the query");
    if (q.statements.length !== 1) refuse("more than one EVALUATE");
    if (q.statements[0].orderBy.length || q.statements[0].startAt.length) refuse("ORDER BY / START AT (the rows come back in no order)");
    return q.statements[0].expr;
  }
  return parseExpression(text);
}

/** A formula with no grouping, as one value (SemanticModel.scalar). */
export function lowerScalar(model: Model, loaded: ModelInEngine, expression: string): LoweredQuery {
  return lowerSummarizeColumns(model, loaded, { t: "call", name: "SUMMARIZECOLUMNS", args: [{ t: "str", v: "value" }, parseExpression(expression)] });
}

/** Runs a lowered query and gives its rows as the evaluator's cells (BLANK as null). */
export async function runLowered(engine: SqlRunner, lowered: LoweredQuery): Promise<Cell[][]> {
  const result = await engine.query(lowered.sql);
  return result.rows.map((row) =>
    row.map((v) => {
      if (v === null || v === undefined) return null;
      if (typeof v === "bigint") return Number(v);
      if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
      return String(v);
    }),
  );
}
