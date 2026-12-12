// A widget's numbers worked out by the data engine (DuckDB) instead of from rows held in the page: the same branches as computeChartRows in
// chartData.ts, written as SQL over the dashboard's copy of the table (engineTable.ts), with what comes back turned into the chart data exactly as
// the JavaScript turns its groups into it. A table too big to hold in the page is drawn this way. Anything the SQL does not do the same way is
// refused with the reason (sqlParts.ts), and the widget says why it cannot be drawn instead of drawing a number that could be wrong.
//
// Each query is asked for through `rows(sql)`: undefined means it has not run yet (the dashboard runs it and draws again), so this file stays
// synchronous like the rest of the chart computation. Proof that it gives the JavaScript's numbers: __tests__/live/dashboardEngine.live.test.ts.
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { toNumber } from "@/lib/formula/values";
import { columnFromDuckType, formulaToSql, trimText, type SqlColumn } from "@/lib/formula/sql";
import { calculatedFieldColumnId, compileMeasures, type CalculatedField, type ExprNode, type FormulaConstants } from "@/lib/formula/engine";
import type { AggFn, DashboardWidget, Field, FilterCondition } from "../types";
import type { WidgetChartResult } from "../chartData";
import { ROWS_FIELD_ID } from "../aggFns";
import { applyTopNFilters } from "../filterEngine";
import { aggregateSql, Cell, conditionSql, nameOf, Refusal, refuse, type CellKind } from "./sqlParts";

/** A table as the engine holds it for the dashboard. */
export interface EngineTable {
  /** What to read it FROM. */
  from: string;
  /** The SQL of a column that numbers the rows in the table's own order. */
  order: string;
  /** The kind of each column (sqlParts.ts CellKind), by name. */
  kinds: Readonly<Record<string, CellKind>>;
  /** The DuckDB type of each column as the table holds it (after the dashboard's casts), by name: what a formula over it is translated for. */
  types: Readonly<Record<string, string>>;
  /** The columns that are dates held as the page holds them, as a number of milliseconds since 1970 (an integer column; filters on days read it as dayNumber() does). A formula
   *  that reads one is not translated (the page's date functions read such a number their own way), so the page works that calculated field out. */
  dates?: Readonly<Record<string, true>>;
}

/** The rows a query gave, or undefined while it has not run. Throws EngineQueryFailed when it failed. */
export type RowsOf = (sql: string) => unknown[][] | undefined;

export class EngineQueryFailed extends Error {}

/** What the dashboard hands the chart computation: its tables in the engine and the answers to the queries asked of it. */
export interface DashboardEngineView {
  /** The table of a dataset: undefined while it is being read into the engine, null when the engine does not hold it, `{ refused }` when it must not be read there. */
  tableFor(datasetId: string): EngineTable | null | undefined | { refused: string };
  rows: RowsOf;
}

export type EngineOutcome = { ok: true; result: WidgetChartResult } | { ok: false; reason: string };

/** More categories than this are more than a chart can show (and more than the page should hold): the chart says so instead. */
export const ENGINE_MAX_GROUPS = 50_000;

/** What computeChartRows has worked out about the widget before it reads any data. */
export interface EngineChartInput {
  /** The widget with its parameter-bound fields resolved. */
  widget: DashboardWidget;
  table: EngineTable;
  /** Every condition on the widget, the drill-down's included. */
  conditions: FilterCondition[];
  /** The widget's conditions without the drill-down's (a count plot keeps its top N by these). */
  widgetConditions: FilterCondition[];
  groupByField?: string;
  /** The key of each value in the chart's data, in order. */
  measureFields: string[];
  /** The value fields themselves (Rows, then Columns), for a correlation matrix, which correlates fields. */
  valueFields: { id: string; name: string }[];
  columnOf: (key: string) => string;
  aggFor: (key: string) => AggFn;
  /** Values that are not summarized ("Don't summarize"). */
  rawKeys: string[];
  isAdditive: (key: string) => boolean;
  /** The dataset's calculated fields (columns and measures), in their order, and the parameters a formula can name. */
  calculated: readonly CalculatedField[];
  constants: FormulaConstants;
  /** Whether a field id is a formula measure (a summary of rows, worked out per bar). */
  isFormulaMeasure: (id: string) => boolean;
  /** The chart draws one number with no category (card, KPI, gauge). */
  noDimension: boolean;
  /** The chart draws a mark per row when it has no category (scatter, histogram, ...). */
  rowLevel: boolean;
  /** The chart sizes its marks (and merges them by Color, Shape, Detail and Play axis). */
  sizeChart: boolean;
  /** The chart lists rows (table, matrix, highlight table). */
  listing: boolean;
  /** How many Color values become series. */
  colorLimit: number;
  /** How many marks a chart of rows draws. */
  sampleSize: number;
  now: Date;
  rows: RowsOf;
}

const C = "__dlway_c";
const K = "__dlway_k";
const O = "__dlway_o";
const R = "__dlway_r";
const V = "__dlway_v";
const id = quoteIdent;

class Pending extends Error {}

/** The table as the dashboard's queries read it: its columns, each parameter as a column (where the table has no column of that name), and each calculated field as a
 *  column worked out in SQL (lib/formula/sql.ts), in their order, as augmentRecordsWithCalculatedFields adds them to the rows; every row numbered in the table's order. */
