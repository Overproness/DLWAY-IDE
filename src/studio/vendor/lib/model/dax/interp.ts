// The DAX interpreter. It runs a formula against a Model in an environment of:
//   - a filter context (which rows are visible, context.ts),
//   - row contexts (the row each iteration is on: a stack of frames),
//   - the VARs in scope, and a few notes that only some functions read (which columns the query groups by, which calculation item is being applied).
// The functions themselves live in ./functions; this file is the machinery they share.

import type { Cell, ColumnType } from "../types";
import { ColRt, Model, TableRt, type MeasureRt } from "../model";
import type { Node } from "./ast";
import { FilterCtx, maskOfIds } from "./context";
import { parseExpression } from "./parser";
import { DaxError, Tbl, cellsCompare, cellsEqual, compareCells, isTbl, norm, text, toBool, toNumber, tupleKey, type TCol, type Value } from "./value";
import { FUNCTIONS, TABLE_FUNCTIONS, MODIFIER_FUNCTIONS } from "./functions";
import { typeOfCells } from "./helpers";

export interface Frame {
  tbl: Tbl;
  i: number;
}

interface VarCell {
  name: string;
  node: Node;
  env: Env;
  state: 0 | 1 | 2;
  value: Value;
  parent: VarCell | null;
}

/** What the calculation groups are doing in this evaluation. */
export interface CalcState {
  /** Groups already applied: a measure read inside an item is not run through the same group again. */
  applied: ReadonlySet<string>;
  /** The measure SELECTEDMEASURE() stands for, and the groups still to be applied to it. */
  selected: { measure: MeasureRt; rest: { group: string; item: string }[] } | null;
}

export interface Env {
  ctx: FilterCtx;
  frames: Frame[];
  vars: VarCell | null;
  /** The columns the query groups by at this level (ISINSCOPE); null outside a query. */
  scope: ReadonlySet<string> | null;
  /** The filters outside the visual (ALLSELECTED goes back to these). */
  shadow: FilterCtx | null;
  calc: CalcState | null;
  /** The rows of the group GROUPBY is on (CURRENTGROUP()). */
  group: Tbl | null;
  depth: number;
}

export type Fn = (it: Interp, args: Node[], env: Env) => Value;

export class Interp {
  /** Measures a query defines for itself (DEFINE MEASURE). */
  private overlay = new Map<string, MeasureRt>();
  private astCache = new Map<string, Node>();
  /** Names a member of the current role is not allowed to see: "orders", "product[unit_cost]", "[cost]". Lower case. */
  denied: ReadonlySet<string> = new Set();

  constructor(readonly model: Model) {
    model.attach(this);
  }

  // ---- environments ----------------------------------------------------------------------------------------------------------------------

  env(ctx: FilterCtx = new FilterCtx()): Env {
    return { ctx, frames: [], vars: null, scope: null, shadow: null, calc: null, group: null, depth: 0 };
  }

  parse(source: string): Node {
    let node = this.astCache.get(source);
    if (!node) {
      node = parseExpression(source);
      if (this.astCache.size > 500) this.astCache.clear();
      this.astCache.set(source, node);
    }
    return node;
  }

  withDefinitions<T>(measures: MeasureRt[], run: () => T): T {
    const saved = this.overlay;
    this.overlay = new Map(saved);
    for (const m of measures) this.overlay.set(m.name.toLowerCase(), m);
    try {
      return run();
    } finally {
      this.overlay = saved;
    }
  }

  measureNamed(name: string): MeasureRt | undefined {
    if (this.denied.has(`[${name.toLowerCase()}]`)) throw new DaxError(`The measure [${name}] cannot be used: it is hidden from your role.`);
    return this.overlay.get(name.toLowerCase()) ?? this.model.measure(name);
  }

  /** Refuses a table or column a role has hidden. */
  private check(table: string, column?: string): void {
    if (this.denied.size === 0) return;
    if (this.denied.has(table.toLowerCase())) throw new DaxError(`The table "${table}" cannot be used: it is hidden from your role.`);
    if (column !== undefined && this.denied.has(`${table.toLowerCase()}[${column.toLowerCase()}]`)) throw new DaxError(`The column ${table}[${column}] cannot be used: it is hidden from your role.`);
  }

  // ---- entry points ----------------------------------------------------------------------------------------------------------------------

  scalarOf(source: string, ctx?: FilterCtx): Cell {
    return this.scalar(this.parse(source), this.env(ctx));
  }

  tableOf(source: string, ctx?: FilterCtx): Tbl {
    return this.tbl(this.parse(source), this.env(ctx));
  }

