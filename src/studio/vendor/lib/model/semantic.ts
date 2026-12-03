// The semantic model as the rest of the app uses it: build it from a definition, run DAX against it (a formula, or a query with DEFINE / EVALUATE / ORDER BY), and run it as a member of a security role.

import type { Cell, MeasureDef, ModelDefinition, RoleDef } from "./types";
import { FilterCtx } from "./dax/context";
import { Interp, type Env } from "./dax/interp";
import { parseExpression, parseQuery } from "./dax/parser";
import { DaxError, Tbl, compareCells, type TCol } from "./dax/value";
import { Model, type MeasureRt, type ModelOptions } from "./model";
import { isoText } from "./dax/dates";
import { formatValue } from "./format";
import type { Node } from "./dax/ast";

export interface QueryColumn {
  name: string;
  table: string | null;
  type: TCol["type"];
}

export interface QueryResult {
  columns: QueryColumn[];
  rows: Cell[][];
  /** The rows as objects keyed by column name, dates written as ISO text. */
  objects(): Record<string, Cell>[];
}

function resultOf(t: Tbl): QueryResult {
  const columns = t.cols.map((c) => ({ name: c.name, table: c.table, type: c.type }));
  const rows = t.rows();
  return {
    columns,
    rows,
    objects: () => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c.name, c.type === "date" && typeof r[i] === "number" ? isoText(r[i] as number) : r[i]]))),
  };
}

/** A KPI's status for a value against its target: the ratio and 1 (good), 0 (so-so) or -1 (bad) from the two thresholds; for a measure where lower is better (costs, returns) the status turns around. */
export function kpiStatusOf(kpi: NonNullable<MeasureDef["kpi"]>, value: Cell, target: Cell): { ratio: number | null; status: -1 | 0 | 1 | null } {
  const ratio = typeof value === "number" && typeof target === "number" && target !== 0 ? value / target : null;
  if (ratio === null) return { ratio, status: null };
  const [bad, good] = kpi.thresholds ?? [0.75, 0.95];
  const score = ratio < bad ? -1 : ratio < good ? 0 : 1;
  return { ratio, status: (kpi.direction === "lower-better" ? -score : score) as -1 | 0 | 1 };
}

export interface Session {
  /** What USERPRINCIPALNAME() answers. */
  user?: string;
  /** Roles whose row filters apply (all of them: a row must pass every role's filter for its table). */
  roles?: string[];
}

export class SemanticModel {
  readonly model: Model;
  readonly interp: Interp;

  constructor(readonly def: ModelDefinition, options: ModelOptions = {}) {
    this.model = new Model(def, options);
    this.interp = new Interp(this.model);
  }

  /** Problems found building the model: a measure that does not parse, a calculated table that failed. */
  get diagnostics(): Model["diagnostics"] {
    return this.model.diagnostics;
  }

  /** The filter context a member of the given roles starts from: the roles' row filters on top of nothing else. */
  private sessionContext(session: Session): { ctx: FilterCtx; denied: Set<string> } {
    let ctx = new FilterCtx();
    const denied = new Set<string>();
    const roles = (session.roles ?? []).map((name) => {
      const role = (this.def.roles ?? []).find((r) => r.name.toLowerCase() === name.toLowerCase());
      if (!role) throw new DaxError(`There is no role "${name}" in the model.`);
      return role;
    });
    for (const role of roles) {
      for (const h of role.hidden ?? []) denied.add(h.toLowerCase());
      ctx = this.applyRole(ctx, role);
    }
    return { ctx, denied };
  }

  private applyRole(ctx: FilterCtx, role: RoleDef): FilterCtx {
    let out = ctx;
    for (const f of role.tableFilters) {
      const table = this.model.table(f.table);
      const expr = this.interp.parse(f.expression);
      const tbl = table.asTbl();
      const mask = new Uint8Array(table.n + 1);
      const base = this.interp.env();
      this.interp.forRows(tbl, base, (e, r) => {
        mask[r] = this.interp.bool(expr, e) ? 1 : 0;
      });
      // A role set to lift the restriction when its filter is true for every row (a "*" rule) leaves the table alone, so the rows that belong to none of its rows stay too.
      if (role.liftWhenAllRowsPass && table.n > 0 && mask.subarray(0, table.n).every((m) => m === 1)) continue;
      // The blank member passes only when the table is not restricted any other way; a role that filters a dimension hides orphan rows.
      mask[table.n] = 0;
      out = out.withSecurity(table.name, mask);
    }
    return out;
  }