interface Base {
  /** A FROM item: the table with the columns added. It stands in the SQL as a mark that `resolveBase` replaces, with only the calculated columns the query reads. */
  from: string;
  /** The table numbered, with the parameters as columns (what the calculated columns are added onto). */
  head: string;
  /** Each calculated field that translates, in order: the SQL of its column. */
  steps: { columnId: string; name: string; sql: string; replaces: boolean }[];
  kinds: Record<string, CellKind>;
  /** The columns that are dates held as milliseconds (EngineTable.dates), less any a calculated field replaces. */
  dates: Record<string, true>;
  /** What a formula reads each column as. */
  columns: Record<string, SqlColumn>;
  /** A calculated field the database does not work out the same way, with why. */
  refused: Map<string, string>;
  /** The formula measures by the id a visual's field carries, and every measure and parameter by name (for one measure to read another). */
  measures: Map<string, { name: string; expression: string }>;
  byName: ReadonlyMap<string, ExprNode>;
  /** Text columns a calculated column needs to hold only ASCII to be read the same way (checked by one query before it is used). */
  ascii: Map<string, string[]>;
}

const RN = "__dlway_rn";
const bases = new Map<string, Base>();

function baseOf(table: EngineTable, calculated: readonly CalculatedField[], constants: FormulaConstants): Base {
  const key = JSON.stringify([table.from, calculated.map((cf) => [cf.id, cf.name, cf.expression, cf.resultType]), constants]);
  const known = bases.get(key);
  if (known) return known;
  const kinds: Record<string, CellKind> = { ...table.kinds };
  const dates: Record<string, true> = { ...table.dates };
  const columns: Record<string, SqlColumn> = {};
  for (const [name, type] of Object.entries(table.types)) {
    if (dates[name]) continue;
    const column = columnFromDuckType(type);
    if (column) columns[name] = column;
  }
  const added: string[] = [];
  // a parameter reads like a column that is the same on every row; a column of the same name wins
  for (const [name, value] of Object.entries(constants)) {
    if (name in kinds) continue;
    if (typeof value === "number") {
      added.push(`${Number.isFinite(value) ? `CAST(${quoteLiteral(String(value))} AS DOUBLE)` : "CAST(NULL AS DOUBLE)"} AS ${id(name)}`);
      kinds[name] = "number";
      columns[name] = { kind: "number", floating: true };
    } else {
      added.push(`${quoteLiteral(value)} AS ${id(name)}`);
      kinds[name] = "text";
      columns[name] = { kind: "text" };
    }
  }
  const head = `(SELECT *, ${table.order} AS ${id(O)}, ${table.order} + 1 AS ${id(RN)}${added.map((a) => `, ${a}`).join("")} FROM ${table.from})`;
  const steps: Base["steps"] = [];
  const refused = new Map<string, string>();
  const ascii = new Map<string, string[]>();
  for (const cf of calculated) {
    const columnId = calculatedFieldColumnId(cf.id);
    const out = formulaToSql(cf.expression, columns, { rowOrder: RN });
    if (!out.ok) {
      refused.set(columnId, out.reason);
      // a later formula that reads it by name is refused too (it has no such column)
      delete columns[cf.name];
      continue;
    }
    const kind: CellKind = out.type === "number" ? "number" : out.type === "text" ? "text" : "boolean";
    const column: SqlColumn = out.type === "number" ? { kind: "number", floating: true } : out.type === "text" ? { kind: "text" } : { kind: "boolean" };
    // its name too, as later formulas read it by name; a column of that name is replaced (the row's value is the formula's, as in the page)
    const replaces = cf.name in kinds && cf.name !== columnId;
    steps.push({ columnId, name: cf.name, sql: out.sql, replaces });
    kinds[columnId] = kind;
    kinds[cf.name] = kind;
    delete dates[cf.name];
    columns[columnId] = column;
    columns[cf.name] = column;
    if (out.asciiOnly.length > 0) ascii.set(columnId, out.asciiOnly);
  }
  const compiled = compileMeasures(calculated, constants);
  const measures = new Map([...compiled.byId].map(([mid, m]) => [mid, { name: m.name, expression: calculated.find((cf) => calculatedFieldColumnId(cf.id) === mid)?.expression ?? "" }]));
  const base: Base = { from: BASE_MARK, head, steps, kinds, dates, columns, refused, measures, byName: compiled.byName, ascii };
  if (bases.size > 50) bases.delete(bases.keys().next().value!);
  bases.set(key, base);
  return base;
}

/** Where the table with its calculated columns goes in a query, until the query is complete. */
const BASE_MARK = "/*__dlway_base__*/";

/** The query with the table put in where it is marked, carrying only the calculated columns the query reads (and those they read in turn). A column the query does not read
 *  is left out: DuckDB 1.5 still works out a column a query never reads when it is a window, and a measure's column is one over every row (`sum(...) OVER ()`). */
function resolveBase(base: Base, sql: string): string {
  if (!sql.includes(BASE_MARK)) return sql;
  let reads = sql.split(BASE_MARK).join(" ");
  const keep = base.steps.map(() => false);
  // a column reads only those before it, so the last are decided first
  for (let i = base.steps.length - 1; i >= 0; i--) {
    const step = base.steps[i];
    if (!reads.includes(id(step.columnId)) && !reads.includes(id(step.name))) continue;
    keep[i] = true;
    reads += ` ${step.sql}`;
  }
  let from = base.head;
  base.steps.forEach((step, i) => {
    if (!keep[i]) return;
    from = `(SELECT *${step.replaces ? ` REPLACE (${step.sql} AS ${id(step.name)})` : ""}, ${step.sql} AS ${id(step.columnId)}${step.replaces || step.name === step.columnId ? "" : `, ${step.sql} AS ${id(step.name)}`} FROM ${from})`;
  });
  return sql.split(BASE_MARK).join(`${from} AS ${id("__dlway_b")}`);
}