  /** The values of a calculated column: the formula run once for each row of the table, with that row as the row context. */
  calculatedColumn(table: TableRt, expr: Node): { cells: Cell[]; type: ColumnType } {
    const tbl = table.asTbl();
    const frame: Frame = { tbl, i: 0 };
    const env: Env = { ...this.env(), frames: [frame] };
    const cells: Cell[] = new Array(table.n);
    for (let i = 0; i < table.n; i++) {
      frame.i = i;
      cells[i] = this.scalar(expr, env);
    }
    return { cells, type: typeOfCells(cells) };
  }

  // ---- evaluating ------------------------------------------------------------------------------------------------------------------------

  eval(node: Node, env: Env): Value {
    switch (node.t) {
      case "num":
        return node.v;
      case "str":
        return node.v;
      case "bool":
        return node.v;
      case "empty":
        return null;
      case "col":
        return this.columnValue(node, env);
      case "ident":
        return this.identifier(node.name, env);
      case "unary": {
        if (node.op === "not") return !toBool(this.scalar(node.a, env));
        const v = this.num(node.a, env);
        return node.op === "-" ? -(v ?? 0) : (v ?? 0);
      }
      case "bin":
        return this.binary(node, env);
      case "in":
        return this.membership(node, env);
      case "ctor":
        return this.constructorTable(node.rows, env);
      case "let": {
        // Each VAR is worked out when it is first used, in the environment it was declared in (which holds the VARs before it).
        let scope = env.vars;
        for (const d of node.decls) scope = { name: d.name, node: d.value, env: { ...env, vars: scope }, state: 0, value: null, parent: scope };
        return this.eval(node.body, { ...env, vars: scope });
      }
      case "call":
        return this.call(node, env);
    }
  }

  private call(node: Extract<Node, { t: "call" }>, env: Env): Value {
    const fn = FUNCTIONS[node.name];
    if (!fn) throw new DaxError(`The function ${node.name} is not supported.`);
    if (env.depth > 400) throw new DaxError("The formula is nested too deeply (a circular reference between measures, probably).");
    return fn(this, node.args, env);
  }

  /** A value that has to be one cell: a table of one row and one column counts. */
  scalar(node: Node, env: Env): Cell {
    return this.toScalar(this.eval(node, env));
  }

  toScalar(v: Value): Cell {
    if (!isTbl(v)) return v;
    if (v.cols.length === 1 && v.n === 1) return v.get(0, 0);
    if (v.cols.length === 1 && v.n === 0) return null;
    throw new DaxError("A table of multiple values was supplied where a single value was expected.");
  }

  num(node: Node, env: Env): number | null {
    const v = this.scalar(node, env);
    if (v === null) return null;
    const n = toNumber(v);
    if (n === null) throw new DaxError(`The value "${text(v)}" cannot be converted to a number.`);
    return n;
  }

  str(node: Node, env: Env): string {
    return text(this.scalar(node, env));
  }

  bool(node: Node, env: Env): boolean {
    return toBool(this.scalar(node, env));
  }

  tbl(node: Node, env: Env): Tbl {
    const v = this.eval(node, env);
    if (!isTbl(v)) throw new DaxError(`A table was expected, but ${v === null ? "BLANK" : `"${text(v)}"`} was given.`);
    return v;
  }

  // ---- names -----------------------------------------------------------------------------------------------------------------------------

  private identifier(name: string, env: Env): Value {
    for (let v = env.vars; v; v = v.parent) {
      if (v.name.toLowerCase() === name.toLowerCase()) return this.varValue(v);
    }
    const table = this.model.findTable(name);
    if (table) {
      this.check(table.name);
      return table.asTbl(env.ctx.ids(this.model, table));
    }
    throw new DaxError(`The name "${name}" is not a table or a variable.`);
  }

  private varValue(v: VarCell): Value {
    if (v.state === 2) return v.value;
    if (v.state === 1) throw new DaxError(`The variable ${v.name} refers to itself.`);
    v.state = 1;
    try {
      v.value = this.eval(v.node, v.env);
    } finally {
      v.state = 0;
    }
    v.state = 2;
    return v.value;
  }