  private run<T>(session: Session, fn: (env: Env) => T): T {
    const previousUser = this.model.options.user;
    const previousDenied = this.interp.denied;
    // The user is set first: a role's filter can read USERPRINCIPALNAME().
    if (session.user !== undefined) this.model.options.user = session.user;
    try {
      const { ctx, denied } = this.sessionContext(session);
      this.interp.denied = denied;
      return fn(this.interp.env(ctx));
    } finally {
      this.model.options.user = previousUser;
      this.interp.denied = previousDenied;
    }
  }

  /** A formula's value: `[Sales]`, `CALCULATE([Sales], Customer[region] = "East")`. A table of one cell is that cell. */
  scalar(formula: string, session: Session = {}): Cell {
    const node = this.interp.parse(formula);
    return this.run(session, (env) => this.interp.scalar(node, env));
  }

  /** A formula that gives a table. */
  table(formula: string, session: Session = {}): QueryResult {
    const node = this.interp.parse(formula);
    return this.run(session, (env) => resultOf(this.interp.tbl(node, env)));
  }

  /** A query: `DEFINE MEASURE …  EVALUATE … ORDER BY …`. One result for each EVALUATE. */
  query(source: string, session: Session = {}): QueryResult[] {
    const q = parseQuery(source);
    const measures: MeasureRt[] = [];
    for (const d of q.defines) {
      if (d.kind === "measure") measures.push({ def: { name: d.name, expression: d.source, table: d.table ?? undefined }, name: d.name, ast: d.expr });
      else if (d.kind !== "var") throw new DaxError(`DEFINE ${d.kind.toUpperCase()} is not supported in a query yet; define it in the model.`);
    }
    return this.interp.withDefinitions(measures, () =>
      this.run(session, (env0) => {
        let env = env0;
        for (const d of q.defines) if (d.kind === "var") env = { ...env, vars: { name: d.name, node: d.expr, env, state: 0, value: null, parent: env.vars } };
        return q.statements.map((st) => this.evaluateStatement(st.expr, st.orderBy, env));
      }),
    );
  }