const tooMany = (field: string): string =>
  `${field} has more than ${ENGINE_MAX_GROUPS.toLocaleString("en-US")} values among these rows, more than a chart can show. Filter the rows, or put a field with fewer values here.`;

class EngineChart {
  private readonly base: Base;
  /** Columns whose ASCII check has passed, in this computation. */
  private readonly asciiChecked = new Set<string>();

  constructor(private readonly input: EngineChartInput) {
    this.base = baseOf(input.table, input.calculated, input.constants);
  }

  /** Text columns that must hold only ASCII for a translated formula to read them as the page does: one query says whether they do. */
  private needAscii(columns: readonly string[], what: string): void {
    const unchecked = [...new Set(columns)].filter((c) => !this.asciiChecked.has(c));
    if (unchecked.length === 0) return;
    const outsideAscii = quoteLiteral(String.raw`[^\x{0}-\x{7f}]`);
    const row = this.run(`SELECT ${unchecked.map((c) => `COALESCE(NOT bool_or(regexp_matches(${id(c)}, ${outsideAscii})), true)`).join(", ")} FROM ${this.base.from}`)[0] ?? [];
    unchecked.forEach((c, i) => {
      if (row[i] !== true) refuse(`${what} reads ${c}, which holds letters past ASCII (the database changes the case of some of them differently)`);
      this.asciiChecked.add(c);
    });
  }

  /** The cells a field reads, or null when the table has no such column. "Number of rows" is 1 on every row. */
  private cellOf = (field: string): Cell | null => {
    if (field === ROWS_FIELD_ID) return Cell.ones();
    const kind = this.base.kinds[field];
    if (!kind) return null;
    const ascii = this.base.ascii.get(field);
    if (ascii) this.needAscii(ascii, field);
    return Cell.of(field, kind, this.base.dates[field] === true);
  };

  private cell(field: string): Cell {
    const cell = this.cellOf(field);
    if (cell) return cell;
    const why = this.base.refused.get(field);
    return refuse(why ? `the calculated field ${field} (${why})` : `${field} is not a column of the table`);
  }

  /** A formula measure worked out on each group's rows (and only those that meet `where`), as evaluateMeasure works it out: a number, 0 when it gives none. */
  private measure(column: string, where?: string): string {
    const m = this.base.measures.get(column);
    if (!m) return refuse(`the measure ${column}`);
    const out = formulaToSql(m.expression, this.base.columns, { grouped: { measures: this.base.byName, allRows: this.base.from, where } });
    if (!out.ok) return refuse(`the measure ${m.name} (${out.reason})`);
    if (out.type === "text") return refuse(`the measure ${m.name}, which gives text`);
    this.needAscii(out.asciiOnly, m.name);
    return out.type === "boolean" ? `(CASE WHEN ${out.sql} THEN CAST(1 AS DOUBLE) ELSE CAST(0 AS DOUBLE) END)` : `COALESCE(${out.sql}, CAST(0 AS DOUBLE))`;
  }

  private where(conditions: FilterCondition[]): string {
    const tests = conditions.map((c) => conditionSql(c, this.cellOf, this.input.now)).filter((t) => t !== "true");
    return tests.length > 0 ? ` WHERE ${tests.join(" AND ")}` : "";
  }

  /** The rows a query gives, or Pending while it has not run. */
  private run(sql: string): unknown[][] {
    const rows = this.input.rows(resolveBase(this.base, sql));
    if (!rows) throw new Pending();
    return rows;
  }

  /** Asks for a query that will be needed, without waiting for it: it runs while the ones before it are answered. */
  private ask(sql: string): void {
    try {
      this.input.rows(resolveBase(this.base, sql));
    } catch {
      // a failure is reported where the answer is read
    }
  }

  /** The rows that pass, each with its place in the table as O. */
  private filtered(conditions: FilterCondition[] = this.input.conditions): string {
    return `SELECT * FROM ${this.base.from}${this.where(conditions)}`;
  }

  /** A value worked out over each group's rows: its calculation (Sum, Average, ...) of a column, or a formula measure. `where` narrows the rows a measure reads. */
  private agg(key: string, agg: AggFn = this.input.aggFor(key), where?: string): string {
    const column = this.input.columnOf(key);
    if (this.input.isFormulaMeasure(column)) return this.measure(column, where);
    return aggregateSql(agg, this.cell(column), id(O));
  }

  // ---- count plot ----------------------------------------------------------------------------------------------------------------------------