  /** A column or measure read as a value. */
  columnValue(node: Extract<Node, { t: "col" }>, env: Env): Cell {
    if (node.table === null) {
      const m = this.measureNamed(node.name);
      if (m) return this.measureValue(m, env);
      for (let f = env.frames.length - 1; f >= 0; f--) {
        const frame = env.frames[f];
        const idx = frame.tbl.indexOf(node.name);
        if (idx >= 0) return frame.tbl.get(frame.i, idx);
      }
      throw new DaxError(`Cannot find the name [${node.name}]: it is not a measure, and no row of a table that has it is being read.`);
    }
    for (let f = env.frames.length - 1; f >= 0; f--) {
      const frame = env.frames[f];
      const idx = frame.tbl.indexOf(node.name, node.table);
      if (idx >= 0) return frame.tbl.get(frame.i, idx);
    }
    const table = this.model.findTable(node.table);
    if (table && !table.column(node.name)) {
      const m = this.measureNamed(node.name);
      if (m) return this.measureValue(m, env);
    }
    if (!table) throw new DaxError(`The table "${node.table}" was not found in the model.`);
    if (!table.column(node.name)) throw new DaxError(`The column "${node.name}" was not found in the table "${table.name}".`);
    throw new DaxError(
      `A single value for column '${node.name}' in table '${table.name}' cannot be determined. This can happen when a measure formula refers to a column that contains many values without specifying an aggregation such as min, max, count, or sum to get a single result.`,
    );
  }

  /** The model column a column reference names (for SUM(Orders[qty]) and the like). */
  columnOf(node: Node): ColRt {
    if (node.t !== "col" || node.table === null) throw new DaxError("A column of a table (Table[Column]) was expected.");
    this.check(node.table, node.name);
    return this.model.column(node.table, node.name);
  }

  // ---- measures --------------------------------------------------------------------------------------------------------------------------

  measureValue(m: MeasureRt, env: Env): Cell {
    if (!m.ast) throw new DaxError(`The measure [${m.name}] has an error: ${m.error ?? "it could not be read"}`);
    const e = this.transition(env);
    return this.withCalculationGroups(m, e);
  }

  /** The measure's value with the calculation items selected in the context applied (the highest precedence outermost). */
  private withCalculationGroups(m: MeasureRt, env: Env): Cell {
    const rest = this.selectedItems(env);
    return this.applyItems(m, env, rest);
  }

  private selectedItems(env: Env): { group: string; item: string }[] {
    const groups = this.model.def.calculationGroups;
    if (!groups?.length) return [];
    const out: { group: string; item: string; precedence: number }[] = [];
    for (const g of groups) {
      if (env.calc?.applied.has(g.name.toLowerCase())) continue;
      const set = env.ctx.colFilter(g.name, g.column ?? g.name);
      if (!set || set.size !== 1) continue;
      const [only] = [...set];
      const item = g.items.find((i) => norm(i.name) === only);
      if (item) out.push({ group: g.name, item: item.name, precedence: g.precedence ?? 0 });
    }
    return out.sort((a, b) => b.precedence - a.precedence).map(({ group, item }) => ({ group, item }));
  }

  applyItems(m: MeasureRt, env: Env, items: { group: string; item: string }[]): Cell {
    if (items.length === 0) {
      const base: Env = { ...env, depth: env.depth + 1 };
      return this.scalar(m.ast as Node, base);
    }
    const [first, ...rest] = items;
    const group = (this.model.def.calculationGroups ?? []).find((g) => g.name === first.group);
    const item = group?.items.find((i) => i.name === first.item);
    if (!group || !item) return this.applyItems(m, env, rest);
    const applied = new Set(env.calc?.applied ?? []);
    applied.add(group.name.toLowerCase());
    const inner: Env = { ...env, depth: env.depth + 1, calc: { applied, selected: { measure: m, rest } } };
    return this.scalar(this.parse(item.expression), inner);
  }

  /** The row contexts become filters: a row of a model table filters the table to that row, a row of a computed table filters the columns it came from to its values. */
  transition(env: Env): Env {
    if (env.frames.length === 0) return env;
    let ctx = env.ctx;
    for (const f of env.frames) {
      const base = f.tbl.base;
      if (base) {
        const t = this.model.table(base.table);
        ctx = ctx.replaceRows(t.name, maskOfIds(t.n, [base.ids[f.i]]));
      } else {
        f.tbl.cols.forEach((c, ci) => {
          if (c.table && c.column) ctx = ctx.withCol(c.table, c.column, [norm(f.tbl.get(f.i, ci))]);
        });
      }
    }
    return { ...env, ctx, frames: [] };
  }

  // ---- operators -------------------------------------------------------------------------------------------------------------------------

