// Filter-context functions: CALCULATE and the filters it takes, ALL and its relatives, VALUES, FILTER, RELATED, TREATAS, LOOKUPVALUE, EARLIER, calculation-group functions.

import type { Cell } from "../../types";
import type { ColRt, RelRt, TableRt } from "../../model";
import { FilterCtx, maskOfIds, type Mask, type Touched } from "../context";
import { colKey } from "../helpers";
import { DaxError, Tbl, cellsEqual, compareCells, norm, tupleKey, type TCol, type Value } from "../value";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

type ColumnTarget = { table: string; column: string };

type Op =
  | { k: "clearAll" }
  | { k: "clearTable"; table: string }
  | { k: "clearCols"; cols: ColumnTarget[] }
  | { k: "allExcept"; table: string; keep: ColumnTarget[] }
  | { k: "selected"; table?: string; cols?: ColumnTarget[] }
  | { k: "useRel"; rel: RelRt }
  | { k: "cross"; rel: RelRt; how: "single" | "both" | "none" }
  | { k: "filter"; tbl: Tbl; keep: boolean };

const colTarget = (it: Interp, n: Node): ColumnTarget => {
  const c = it.columnOf(n);
  return { table: c.table.name, column: c.name };
};

/** The model columns a boolean expression reads, in order of first use. */
function columnsRead(it: Interp, node: Node, found: ColRt[] = []): ColRt[] {
  switch (node.t) {
    case "col":
      if (node.table !== null) {
        const t = it.model.findTable(node.table);
        const c = t?.column(node.name);
        if (c) {
          if (!found.includes(c)) found.push(c);
        } else if (!it.measureNamed(node.name)) throw new DaxError(`The column "${node.name}" was not found in the table "${node.table}".`);
        else throw new DaxError("A filter expression cannot use a measure; use a column, or FILTER over a table.");
      } else if (it.measureNamed(node.name)) throw new DaxError("A filter expression cannot use a measure; use a column, or FILTER over a table.");
      return found;
    case "unary":
      return columnsRead(it, node.a, found);
    case "bin":
      columnsRead(it, node.a, found);
      return columnsRead(it, node.b, found);
    case "in":
      columnsRead(it, node.a, found);
      return found;
    case "call":
      for (const a of node.args) columnsRead(it, a, found);
      return found;
    default:
      return found;
  }
}

const isPredicate = (it: Interp, node: Node): boolean => {
  if (node.t === "bin") return true;
  if (node.t === "in") return true;
  if (node.t === "unary") return node.op === "not";
  if (node.t === "call") return !it.isTableExpression(node) && node.name !== "KEEPFILTERS" && node.name !== "USERELATIONSHIP" && node.name !== "CROSSFILTER";
  return false;
};