  countPlot(): WidgetChartResult {
    const { widget, groupByField } = this.input;
    if (!groupByField) return { chartData: [], measureKeys: [], hasConfig: false };
    const split = widget.shelves.color[0];
    const splitField = split?.type === "dimension" ? split.id : undefined;
    // the label countByCategory counts by: the text trimmed, "(missing)" when nothing is left
    const label = (field: string): string => {
      const cell = this.cell(field);
      if (cell.kind !== "text" && cell.kind !== "dateText") return cell.key();
      const trimmed = trimText(`COALESCE(${cell.col}, '')`);
      return `(CASE WHEN ${trimmed} = '' THEN '(missing)' ELSE ${trimmed} END)`;
    };
    const labelOf = (v: unknown): string => {
      const text = nameOf(v).trim();
      return text === "" ? "(missing)" : text;
    };
    // ranked by count, a tie kept in the order the table first has them (the stable sort of countByCategory)
    const f = `f AS (SELECT ${label(groupByField)} AS ${id(C)}, ${splitField ? label(splitField) : "NULL"} AS ${id(K)}, ${id(O)} FROM (${this.filtered()}))`;
    const cats = `cats AS (SELECT ${id(C)}, COUNT(*) AS n, MIN(${id(O)}) AS o FROM f GROUP BY ${id(C)} ORDER BY n DESC, o LIMIT 200)`;
    if (!splitField) {
      const rows = this.run(`WITH ${f}, ${cats} SELECT ${id(C)}, n FROM cats ORDER BY n DESC, o`);
      const chartData = rows.map((r) => ({ name: labelOf(r[0]), Count: Number(r[1]) }));
      return { chartData: applyTopNFilters(chartData, this.input.widgetConditions), measureKeys: ["Count"], hasConfig: true };
    }
    const splits = `splits AS (SELECT ${id(K)}, COUNT(*) AS n, MIN(${id(O)}) AS o FROM f GROUP BY ${id(K)} ORDER BY n DESC, o LIMIT 10)`;
    const categories = this.run(`WITH ${f}, ${cats} SELECT ${id(C)} FROM cats ORDER BY n DESC, o`).map((r) => labelOf(r[0]));
    const topSplits = this.run(`WITH ${f}, ${splits} SELECT ${id(K)} FROM splits ORDER BY n DESC, o`).map((r) => labelOf(r[0]));
    const pairs = this.run(
      `WITH ${f}, ${cats}, ${splits} SELECT f.${id(C)}, f.${id(K)}, COUNT(*) AS n FROM f JOIN cats ON f.${id(C)} IS NOT DISTINCT FROM cats.${id(C)} JOIN splits ON f.${id(K)} IS NOT DISTINCT FROM splits.${id(K)} GROUP BY f.${id(C)}, f.${id(K)}`,
    );
    const cells = new Map<string, Map<string, number>>();
    for (const r of pairs) {
      const perSplit = cells.get(labelOf(r[0])) ?? new Map<string, number>();
      perSplit.set(labelOf(r[1]), Number(r[2]));
      cells.set(labelOf(r[0]), perSplit);
    }
    const chartData = categories.map((name) => ({ name, ...Object.fromEntries(topSplits.map((s) => [s, cells.get(name)?.get(s) ?? 0])) }));
    return { chartData: applyTopNFilters(chartData, this.input.widgetConditions), measureKeys: topSplits, hasConfig: true };
  }

  // ---- everything else -----------------------------------------------------------------------------------------------------------------------

  chart(): WidgetChartResult {
    const { widget, groupByField, measureFields, noDimension, rowLevel } = this.input;
    if (widget.chartType === "heatmap" && !groupByField && widget.shelves.color.length === 0 && this.input.valueFields.length >= 2) return this.correlation();
    if (widget.marks.scientific) refuse("a scientific chart, which draws every row");
    if (!groupByField) {
      if (noDimension) return this.total();
      if (!rowLevel) return { chartData: [], measureKeys: measureFields, hasConfig: false };
      return this.marks();
    }
    const colorField = widget.chartType === "boxplot" || widget.chartType === "violin" ? undefined : widget.shelves.color[0]?.id;
    return colorField ? this.pivot(groupByField, colorField) : this.grouped(groupByField);
  }