  private binary(node: Extract<Node, { t: "bin" }>, env: Env): Cell {
    switch (node.op) {
      case "&&":
        return this.bool(node.a, env) && this.bool(node.b, env);
      case "||":
        return this.bool(node.a, env) || this.bool(node.b, env);
      case "&":
        return text(this.scalar(node.a, env)) + text(this.scalar(node.b, env));
      case "=":
        return cellsEqual(this.scalar(node.a, env), this.scalar(node.b, env));
      case "<>":
        return !cellsEqual(this.scalar(node.a, env), this.scalar(node.b, env));
      case "==": {
        const a = this.scalar(node.a, env);
        const b = this.scalar(node.b, env);
        if (a === null || b === null) return a === b;
        return typeof a === typeof b && cellsEqual(a, b);
      }
      case "<":
        return cellsCompare(this.scalar(node.a, env), this.scalar(node.b, env)) < 0;
      case ">":
        return cellsCompare(this.scalar(node.a, env), this.scalar(node.b, env)) > 0;
      case "<=":
        return cellsCompare(this.scalar(node.a, env), this.scalar(node.b, env)) <= 0;
      case ">=":
        return cellsCompare(this.scalar(node.a, env), this.scalar(node.b, env)) >= 0;
    }
    const a = this.num(node.a, env);
    const b = this.num(node.b, env);
    switch (node.op) {
      case "+":
        return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
      case "-":
        return a === null && b === null ? null : (a ?? 0) - (b ?? 0);
      case "*":
        return a === null || b === null ? null : a * b;
      case "/":
        if (a === null) return null;
        return a / (b ?? 0);
      case "^":
        return Math.pow(a ?? 0, b ?? 0);
    }
    throw new DaxError(`The operator ${node.op} is not supported.`);
  }

  private membership(node: Extract<Node, { t: "in" }>, env: Env): boolean {
    const a = this.scalar(node.a, env);
    const t = this.tbl(node.b, env);
    for (let r = 0; r < t.n; r++) {
      try {
        if (cellsEqual(a, t.get(r, 0))) return true;
      } catch {
        // A value of another type is not equal.
      }
    }
    return false;
  }

  private constructorTable(rows: Node[][], env: Env): Tbl {
    const width = Math.max(1, ...rows.map((r) => r.length));
    const cells = rows.map((r) => r.map((n) => this.scalar(n, env)));
    const cols: TCol[] = Array.from({ length: width }, (_, i) => ({
      name: `Value${i + 1}`,
      table: null,
      column: null,
      type: typeOfCells(cells.map((r) => r[i] ?? null)),
    }));
    return Tbl.fromRows(cols, cells);
  }

  // ---- iteration -------------------------------------------------------------------------------------------------------------------------

  /** Runs `fn` once per row of the table with that row as the (innermost) row context. */
  forRows(tbl: Tbl, env: Env, fn: (env: Env, row: number) => void): void {
    const frame: Frame = { tbl, i: 0 };
    const inner: Env = { ...env, frames: [...env.frames, frame] };
    for (let r = 0; r < tbl.n; r++) {
      frame.i = r;
      fn(inner, r);
    }
  }

  /** The visible rows of a model table in the environment's filter context. */
  visibleIds(env: Env, table: TableRt): Int32Array {
    return env.ctx.ids(this.model, table);
  }

  /** The values of a column in the rows that are visible (BLANK for the blank member). */
  visibleValues(env: Env, col: ColRt): Cell[] {
    const ids = this.visibleIds(env, col.table);
    const values = this.model.valuesOf(col);
    const out: Cell[] = new Array(ids.length);
    for (let i = 0; i < ids.length; i++) out[i] = ids[i] >= col.table.n ? null : values[ids[i]];
    return out;
  }

  /** The distinct values (text without regard to capitals, first spelling kept) of some cells, in order of first appearance. */
  distinct(cells: Cell[]): Cell[] {
    const seen = new Set<Cell>();
    const out: Cell[] = [];
    for (const c of cells) {
      const k = norm(c);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
    return out;
  }

  sortCells(cells: Cell[]): Cell[] {
    return [...cells].sort(compareCells);
  }

  /** Whether a column reference is to a model column that holds dates. */
  isDateColumn(node: Node): boolean {
    if (node.t !== "col" || node.table === null) return false;
    return this.model.findTable(node.table)?.column(node.name)?.type === "date";
  }

  isTableExpression(node: Node): boolean {
    if (node.t === "ident" || node.t === "ctor") return true;
    return node.t === "call" && (TABLE_FUNCTIONS.has(node.name) || MODIFIER_FUNCTIONS.has(node.name));
  }

  rowKey(cells: Cell[]): string {
    return tupleKey(cells);
  }
}