/** `Orders[status] <> "Cancelled"` as a table: the values of the columns it reads (all of them in the table, not only the visible ones) that make it true. */
function predicateTable(it: Interp, node: Node, env: Env): Tbl {
  const cols = columnsRead(it, node);
  if (cols.length === 0) throw new DaxError("A filter expression has to read at least one column.");
  const table = cols[0].table;
  if (cols.some((c) => c.table !== table)) throw new DaxError("A filter expression can read the columns of only one table; use FILTER for a condition across tables.");
  const rows: Cell[][] = [];
  const seen = new Set<string>();
  const arrays = cols.map((c) => it.model.valuesOf(c));
  const total = table.n + (env.ctx.blankExists(it.model, table) ? 1 : 0);
  for (let i = 0; i < total; i++) {
    const row = arrays.map((vs) => (i >= table.n ? null : vs[i]));
    const key = tupleKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  const tcols: TCol[] = cols.map((c) => ({ name: c.name, table: table.name, column: c.name, type: c.type }));
  const t = Tbl.fromRows(tcols, rows);
  const pass: number[] = [];
  it.forRows(t, env, (e, r) => {
    let ok = false;
    try {
      ok = it.bool(node, e);
    } catch (err) {
      if (!(err instanceof DaxError) || !/Cannot compare/.test(err.message)) throw err;
    }
    if (ok) pass.push(r);
  });
  return t.pick(pass);
}

function findRelationship(it: Interp, env: Env, a: Node, b: Node): RelRt {
  const x = it.columnOf(a);
  const y = it.columnOf(b);
  for (const rel of it.model.relationships()) {
    if ((rel.many === x && rel.one === y) || (rel.many === y && rel.one === x)) return rel;
  }
  void env;
  throw new DaxError(`There is no relationship between ${x.table.name}[${x.name}] and ${y.table.name}[${y.name}].`);
}

function filterOp(it: Interp, node: Node, env: Env, keep = false): Op {
  if (node.t === "call") {
    switch (node.name) {
      case "ALL":
      case "REMOVEFILTERS":
      case "ALLNOBLANKROW": {
        if (node.args.length === 0) return { k: "clearAll" };
        const first = node.args[0];
        if (first.t === "ident" && node.args.length === 1 && it.model.findTable(first.name)) return { k: "clearTable", table: it.model.table(first.name).name };
        if (node.args.every((n) => n.t === "col")) return { k: "clearCols", cols: node.args.map((n) => colTarget(it, n)) };
        break;
      }
      case "ALLEXCEPT": {
        const t = node.args[0];
        if (t.t !== "ident") throw new DaxError("ALLEXCEPT needs a table first.");
        return { k: "allExcept", table: it.model.table(t.name).name, keep: node.args.slice(1).map((n) => colTarget(it, n)) };
      }
      case "ALLSELECTED": {
        if (node.args.length === 0) return { k: "selected" };
        const first = node.args[0];
        if (first.t === "ident" && it.model.findTable(first.name)) return { k: "selected", table: it.model.table(first.name).name };
        if (node.args.every((n) => n.t === "col")) return { k: "selected", cols: node.args.map((n) => colTarget(it, n)) };
        break;
      }
      case "USERELATIONSHIP":
        return { k: "useRel", rel: findRelationship(it, env, node.args[0], node.args[1]) };
      case "CROSSFILTER": {
        const rel = findRelationship(it, env, node.args[0], node.args[1]);
        const dir = node.args[2].t === "ident" ? node.args[2].name.toUpperCase() : "";
        const how = dir === "BOTH" ? "both" : dir === "NONE" ? "none" : dir === "ONEWAY" || dir === "ONEWAY_LEFTFILTERSRIGHT" || dir === "ONEWAY_RIGHTFILTERSLEFT" ? "single" : null;
        if (!how) throw new DaxError("CROSSFILTER direction must be BOTH, ONEWAY or NONE.");
        return { k: "cross", rel, how };
      }
      case "KEEPFILTERS":
        return filterOp(it, node.args[0], env, true);
    }
  }
  if (isPredicate(it, node)) return { k: "filter", tbl: predicateTable(it, node, env), keep };
  return { k: "filter", tbl: it.tbl(node, env), keep };
}

/** The rows of a table whose values in `cols` form one of the tuples. */
function tupleMask(it: Interp, table: string, cols: ColRt[], tuples: Set<string>): Mask {
  const t = it.model.table(table);
  const keys = cols.map((c) => c.keys());
  const mask = new Uint8Array(t.n + 1);
  for (let i = 0; i <= t.n; i++) {
    const row = keys.map((k) => (i >= t.n ? null : k[i]));
    if (tuples.has(tupleKey(row))) mask[i] = 1;
  }
  return mask;
}

/** A table as a filter argument. What an earlier argument of the same CALCULATE set (`done`) is kept and narrowed, not replaced: two filters on one column intersect, as in DAX; what the outer context had on those columns goes. */
function applyFilterTable(it: Interp, ctx: FilterCtx, tbl: Tbl, keep: boolean, done: Touched): FilterCtx {
  if (tbl.tag?.clearTable) ctx = ctx.withoutTableExcept(tbl.tag.clearTable, done.cols, done.rows.has(tbl.tag.clearTable.toLowerCase()));
  if (tbl.base) {
    const t = it.model.table(tbl.base.table);
    const mask = maskOfIds(t.n, Array.from({ length: tbl.n }, (_, i) => (tbl.base as { ids: ArrayLike<number> }).ids[i]));
    if (!keep) ctx = ctx.withoutTableExcept(t.name, done.cols, done.rows.has(t.lower));
    done.rows.add(t.lower);
    return ctx.withRows(t.name, mask);
  }
  // Group the columns that came from the model by table.
  const byTable = new Map<string, { table: string; idx: number[]; cols: ColRt[] }>();
  tbl.cols.forEach((c, i) => {
    if (!c.table || !c.column) return;
    const key = c.table.toLowerCase();
    const g = byTable.get(key) ?? { table: c.table, idx: [], cols: [] };
    g.idx.push(i);
    g.cols.push(it.model.column(c.table, c.column));
    byTable.set(key, g);
  });
  for (const g of byTable.values()) {
    if (g.cols.length === 1) {
      const values = new Set<Cell>();
      for (let r = 0; r < tbl.n; r++) values.add(norm(tbl.get(r, g.idx[0])));
      const key = colKey(g.table, g.cols[0].name);
      ctx = keep || done.cols.has(key) ? ctx.intersectCol(g.table, g.cols[0].name, values) : ctx.withCol(g.table, g.cols[0].name, values);
      done.cols.add(key);
    } else {
      const tuples = new Set<string>();
      for (let r = 0; r < tbl.n; r++) tuples.add(tupleKey(g.idx.map((i) => tbl.get(r, i))));
      if (!keep) for (const c of g.cols) if (!done.cols.has(colKey(g.table, c.name))) ctx = ctx.withoutCol(g.table, c.name);
      ctx = ctx.withRows(g.table, tupleMask(it, g.table, g.cols, tuples));
      done.rows.add(g.table.toLowerCase());
    }
  }
  return ctx;
}

function applyOp(it: Interp, ctx: FilterCtx, op: Op, env: Env, done: Touched = { cols: new Set(), rows: new Set() }): FilterCtx {
  switch (op.k) {
    case "clearAll":
      return ctx.cleared();
    case "clearTable":
      return ctx.withoutTable(op.table);
    case "clearCols":
      return op.cols.reduce((c, t) => c.withoutCol(t.table, t.column), ctx);
    case "allExcept":
      return allExceptCtx(it, ctx, it.model.table(op.table), op.keep);
    case "selected": {
      const shadow = env.shadow ?? new FilterCtx(new Map(), new Map(), ctx.security);
      if (!op.table && !op.cols) {
        // Back to what the outside of the visual filters.
        let out = ctx.cleared();
        for (const [k, set] of shadow.cols) {
          const [t, c] = k.split("\u0000");
          out = out.withCol(it.model.table(t).name, it.model.table(t).column(c)?.name ?? c, set);
        }
        return out;
      }
      const targets: ColumnTarget[] = op.cols ?? it.model.table(op.table as string).cols.map((c) => ({ table: (op.table as string), column: c.name }));
      let out = ctx;
      if (op.table) out = out.withoutTable(op.table);
      for (const t of targets) {
        out = out.withoutCol(t.table, t.column);
        const set = shadow.colFilter(t.table, t.column);
        if (set) out = out.withCol(t.table, t.column, set);
      }
      return out;
    }
    case "useRel":
      return ctx.useRelationship(op.rel.id, []);
    case "cross":
      return ctx.crossFilter(op.rel.id, op.how);
    case "filter":
      return applyFilterTable(it, ctx, op.tbl, op.keep, done);
  }
}

/** The environment CALCULATE evaluates its expression in. */
export function calculateEnv(it: Interp, env: Env, filters: Node[]): Env {
  const ops = filters.filter((n) => n.t !== "empty").map((n) => filterOp(it, n, env));
  const e = it.transition(env);
  let ctx = e.ctx;
  const removers = ops.filter((o) => o.k !== "filter" && o.k !== "useRel" && o.k !== "cross");
  for (const op of ops) if (op.k === "useRel" || op.k === "cross") ctx = applyOp(it, ctx, op, e);
  for (const op of removers) ctx = applyOp(it, ctx, op, e);
  // The filter arguments of one CALCULATE narrow one another: a second one on the same column keeps the rows both keep.
  const done: Touched = { cols: new Set(), rows: new Set() };
  for (const op of ops) if (op.k === "filter") ctx = applyOp(it, ctx, op, e, done);
  return { ...e, ctx };
}

/** ALLEXCEPT: every column filter and row mask of the table goes, except the filters on the columns it is told to keep. A row the iteration is on (a row mask) keeps its value in those columns. */
function allExceptCtx(it: Interp, ctx: FilterCtx, table: TableRt, keep: ColumnTarget[]): FilterCtx {
  const kept = new Set(keep.map((k) => colKey(k.table, k.column)));
  let out = ctx;
  const mask = ctx.rows.get(table.lower);
  for (const k of keep) {
    const col = table.column(k.column);
    if (!col) continue;
    const existing = ctx.colFilter(table.name, col.name);
    if (!mask) continue;
    const keys = col.keys();
    const values = new Set<Cell>();
    for (let i = 0; i <= table.n; i++) {
      if (!mask[i]) continue;
      const v = i >= table.n ? null : keys[i];
      if (!existing || existing.has(v)) values.add(v);
    }
    out = out.withCol(table.name, col.name, values);
  }
  for (const c of table.cols) if (!kept.has(colKey(table.name, c.name))) out = out.withoutCol(table.name, c.name);
  const rows = new Map(out.rows as Map<string, Mask>);
  rows.delete(table.lower);
  void it;
  return new FilterCtx(out.cols, rows, out.security, out.relUse, out.cross, out.relOff);
}

/** The distinct values a column has among some rows, in storage order; BLANK last when the blank member is listed. */
function distinctRows(it: Interp, cols: ColRt[], ids: ArrayLike<number>, includeBlankMember: boolean): { cols: TCol[]; rows: Cell[][] } {
  const arrays = cols.map((c) => it.model.valuesOf(c));
  const table = cols[0].table;
  const seen = new Set<string>();
  const rows: Cell[][] = [];
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    if (id >= table.n && !includeBlankMember) continue;
    const row = arrays.map((vs) => (id >= table.n ? null : vs[id]));
    const key = tupleKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  rows.sort((p, q) => {
    for (let i = 0; i < p.length; i++) {
      const c = compareCells(p[i], q[i]);
      if (c) return c;
    }
    return 0;
  });
  return { cols: cols.map((c) => ({ name: c.name, table: table.name, column: c.name, type: c.type })), rows };
}

function columnArgs(it: Interp, a: Node[]): ColRt[] {
  const cols = a.filter((n) => n.t !== "empty").map((n) => it.columnOf(n));
  if (cols.some((c) => c.table !== cols[0].table)) throw new DaxError("The columns have to be from one table.");
  return cols;
}

/** The value of a column of a table the row points at (through many-to-one relationships): the row `id` of table `from`. */
export function relatedCell(it: Interp, env: Env, from: TableRt, id: number, target: ColRt): Cell {
  let at = from;
  if (at === target.table) return id >= at.n ? null : it.model.valuesOf(target)[id];
  // Walk many-to-one relationships towards the target table.
  const rels = env.ctx.effectiveRelationships(it.model).map((r) => r.rel).filter((r) => r.kind !== "many-to-many");
  const path = pathTo(rels, at.name, target.table.name);
  if (!path) throw new DaxError(`There is no relationship path from ${at.name} to ${target.table.name}, so ${target.table.name}[${target.name}] cannot be read from a row of ${at.name}.`);
  for (const rel of path) {
    if (id >= at.n) return null;
    id = rel.m2o[id];
    at = rel.one.table;
  }
  return id >= at.n ? null : it.model.valuesOf(target)[id];
}

function related(it: Interp, a: Node[], env: Env): Cell {
  const target = it.columnOf(a[0]);
  // The innermost row being read that belongs to a model table.
  for (let f = env.frames.length - 1; f >= 0; f--) {
    const frame = env.frames[f];
    const base = frame.tbl.base;
    if (!base) continue;
    return relatedCell(it, env, it.model.table(base.table), base.ids[frame.i] as number, target);
  }
  throw new DaxError("RELATED needs a row context: use it in a calculated column or inside an iterator over the table.");
}

function pathTo(rels: RelRt[], from: string, to: string): RelRt[] | null {
  const queue: { table: string; path: RelRt[] }[] = [{ table: from, path: [] }];
  const seen = new Set<string>([from.toLowerCase()]);
  while (queue.length) {
    const { table, path } = queue.shift() as { table: string; path: RelRt[] };
    if (table.toLowerCase() === to.toLowerCase()) return path;
    for (const rel of rels) {
      if (rel.many.table.name.toLowerCase() !== table.toLowerCase()) continue;
      const next = rel.one.table.name;
      if (seen.has(next.toLowerCase())) continue;
      seen.add(next.toLowerCase());
      queue.push({ table: next, path: [...path, rel] });
    }
  }
  return null;
}

export const FILTER_FUNCTIONS: Record<string, Fn> = {
  CALCULATE: (it, a, env) => {
    if (a.length === 0) throw new DaxError("CALCULATE needs an expression.");
    const inner = calculateEnv(it, env, a.slice(1));
    return it.eval(a[0], inner);
  },
  CALCULATETABLE: (it, a, env) => {
    const inner = calculateEnv(it, env, a.slice(1));
    return it.tbl(a[0], inner);
  },
  KEEPFILTERS: (it, a, env) => it.eval(a[0], env),
  USERELATIONSHIP: () => {
    throw new DaxError("USERELATIONSHIP can only be used as a filter argument of CALCULATE.");
  },
  CROSSFILTER: () => {
    throw new DaxError("CROSSFILTER can only be used as a filter argument of CALCULATE.");
  },
  FILTER: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const pass: number[] = [];
    it.forRows(t, env, (e, r) => {
      if (it.bool(a[1], e)) pass.push(r);
    });
    return t.pick(pass);
  },
  ALL: (it, a, env) => {
    if (a.length === 0) throw new DaxError("ALL() with no arguments can only be used as a filter argument of CALCULATE.");
    const first = a[0];
    if (first.t === "ident" && it.model.findTable(first.name)) {
      const t = it.model.table(first.name);
      const ids = t.allIds();
      return t.asTbl(env.ctx.blankExists(it.model, t) ? Int32Array.from([...ids, t.n]) : ids);
    }
    if (first.t === "col") {
      const cols = columnArgs(it, a);
      const t = cols[0].table;
      const ids = env.ctx.blankExists(it.model, t) ? Int32Array.from([...t.allIds(), t.n]) : t.allIds();
      const { cols: tcols, rows } = distinctRows(it, cols, ids, true);
      return Tbl.fromRows(tcols, rows);
    }
    return it.tbl(first, { ...env, ctx: env.ctx.cleared() });
  },
  ALLNOBLANKROW: (it, a, env) => {
    const cols = columnArgs(it, a);
    const { cols: tcols, rows } = distinctRows(it, cols, cols[0].table.allIds(), false);
    void env;
    return Tbl.fromRows(tcols, rows);
  },
  REMOVEFILTERS: () => {
    throw new DaxError("REMOVEFILTERS can only be used as a filter argument of CALCULATE.");
  },
  ALLEXCEPT: (it, a, env) => {
    const t = a[0];
    if (t.t !== "ident") throw new DaxError("ALLEXCEPT needs a table first.");
    const table = it.model.table(t.name);
    const ctx = allExceptCtx(it, env.ctx, table, a.slice(1).map((n) => colTarget(it, n)));
    return table.asTbl(ctx.ids(it.model, table));
  },
  ALLSELECTED: (it, a, env) => {
    if (a.length === 0) throw new DaxError("ALLSELECTED() with no arguments can only be used as a filter argument of CALCULATE.");
    // The values (or rows) there would be if only the filters outside the visual were on.
    const op = filterOp(it, { t: "call", name: "ALLSELECTED", args: a }, env);
    const ctx = applyOp(it, env.ctx, op, env);
    const first = a[0];
    if (first.t === "ident" && it.model.findTable(first.name)) {
      const t = it.model.table(first.name);
      return t.asTbl(ctx.ids(it.model, t));
    }
    if (first.t === "col") {
      const cols = columnArgs(it, a);
      const { cols: tcols, rows } = distinctRows(it, cols, ctx.ids(it.model, cols[0].table), true);
      return Tbl.fromRows(tcols, rows);
    }
    return it.tbl(first, { ...env, ctx });
  },
  VALUES: (it, a, env) => {
    const first = a[0];
    if (first.t === "col") {
      const col = it.columnOf(first);
      const ids = env.ctx.ids(it.model, col.table);
      const { cols, rows } = distinctRows(it, [col], ids, true);
      return Tbl.fromRows(cols, rows);
    }
    return it.tbl(first, env);
  },
  DISTINCT: (it, a, env) => {
    const first = a[0];
    if (first.t === "col") {
      const col = it.columnOf(first);
      const ids = env.ctx.ids(it.model, col.table);
      const { cols, rows } = distinctRows(it, [col], ids, false);
      return Tbl.fromRows(cols, rows);
    }
    const t = it.tbl(first, env);
    const seen = new Set<string>();
    const pass: number[] = [];
    for (let r = 0; r < t.n; r++) {
      const key = tupleKey(t.cols.map((_, c) => t.get(r, c)));
      if (!seen.has(key)) {
        seen.add(key);
        pass.push(r);
      }
    }
    return t.pick(pass);
  },
  SELECTEDVALUE: (it, a, env) => {
    const col = it.columnOf(a[0]);
    const values = it.distinct(it.visibleValues(env, col));
    if (values.length === 1) return values[0];
    return absent(a, 1) ? null : it.scalar(a[1], env);
  },
  HASONEVALUE: (it, a, env) => it.distinct(it.visibleValues(env, it.columnOf(a[0]))).length === 1,
  HASONEFILTER: (it, a, env) => {
    const c = it.columnOf(a[0]);
    return env.ctx.colFilter(c.table.name, c.name)?.size === 1;
  },
  ISFILTERED: (it, a, env) => {
    const n = a[0];
    if (n.t === "ident") return env.ctx.hasTableFilter(it.model.table(n.name).name);
    const c = it.columnOf(n);
    return env.ctx.hasColFilter(c.table.name, c.name) || env.ctx.rows.has(c.table.lower);
  },
  ISCROSSFILTERED: (it, a, env) => {
    const n = a[0];
    const table = n.t === "ident" ? it.model.table(n.name) : it.columnOf(n).table;
    return (env.ctx.resolve(it.model).vis.get(table.lower) ?? null) !== null;
  },
  ISINSCOPE: (it, a, env) => {
    const c = it.columnOf(a[0]);
    return env.scope?.has(colKey(c.table.name, c.name)) ?? false;
  },
  TREATAS: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const targets = a.slice(1).map((n) => it.columnOf(n));
    if (targets.length !== t.cols.length) throw new DaxError("TREATAS needs one column for each column of the table.");
    const cols: TCol[] = targets.map((c) => ({ name: c.name, table: c.table.name, column: c.name, type: c.type }));
    return new Tbl(cols, t.n, (r, c) => t.get(r, c));
  },
  RELATED: (it, a, env) => related(it, a, env),
  RELATEDTABLE: (it, a, env) => {
    const n = a[0];
    if (n.t !== "ident") throw new DaxError("RELATEDTABLE needs a table.");
    const table = it.model.table(n.name);
    const e = it.transition(env);
    return table.asTbl(e.ctx.ids(it.model, table));
  },
  LOOKUPVALUE: (it, a, env) => {
    const result = it.columnOf(a[0]);
    const table = result.table;
    const pairs: { col: ColRt; value: Cell }[] = [];
    let i = 1;
    for (; i + 1 < a.length; i += 2) {
      if (a[i].t !== "col") break;
      pairs.push({ col: it.columnOf(a[i]), value: it.scalar(a[i + 1], env) });
    }
    const alt = i < a.length && a[i].t !== "empty" ? it.scalar(a[i], env) : null;
    const out: Cell[] = [];
    const arrays = pairs.map((p) => it.model.valuesOf(p.col));
    const values = it.model.valuesOf(result);
    for (let r = 0; r < table.n; r++) {
      let ok = true;
      for (let k = 0; k < pairs.length && ok; k++) {
        try {
          ok = cellsEqual(arrays[k][r], pairs[k].value);
        } catch {
          ok = false;
        }
      }
      if (ok) out.push(values[r]);
    }
    const distinct = it.distinct(out);
    if (distinct.length === 0) return alt;
    if (distinct.length > 1) {
      if (i < a.length) return alt;
      throw new DaxError("LOOKUPVALUE found more than one distinct value for the search columns.");
    }
    return distinct[0];
  },
  CONTAINS: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const checks: { idx: number; value: Cell }[] = [];
    for (let i = 1; i + 1 < a.length; i += 2) {
      const col = a[i];
      const idx = col.t === "col" ? t.indexOf(col.name, col.table) : -1;
      if (idx < 0) throw new DaxError("CONTAINS needs columns of the table.");
      checks.push({ idx, value: it.scalar(a[i + 1], env) });
    }
    for (let r = 0; r < t.n; r++) {
      let ok = true;
      for (const c of checks) {
        try {
          if (!cellsEqual(t.get(r, c.idx), c.value)) ok = false;
        } catch {
          ok = false;
        }
      }
      if (ok) return true;
    }
    return false;
  },
  EARLIER: (it, a, env) => earlier(it, a, env, false),
  EARLIEST: (it, a, env) => earlier(it, a, env, true),
  USERNAME: (it) => it.model.options.user,
  USERPRINCIPALNAME: (it) => it.model.options.user,
  USEROBJECTID: () => "",
  CUSTOMDATA: () => null,
  SELECTEDMEASURE: (it, a, env) => {
    const sel = env.calc?.selected;
    if (!sel) throw new DaxError("SELECTEDMEASURE can only be used in a calculation item.");
    return it.applyItems(sel.measure, env, sel.rest);
  },
  SELECTEDMEASURENAME: (_it, _a, env) => {
    const sel = env.calc?.selected;
    if (!sel) throw new DaxError("SELECTEDMEASURENAME can only be used in a calculation item.");
    return sel.measure.name;
  },
  SELECTEDMEASUREFORMATSTRING: (_it, _a, env) => env.calc?.selected?.measure.def.format ?? "",
  ISSELECTEDMEASURE: (_it, a, env) => {
    const sel = env.calc?.selected;
    if (!sel) return false;
    return a.some((n) => n.t === "col" && n.name.toLowerCase() === sel.measure.name.toLowerCase());
  },
};

function earlier(it: Interp, a: Node[], env: Env, outermost: boolean): Cell {
  const col = a[0];
  if (col.t !== "col") throw new DaxError("EARLIER needs a column.");
  const hops = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
  const matches: Cell[] = [];
  for (let f = env.frames.length - 1; f >= 0; f--) {
    const frame = env.frames[f];
    const idx = frame.tbl.indexOf(col.name, col.table);
    if (idx >= 0) matches.push(frame.tbl.get(frame.i, idx));
  }
  if (matches.length === 0) throw new DaxError("EARLIER/EARLIEST refers to an earlier row context which doesn't exist.");
  if (outermost) return matches[matches.length - 1];
  if (hops >= matches.length) throw new DaxError("EARLIER/EARLIEST refers to an earlier row context which doesn't exist.");
  return matches[hops];
}

export type { Value };