  /** A heatmap of values only: how strongly each pair of fields moves together, Pearson's r over the rows where both have a number, worked out in two passes (the
   *  means, then the spread about them) as correlationMatrix (lib/formula/correlation.ts) does. */
  private correlation(): WidgetChartResult {
    const { valueFields, measureFields } = this.input;
    const nameOf = (fid: string) => valueFields.find((f) => f.id === fid)?.name ?? fid;
    const columns = [...new Set(valueFields.map((f) => f.id))];
    const candidates = columns.filter((fid) => fid !== ROWS_FIELD_ID && !this.input.isFormulaMeasure(fid));
    const x = (i: number) => id(`__dlway_x${i}`);
    const values = `v AS (SELECT ${candidates.length > 0 ? candidates.map((fid, i) => `${this.cell(fid).number()} AS ${x(i)}`).join(", ") : "1 AS one"} FROM (${this.filtered()}))`;
    const counted = candidates.length > 0 ? this.run(`WITH ${values} SELECT ${candidates.map((_, i) => `COUNT(${x(i)}), COUNT(DISTINCT ${x(i)} + CAST(0 AS DOUBLE))`).join(", ")} FROM v`)[0] : [];
    const usable: string[] = [];
    const skipped: { field: string; reason: "not-numeric" | "constant" }[] = [];
    const at = new Map<string, number>();
    candidates.forEach((fid, i) => {
      const count = Number(counted[2 * i]);
      const distinct = Number(counted[2 * i + 1]);
      if (count < 3) skipped.push({ field: fid, reason: "not-numeric" });
      else if (distinct < 2) skipped.push({ field: fid, reason: "constant" });
      else {
        usable.push(fid);
        at.set(fid, i);
      }
    });
    const left: string[] = [
      ...columns.filter((fid) => fid === ROWS_FIELD_ID).map(() => "Number of rows is the same on every row"),
      ...columns.filter((fid) => this.input.isFormulaMeasure(fid)).map((fid) => `${nameOf(fid)} is a measure, which summarises rows`),
      ...skipped.map((sk) => `${nameOf(sk.field)} ${sk.reason === "constant" ? "never changes" : "is not a number"}`),
    ];
    const note = left.length > 0 ? `Left out: ${left.join("; ")}.` : undefined;
    if (usable.length < 2) return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `A correlation matrix needs at least two numeric fields that change.${note ? ` ${note}` : ""}` };
    const pairs: [number, number][] = [];
    for (let i = 0; i < usable.length; i++) for (let j = i; j < usable.length; j++) pairs.push([i, j]);
    const both = ([i, j]: [number, number]) => `${x(at.get(usable[i])!)} IS NOT NULL AND ${x(at.get(usable[j])!)} IS NOT NULL`;
    const means = `m AS (SELECT ${pairs.map((p, k) => `COUNT(*) FILTER (WHERE ${both(p)}) AS c${k}, AVG(${x(at.get(usable[p[0]])!)}) FILTER (WHERE ${both(p)}) AS a${k}, AVG(${x(at.get(usable[p[1]])!)}) FILTER (WHERE ${both(p)}) AS b${k}`).join(", ")} FROM v)`;
    const spread = pairs.map((p, k) => {
      const a = `(${x(at.get(usable[p[0]])!)} - m.a${k})`;
      const b = `(${x(at.get(usable[p[1]])!)} - m.b${k})`;
      return `first(m.c${k}), SUM(${a} * ${b}) FILTER (WHERE ${both(p)}), SUM(${a} * ${a}) FILTER (WHERE ${both(p)}), SUM(${b} * ${b}) FILTER (WHERE ${both(p)})`;
    });
    const out = this.run(`WITH ${values}, ${means} SELECT ${spread.join(", ")} FROM v CROSS JOIN m`)[0] ?? [];
    const r: (number | null)[][] = usable.map(() => usable.map(() => null));
    pairs.forEach(([i, j], k) => {
      const count = Number(out[4 * k]);
      if (count < 3) return;
      const denominator = Math.sqrt(Number(out[4 * k + 2]) * Number(out[4 * k + 3]));
      if (!(denominator > 0) || !Number.isFinite(denominator)) return;
      r[i][j] = r[j][i] = Math.max(-1, Math.min(1, Number(out[4 * k + 1]) / denominator));
    });
    const chartData = usable.map((fid, i) => ({ name: nameOf(fid), ...Object.fromEntries(usable.map((other, j) => [other, r[i][j] ?? Number.NaN])) }));
    return { chartData, measureKeys: usable, hasConfig: true, matrix: { kind: "correlation", note } };
  }

  /** card, KPI, gauge: one number per value over every row that passes. */
  private total(): WidgetChartResult {
    const { measureFields } = this.input;
    const rows = this.run(`SELECT ${measureFields.map((m) => this.agg(m)).join(", ")} FROM (${this.filtered()})`);
    const vals: Record<string, number> = {};
    measureFields.forEach((m, i) => {
      vals[m] = Number(rows[0]?.[i] ?? 0);
    });
    return { chartData: [{ name: "Total", ...vals }], measureKeys: measureFields, hasConfig: true };
  }

  /** A chart of marks with no category: merged by the dimensions on Color, Shape, Detail and Play axis when it sizes its marks, else one mark per row. */
  private marks(): WidgetChartResult {
    const { widget, measureFields, rawKeys, sizeChart, sampleSize } = this.input;
    const sizeField = widget.shelves.size[0];
    const colorField = widget.shelves.color[0];
    const shapeField = widget.shelves.shape[0];
    const detailField = widget.shelves.detail[0];
    const tooltipFields = widget.shelves.tooltip;
    const playAxisField = widget.shelves.playAxis[0];
    const lod = new Map<string, Field>();
    [colorField, shapeField, detailField, playAxisField].forEach((f) => {
      if (f && f.type === "dimension") lod.set(f.id, f);
    });
    const lodFields = [...lod.values()];

    if (sizeChart && lodFields.length > 0 && rawKeys.length === 0) {
      // Each value's cells go to a list of its own, by key; two that put their cells in one list (the same column as a value and as the size, say) are counted twice by the
      // JavaScript, which the database does not repeat.
      const pushes = new Map<string, number>();
      const push = (key: string) => pushes.set(key, (pushes.get(key) ?? 0) + 1);
      measureFields.forEach(push);
      if (sizeField) push(sizeField.id);
      tooltipFields.filter((f) => f.type === "measure").forEach((f) => push(f.id));
      if ([...pushes.values()].some((n) => n > 1)) refuse("a column that is both a value and the size or a tooltip");
      type Out = { key: string; kind: "agg" | "lod" | "first"; sql?: string };
      const outs: Out[] = [];
      measureFields.forEach((m) => outs.push({ key: m, kind: "agg", sql: this.agg(m) }));
      if (sizeField) outs.push({ key: sizeField.id, kind: "agg", sql: this.agg(sizeField.id, sizeField.agg ?? "sum") });
      lodFields.forEach((f) => outs.push({ key: f.id, kind: "lod" }));
      tooltipFields.forEach((f) =>
        outs.push(f.type === "measure" ? { key: f.id, kind: "agg", sql: this.agg(f.id, f.agg ?? "sum") } : { key: f.id, kind: "first", sql: `first(${this.cell(f.id).col} ORDER BY ${id(O)})` }),
      );
      const selected = outs.filter((o) => o.kind !== "lod");
      const keyCols = lodFields.map((f, i) => `${this.cell(f.id).key()} AS ${id(`${K}${i}`)}`);
      const groupCols = lodFields.map((_, i) => id(`${K}${i}`));
      const rows = this.run(
        `SELECT ${groupCols.join(", ")}, MIN(${id(O)}) AS o${selected.map((o) => `, ${o.sql}`).join("")} FROM (SELECT *, ${keyCols.join(", ")} FROM (${this.filtered()})) GROUP BY ${groupCols.join(", ")} ORDER BY o LIMIT ${sampleSize}`,
      );
      const chartData = rows.map((r) => {
        const keyParts: Record<string, string> = {};
        lodFields.forEach((f, i) => {
          keyParts[f.id] = nameOf(r[i]);
        });
        const vals: Record<string, number | string> = {};
        let at = lodFields.length + 1;
        for (const o of outs) {
          if (o.kind === "lod") vals[o.key] = keyParts[o.key];
          else if (o.kind === "agg") vals[o.key] = Number(r[at++]);
          else vals[o.key] = nameOf(r[at++]);
        }
        const name = detailField
          ? keyParts[detailField.id]
          : colorField && colorField.type === "dimension"
            ? keyParts[colorField.id]
            : lodFields.filter((f) => f.id !== playAxisField?.id).map((f) => keyParts[f.id]).join(" / ") || keyParts[playAxisField?.id ?? ""];
        return { name, ...vals };
      });
      return { chartData, measureKeys: measureFields, hasConfig: true };
    }

    // one mark per row: the first rows that pass, read as the JavaScript reads them ("Number of rows" is no column of a row, so it reads as nothing)
    const extraFieldIds = Array.from(new Set([sizeField?.id, colorField?.id, shapeField?.id, detailField?.id, ...tooltipFields.map((f) => f.id)].filter(Boolean) as string[]));
    const wanted = [...new Set([...measureFields, ...extraFieldIds])].filter((f) => f !== ROWS_FIELD_ID);
    for (const f of wanted) this.cell(f);
    const rows = this.run(`SELECT ${wanted.length > 0 ? wanted.map((f) => id(f)).join(", ") : "1"} FROM (${this.filtered()}) ORDER BY ${id(O)} LIMIT ${sampleSize}`);
    const chartData = rows.map((r, i) => {
      const row = Object.fromEntries(wanted.map((f, j) => [f, r[j]])) as Record<string, unknown>;
      const vals: Record<string, number | string> = {};
      measureFields.forEach((m) => {
        vals[m] = Number(row[m]) || 0;
      });
      extraFieldIds.forEach((f) => {
        if (f === sizeField?.id) {
          vals[f] = Number(row[f]) || 0;
          return;
        }
        const raw = row[f];
        vals[f] = typeof raw === "number" ? raw : String(raw ?? "");
      });
      const name = detailField ? String(row[detailField.id] ?? `Row ${i + 1}`) : `Row ${i + 1}`;
      return { name, ...vals };
    });
    return { chartData, measureKeys: measureFields, hasConfig: true };
  }

  private keepEmptyCells(): boolean {
    const { widget } = this.input;
    return widget.chartType === "line" && !!widget.marks.missingValues && widget.marks.missingValues !== "zero";
  }

  /** A second dimension on Color, pivoted into series: the first value split by it, the Color values with the largest totals kept. */
  private pivot(groupByField: string, colorField: string): WidgetChartResult {
    const { measureFields, rawKeys, conditions, colorLimit, widget, columnOf } = this.input;
    const measureField = measureFields[0];
    if (rawKeys.includes(measureField)) {
      return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: `${measureField} is not summarized, and splitting by Color needs one number for each piece. Pick a calculation for it (Sum, Average, ...) or take the Color field off.` };
    }
    const keepEmpty = this.keepEmptyCells();
    const agg = this.input.aggFor(measureField);
    const isMeasure = this.input.isFormulaMeasure(columnOf(measureField));
    const cell = isMeasure ? null : this.cell(columnOf(measureField));
    // The Color values with the largest totals, a tie kept in the order the table first has them (the stable sort of the JavaScript); then each category's number for each
    // of them, worked out over the category's rows of that colour only (the cells of other colours read as nothing, which every calculation leaves out).
    const f = `f AS (SELECT *, ${this.cell(groupByField).key()} AS ${id(C)}, ${this.cell(colorField).key()} AS ${id(K)} FROM (${this.filtered()}))`;
    const top = `top AS (SELECT ${id(K)}, ${this.agg(measureField)} AS v, MIN(${id(O)}) AS o FROM f GROUP BY ${id(K)} ORDER BY v DESC, o LIMIT ${colorLimit})`;
    const colors = this.run(`WITH ${f}, ${top} SELECT ${id(K)}, v FROM top ORDER BY v DESC, o`);
    const ranked = `ranked AS (SELECT ${id(K)}, CAST(row_number() OVER (ORDER BY v DESC, o) - 1 AS INTEGER) AS ${id(R)} FROM top)`;
    const g = `g AS (SELECT f.*, ranked.${id(R)} FROM f LEFT JOIN ranked ON f.${id(K)} IS NOT DISTINCT FROM ranked.${id(K)})`;
    const perColor = colors.flatMap((_, i) => {
      // a measure reads the colour's rows of the group; a column's cells of other colours read as nothing
      const value = cell ? aggregateSql(agg, new Cell(`(CASE WHEN ${id(R)} = ${i} THEN ${cell.col} END)`, cell.kind), id(O)) : this.agg(measureField, agg, `${id(R)} = ${i}`);
      return [value, `COUNT(*) FILTER (WHERE ${id(R)} = ${i})`];
    });
    const rows = this.run(`WITH ${f}, ${top}, ${ranked}, ${g} SELECT ${id(C)}, MIN(${id(O)}) AS o${perColor.map((s) => `, ${s}`).join("")} FROM g GROUP BY ${id(C)} ORDER BY o LIMIT ${ENGINE_MAX_GROUPS + 1}`);
    if (rows.length > ENGINE_MAX_GROUPS) return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: tooMany(groupByField) };
    const topColorKeys = colors.map((r) => nameOf(r[0]));
    const chartData = rows.map((r) => {
      const row: Record<string, number> = {};
      topColorKeys.forEach((k, i) => {
        const value = r[2 + 2 * i];
        const count = Number(r[3 + 2 * i]);
        row[k] = count === 0 && keepEmpty ? (null as unknown as number) : Number(value);
      });
      return { name: nameOf(r[0]), ...row };
    });
    const totals = widget.chartType === "matrix" ? { values: Object.fromEntries(colors.map((r) => [nameOf(r[0]), Number(r[1])])), additive: this.input.isAdditive(measureField) } : undefined;
    return { chartData: applyTopNFilters(chartData, conditions), measureKeys: topColorKeys, hasConfig: true, totals };
  }

  /** One row per category (and per value of each value that is not summarized), the values worked out over its rows. */
  private grouped(groupByField: string): WidgetChartResult {
    const { measureFields, rawKeys, conditions, listing, sampleSize, widget, columnOf } = this.input;
    const keepEmpty = this.keepEmptyCells();
    const rawCols = rawKeys.map((m, i) => ({ m, cell: this.cell(columnOf(m)), alias: `${K}${i}` }));
    const summarized = measureFields.filter((m) => !rawKeys.includes(m));
    const inner = `SELECT *, ${this.cell(groupByField).key()} AS ${id(C)}${rawCols.map((r) => `, ${r.cell.key()} AS ${id(r.alias)}`).join("")} FROM (${this.filtered()})`;
    const groupCols = [id(C), ...rawCols.map((r) => id(r.alias))];
    const selects = [
      ...summarized.map((m) => this.agg(m)),
      // a measure is never left empty (chartData.ts)
      ...(keepEmpty ? summarized.map((m) => (this.input.isFormulaMeasure(columnOf(m)) ? "false" : `bool_and(${this.cell(columnOf(m)).empty()})`)) : []),
      ...rawCols.map((r) => `first(${r.cell.col} ORDER BY ${id(O)})`),
    ];
    const head = (extra = "") => `SELECT ${groupCols.join(", ")}, MIN(${id(O)}) AS o${selects.map((s) => `, ${s}`).join("")}${extra} FROM (${inner}) GROUP BY ${groupCols.join(", ")}`;
    // A matrix's totals do not depend on its rows: asked for now, with them, rather than once the rows have come back.
    const totalsSql = widget.chartType === "matrix" && summarized.length > 0 ? `SELECT ${summarized.map((m) => this.agg(m)).join(", ")} FROM (${this.filtered()})` : null;
    if (totalsSql) this.ask(totalsSql);
    let rows = this.run(`${head()} ORDER BY o LIMIT ${rawKeys.length > 0 ? sampleSize : ENGINE_MAX_GROUPS + 1}`);
    if (rawKeys.length === 0 && rows.length > ENGINE_MAX_GROUPS) {
      // Too many categories to bring to the page, but a Top N keeps only a few: the database ranks them as applyTopNFilters does (Number(value) || 0, a tie in the order the
      // table first has them), and only those come back.
      const topN = conditions.filter((c) => c.op === "top_n" && c.topN);
      const c = topN[0];
      const firstKey = Object.keys({ name: "", ...Object.fromEntries(measureFields.map((m) => [m, 0])) }).find((k) => k !== "name");
      const measure = c?.topNMeasure ?? firstKey ?? "";
      const n = Number(c?.topN);
      if (topN.length !== 1 || (c.topNTies ?? "data") !== "data" || c.topNOther || !summarized.includes(measure) || keepEmpty || !Number.isFinite(n) || n < 1) {
        return { chartData: [], measureKeys: measureFields, hasConfig: false, notice: tooMany(groupByField) };
      }
      const value = `(CASE WHEN isnan(CAST(${id(V)} AS DOUBLE)) THEN CAST(0 AS DOUBLE) ELSE CAST(${id(V)} AS DOUBLE) END)`;
      rows = this.run(`SELECT * EXCLUDE (${id(V)}) FROM (${head(`, ${this.agg(measure)} AS ${id(V)}`)}) ORDER BY ${value} ${c.topNDirection === "bottom" ? "ASC" : "DESC"}, o LIMIT ${Math.trunc(n)}`);
    }
    const oAt = groupCols.length;
    const aggAt = (i: number) => oAt + 1 + i;
    const emptyAt = (i: number) => oAt + 1 + summarized.length + i;
    const rawAt = (i: number) => oAt + 1 + summarized.length * (keepEmpty ? 2 : 1) + i;
    let chartData: { name: string; [key: string]: number | string }[] = rows.map((r) => {
      const row: Record<string, number> = {};
      measureFields.forEach((m) => {
        const raw = rawKeys.indexOf(m);
        if (raw >= 0) {
          row[m] = toNumber(r[rawAt(raw)]) ?? 0;
          return;
        }
        const i = summarized.indexOf(m);
        row[m] = keepEmpty && r[emptyAt(i)] === true ? (null as unknown as number) : Number(r[aggAt(i)]);
      });
      return { name: nameOf(r[0]), ...row };
    });
    if (rawKeys.length > 0 && !listing) {
      const seen = new Map<string, number>();
      for (const d of chartData) seen.set(d.name, (seen.get(d.name) ?? 0) + 1);
      chartData = chartData.map((d) => ((seen.get(d.name) ?? 0) > 1 ? { ...d, name: `${d.name} · ${rawKeys.map((m) => d[m]).join(", ")}` } : d));
    }
    let totals: WidgetChartResult["totals"];
    if (widget.chartType === "matrix") {
      const all = totalsSql ? this.run(totalsSql)[0] : [];
      totals = {
        values: Object.fromEntries(measureFields.map((m) => [m, rawKeys.includes(m) ? null : Number(all?.[summarized.indexOf(m)] ?? 0)])),
        additive: measureFields.every(this.input.isAdditive),
      };
    }
    return { chartData: applyTopNFilters(chartData, conditions), measureKeys: measureFields, hasConfig: true, totals };
  }
}