  private evaluateStatement(expr: Node, orderBy: { expr: Node; desc: boolean }[], env: Env): QueryResult {
    let value = this.interp.eval(expr, env);
    if (!(value instanceof Tbl)) value = Tbl.fromRows([{ name: "Value", table: null, column: null, type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text" }], [[this.interp.toScalar(value)]]);
    let t: Tbl = value;
    if (orderBy.length) {
      const keys: Cell[][] = [];
      this.interp.forRows(t, env, (e) => keys.push(orderBy.map((o) => this.interp.scalar(o.expr, e))));
      const idx = Array.from({ length: t.n }, (_, i) => i).sort((p, q) => {
        for (let k = 0; k < orderBy.length; k++) {
          const c = compareCells(keys[p][k], keys[q][k]);
          if (c) return orderBy[k].desc ? -c : c;
        }
        return p - q;
      });
      t = t.pick(idx);
    }
    return resultOf(t);
  }

  /** One measure's value as text, with the measure's own format string (or its dynamic format expression). */
  formatted(measure: string, session: Session = {}): string {
    const m = this.model.measure(measure);
    if (!m) throw new DaxError(`There is no measure [${measure}].`);
    const value = this.scalar(`[${m.name}]`, session);
    const format = m.def.formatExpression ? String(this.scalar(m.def.formatExpression.replace(/\bSELF\b/g, `[${m.name}]`), session)) : (m.def.format ?? "");
    return formatValue(value as number | string | boolean | null, format);
  }

  /** The distinct values of a column in the order its "sort by column" gives (calendar order for month names), or ascending when it has none. */
  sortedValues(table: string, column: string): Cell[] {
    const col = this.model.column(table, column);
    const values = this.model.valuesOf(col);
    const by = col.def?.sortByColumn ? this.model.table(table).column(col.def.sortByColumn) : undefined;
    const keys = by ? this.model.valuesOf(by) : values;
    const seen = new Map<string, { value: Cell; key: Cell }>();
    values.forEach((v, i) => {
      const k = String(v);
      if (!seen.has(k)) seen.set(k, { value: v, key: keys[i] });
    });
    return [...seen.values()].sort((a, b) => compareCells(a.key, b.key)).map((x) => x.value);
  }

  /** One measure against its KPI target: the value, the target, their ratio and a status (1 good, 0 so-so, -1 bad). */
  kpi(measure: string, session: Session = {}): { value: Cell; target: Cell; ratio: number | null; status: -1 | 0 | 1 | null } {
    const m = this.model.measure(measure);
    if (!m?.def.kpi) throw new DaxError(`The measure [${measure}] has no KPI.`);
    const k = m.def.kpi;
    const value = this.scalar(`[${m.name}]`, session);
    const target = k.goalExpression ? this.scalar(k.goalExpression, session) : k.target ? this.scalar(`[${k.target}]`, session) : null;
    return { value, target, ...kpiStatusOf(k, value, target) };
  }

  /** What dropping a column on a visual's values well makes: the aggregation and the measure it is, or null when it makes nothing (a key, text, or a model that discourages implicit measures). */
  implicitMeasure(table: string, column: string): { aggregation: "sum" | "average" | "min" | "max" | "count" | "distinctCount"; expression: string; name: string } | null {
    if (this.def.discourageImplicitMeasures) return null;
    const col = this.model.column(table, column);
    const chosen = col.def?.summarizeBy;
    if (chosen === "none") return null;
    const looksLikeKey = col.def?.isKey || /(^|[_\s])(id|key|code|number|no)$/i.test(col.name);
    let aggregation = chosen;
    if (!aggregation) {
      if (col.type === "number" && !looksLikeKey) aggregation = "sum";
      else return null;
    }
    const fn = { sum: "SUM", average: "AVERAGE", min: "MIN", max: "MAX", count: "COUNT", distinctCount: "DISTINCTCOUNT" }[aggregation];
    const label = { sum: "Sum", average: "Average", min: "Min", max: "Max", count: "Count", distinctCount: "Count (Distinct)" }[aggregation];
    return { aggregation, expression: `${fn}(${table}[${column}])`, name: `${label} of ${column}` };
  }

  /** The tables a perspective shows (all of them when it is not defined). */
  perspectiveTables(name: string): string[] {
    const p = (this.def.perspectives ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!p) return this.def.tables.map((t) => t.name);
    return this.def.tables.map((t) => t.name).filter((t) => p.tables.some((x) => x.toLowerCase() === t.toLowerCase()));
  }

  /** A name in a culture the model has translations for; the name itself when there is none. */
  translate(key: string, culture: string): string {
    return this.def.translations?.[culture]?.[key] ?? key.replace(/^.*\[(.*)\]$/, "$1");
  }

  /** The columns and measures a field parameter's selected items stand for: `fieldParameter("Axis", ["Region"])`. */
  fieldParameter(name: string, labels: string[]): { columns: string[]; measures: string[] } {
    const p = (this.def.fieldParameters ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!p) throw new DaxError(`There is no field parameter "${name}".`);
    const out = { columns: [] as string[], measures: [] as string[] };
    for (const label of labels) {
      const item = p.items.find((i) => i.label.toLowerCase() === label.toLowerCase());
      if (!item) throw new DaxError(`The field parameter "${name}" has no item "${label}".`);
      const isMeasure = /^\s*\[[^\]]+\]\s*$/.test(item.field);
      (isMeasure ? out.measures : out.columns).push(item.field.trim());
    }
    return out;
  }

  /** A hierarchy as a tree read top-down: a row for every member at every level, each with the values of the measures (a parent's value is its own, not the sum of what is shown below). */
  hierarchyRows(name: string, measures: string[], options: { hideBlank?: boolean; depth?: number; session?: Session } = {}): { level: number; path: Cell[]; label: Cell; values: Record<string, Cell> }[] {
    const h = (this.def.hierarchies ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!h) throw new DaxError(`There is no hierarchy "${name}".`);
    const levels = h.levels.slice(0, options.depth ?? h.levels.length);
    const order = levels.map((c) => {
      const sorted = this.sortedValues(h.table, c);
      return new Map(sorted.map((v, i) => [String(v).toLowerCase(), i] as const));
    });
    const out: { level: number; path: Cell[]; label: Cell; values: Record<string, Cell> }[] = [];
    for (let k = 1; k <= levels.length; k++) {
      const cols = levels.slice(0, k).map((c) => `'${h.table}'[${c}]`).join(", ");
      const pairs = measures.map((mm, i) => `"m${i}", [${mm}]`).join(", ");
      const [result] = this.query(`EVALUATE SUMMARIZECOLUMNS(${cols}${measures.length ? ", " + pairs : ""})`, options.session);
      for (const r of result.rows) {
        const path = r.slice(0, k);
        if (options.hideBlank && path[k - 1] === null) continue;
        out.push({ level: k, path, label: path[k - 1], values: Object.fromEntries(measures.map((mm, i) => [mm, r[k + i]])) });
      }
    }
    const rank = (v: Cell, lvl: number): number => order[lvl].get(String(v).toLowerCase()) ?? -1;
    out.sort((a, b) => {
      for (let i = 0; i < Math.max(a.path.length, b.path.length); i++) {
        if (i >= a.path.length) return -1;
        if (i >= b.path.length) return 1;
        const d = rank(a.path[i], i) - rank(b.path[i], i);
        if (d) return d;
      }
      return 0;
    });
    return out;
  }

  /** Whether a formula reads (parses). The message when it does not. */
  check(formula: string): string | null {
    try {
      parseExpression(formula);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }
}