/** The chart data of a widget from the engine; refused with the reason when the SQL would not give the JavaScript's numbers. While a query has not run, a result with nothing to draw yet. */
export function engineChartRows(input: EngineChartInput, part: "countPlot" | "chart"): EngineOutcome {
  try {
    const chart = new EngineChart(input);
    return { ok: true, result: part === "countPlot" ? chart.countPlot() : chart.chart() };
  } catch (error) {
    if (error instanceof Pending) return { ok: true, result: { chartData: [], measureKeys: input.measureFields, hasConfig: false, pending: true } };
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    if (error instanceof EngineQueryFailed) return { ok: false, reason: `the data engine could not work it out (${error.message})` };
    throw error;
  }
}

/** The names a category field has over the whole table, in the order the table first has them (withEmptyCategories); null when the engine cannot say (no such column, or
 *  more names than a chart shows), undefined while the query has not run. */
export function engineCategoryNames(table: EngineTable, field: string, rows: RowsOf): string[] | null | undefined {
  const kind = table.kinds[field];
  if (!kind) return null;
  let result: unknown[][] | undefined;
  try {
    result = rows(`SELECT ${Cell.of(field, kind, table.dates?.[field] === true).key()} AS ${id(C)}, MIN(${table.order}) AS o FROM ${table.from} GROUP BY ${id(C)} ORDER BY o LIMIT ${ENGINE_MAX_GROUPS + 1}`);
  } catch (error) {
    if (error instanceof EngineQueryFailed) return null;
    throw error;
  }
  if (result && result.length > ENGINE_MAX_GROUPS) return null;
  return result?.map((r) => nameOf(r[0]));
}

const slicerRows = new WeakMap<unknown[][], Record<string, unknown>[]>();

/** The rows a slicer offers its values from, for a table in the engine: each value of the field once, the most common first (a tie in the order the table first has
 *  it), as getDistinctValues ranks them, so the slicer lists the values of the whole table and not of the rows the page keeps. In a hierarchy each value carries the
 *  value of `parentField` on its first row. null when the engine cannot say (a field it does not have, a filter it does not read the same way), undefined while the
 *  query has not run. */
export function engineSlicerRecords(table: EngineTable, field: string, parentField: string | undefined, conditions: FilterCondition[], now: Date, rows: RowsOf, limit = 500): Record<string, unknown>[] | null | undefined {
  const kind = table.kinds[field];
  if (!kind) return null;
  const cellOf = (f: string): Cell | null => (f === ROWS_FIELD_ID ? Cell.ones() : table.kinds[f] ? Cell.of(f, table.kinds[f], table.dates?.[f] === true) : null);
  let answer: unknown[][] | undefined;
  try {
    const tests = conditions.map((c) => conditionSql(c, cellOf, now)).filter((t) => t !== "true");
    const parent = parentField && table.kinds[parentField] ? `, first(${id(parentField)} ORDER BY ${table.order})` : "";
    answer = rows(
      `SELECT ${Cell.of(field, kind, table.dates?.[field] === true).key()} AS ${id(C)}, COUNT(*) AS n, MIN(${table.order}) AS o${parent} FROM ${table.from}${tests.length > 0 ? ` WHERE ${tests.join(" AND ")}` : ""} GROUP BY ${id(C)} ORDER BY n DESC, o LIMIT ${limit}`,
    );
  } catch (error) {
    if (error instanceof Refusal || error instanceof EngineQueryFailed) return null;
    throw error;
  }
  if (!answer) return undefined;
  let records = slicerRows.get(answer);
  if (!records) {
    const withParent = !!parentField && !!table.kinds[parentField];
    records = answer.map((r) => (withParent ? { [parentField!]: r[3], [field]: r[0] } : { [field]: r[0] }));
    slicerRows.set(answer, records);
  }
  return records;
}
