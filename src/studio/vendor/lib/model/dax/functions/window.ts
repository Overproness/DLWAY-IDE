// DAX window functions: OFFSET, INDEX, WINDOW, RANK and ROWNUMBER over a relation sorted by ORDERBY inside partitions of PARTITIONBY. The row they start from is the one the filter context is on (the month a
// matrix cell is in); the table they give back is used as a filter, so `CALCULATE([Sales], OFFSET(-1, ALLSELECTED('Date'[Month]), ORDERBY('Date'[Month #])))` is last month's sales.

import type { Cell } from "../../types";
import type { ColRt } from "../../model";
import { DaxError, Tbl, compareCells, norm, tupleKey } from "../value";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";

interface Spec {
  relation: Tbl;
  orderBy: { expr: Node; desc: boolean }[];
  partitionBy: Node[];
  matchBy: Node[];
  ties: "SKIP" | "DENSE";
}

const isMarker = (n: Node, name: string): boolean => n.t === "call" && n.name === name;

/** The pieces of a window function's arguments after the leading ones: relation, ORDERBY, PARTITIONBY, MATCHBY, blanks, reset. */
function specOf(it: Interp, args: Node[], env: Env): Spec {
  let relationNode: Node | null = null;
  const orderBy: Spec["orderBy"] = [];
  const partitionBy: Node[] = [];
  const matchBy: Node[] = [];
  let ties: "SKIP" | "DENSE" = "SKIP";
  for (const n of args) {
    if (n.t === "empty") continue;
    if (isMarker(n, "ORDERBY") && n.t === "call") {
      for (let i = 0; i < n.args.length; i++) {
        const dir = n.args[i + 1];
        const isDir = dir && dir.t === "ident" && /^(ASC|DESC)$/i.test(dir.name);
        const numDir = dir && dir.t === "num" && (dir.v === 0 || dir.v === 1) && i + 1 < n.args.length && n.args[i].t !== "num";
        orderBy.push({ expr: n.args[i], desc: !!(isDir && dir.t === "ident" && dir.name.toUpperCase() === "DESC") || !!(numDir && dir.t === "num" && dir.v === 0) });
        if (isDir || numDir) i++;
      }
    } else if (isMarker(n, "PARTITIONBY") && n.t === "call") partitionBy.push(...n.args);
    else if (isMarker(n, "MATCHBY") && n.t === "call") matchBy.push(...n.args);
    else if (n.t === "ident" && /^(KEEP|FIRST|LAST|DEFAULT)$/i.test(n.name)) continue;
    else if (n.t === "ident" && /^(SKIP|DENSE)$/i.test(n.name) && !it.model.findTable(n.name)) ties = n.name.toUpperCase() as "SKIP" | "DENSE";
    else if (relationNode === null) relationNode = n;
  }
  let relation: Tbl;
  if (relationNode) relation = it.tbl(relationNode, env);
  else {
    // No relation: all the (selected) values of the columns the window is ordered and partitioned by.
    const cols = [...orderBy.map((o) => o.expr), ...partitionBy].filter((n) => n.t === "col");
    if (cols.length === 0) throw new DaxError("A window function needs a relation, or ORDERBY / PARTITIONBY on columns to make one from.");
    relation = it.tbl({ t: "call", name: "ALLSELECTED", args: cols }, env);
  }
  return { relation, orderBy, partitionBy, matchBy, ties };
}

/** The value a column of the relation has right now: the one value the filter context or the row being read holds for it. */
function currentValue(it: Interp, env: Env, tbl: Tbl, colIdx: number): { known: boolean; value: Cell } {
  const c = tbl.cols[colIdx];
  if (!c.table || !c.column) return { known: false, value: null };
  for (let f = env.frames.length - 1; f >= 0; f--) {
    const frame = env.frames[f];
    const idx = frame.tbl.indexOf(c.column, c.table);
    if (idx >= 0) return { known: true, value: frame.tbl.get(frame.i, idx) };
  }
  const set = env.ctx.colFilter(c.table, c.column);
  if (set && set.size === 1) {
    const [only] = [...set];
    // The filter holds a lower-cased text; the relation's own spelling is found among its rows below.
    return { known: true, value: only };
  }
  const col: ColRt | undefined = it.model.findTable(c.table)?.column(c.column);
  if (col) {
    const values = it.distinct(it.visibleValues(env, col));
    if (values.length === 1) return { known: true, value: values[0] };
  }
  return { known: false, value: null };
}

interface Located {
  /** The relation's rows of the current partition, in order. */
  order: number[];
  /** Positions in `order` of the rows the filter context is on. */
  current: number[];
  keys: Cell[][];
}

function locate(it: Interp, env: Env, spec: Spec): Located {
  const t = spec.relation;
  // The sort keys of every row.
  const keys: Cell[][] = new Array(t.n);
  const orderExprs = spec.orderBy.length ? spec.orderBy : t.cols.map((_, i) => ({ expr: { t: "col", table: t.cols[i].table, name: t.cols[i].column ?? t.cols[i].name } as Node, desc: false }));
  it.forRows(t, env, (e, r) => {
    keys[r] = orderExprs.map((o) => it.scalar(o.expr, e));
  });
  const cmp = (p: number, q: number): number => {
    for (let k = 0; k < orderExprs.length; k++) {
      const c = compareCells(keys[p][k], keys[q][k]);
      if (c) return orderExprs[k].desc ? -c : c;
    }
    return p - q;
  };
  // The rows the filter context is on: those that agree with every relation column whose current value is known.
  const known: { idx: number; value: Cell }[] = [];
  t.cols.forEach((_, i) => {
    const cur = currentValue(it, env, t, i);
    if (cur.known) known.push({ idx: i, value: cur.value });
  });
  const matches = (r: number): boolean => known.every((k) => norm(t.get(r, k.idx)) === norm(k.value));
  const currentRows: number[] = [];
  for (let r = 0; r < t.n; r++) if (known.length > 0 && matches(r)) currentRows.push(r);
  // The partition: rows that share the PARTITIONBY columns with the current row.
  const partCols = spec.partitionBy.map((n) => (n.t === "col" ? t.indexOf(n.name, n.table) : -1));
  if (partCols.some((i) => i < 0) && spec.partitionBy.length) throw new DaxError("PARTITIONBY needs columns of the relation.");
  const all = Array.from({ length: t.n }, (_, r) => r);
  let partition = all;
  if (partCols.length && currentRows.length) {
    const want = tupleKey(partCols.map((i) => t.get(currentRows[0], i)));
    partition = all.filter((r) => tupleKey(partCols.map((i) => t.get(r, i))) === want);
  }
  const order = [...partition].sort(cmp);
  const current = currentRows.filter((r) => partition.includes(r)).map((r) => order.indexOf(r));
  return { order, current, keys };
}

const rowsAt = (spec: Spec, loc: Located, positions: number[]): Tbl => spec.relation.pick(positions.filter((p) => p >= 0 && p < loc.order.length).map((p) => loc.order[p]));

export const WINDOW_FUNCTIONS: Record<string, Fn> = {
  ORDERBY: () => {
    throw new DaxError("ORDERBY can only be used inside a window function.");
  },
  PARTITIONBY: () => {
    throw new DaxError("PARTITIONBY can only be used inside a window function.");
  },
  MATCHBY: () => {
    throw new DaxError("MATCHBY can only be used inside a window function.");
  },
  OFFSET: (it, a, env) => {
    const delta = it.num(a[0], env) ?? 0;
    const spec = specOf(it, a.slice(1), env);
    const loc = locate(it, env, spec);
    if (loc.current.length !== 1) return spec.relation.pick([]);
    return rowsAt(spec, loc, [loc.current[0] + delta]);
  },
  INDEX: (it, a, env) => {
    const pos = it.num(a[0], env) ?? 1;
    const spec = specOf(it, a.slice(1), env);
    const loc = locate(it, env, spec);
    return rowsAt(spec, loc, [pos > 0 ? pos - 1 : loc.order.length + pos]);
  },
  WINDOW: (it, a, env) => {
    const typeOf = (n: Node | undefined): "ABS" | "REL" => (n && n.t === "ident" && n.name.toUpperCase() === "REL" ? "REL" : "ABS");
    const from = it.num(a[0], env) ?? 1;
    const fromType = typeOf(a[1]);
    // The end is optional: WINDOW(from, type) alone runs to the end of the partition.
    const isType = (n: Node | undefined): boolean => n?.t === "ident" && /^(ABS|REL)$/i.test(n.name);
    const hasTo = isType(a[1]) && isType(a[3]);
    const to = hasTo ? (it.num(a[2], env) ?? 1) : null;
    const toType = hasTo ? typeOf(a[3]) : "ABS";
    const spec = specOf(it, hasTo ? a.slice(4) : a.slice(2), env);
    const loc = locate(it, env, spec);
    const n = loc.order.length;
    const cur = loc.current[0] ?? 0;
    const resolve = (v: number, type: "ABS" | "REL"): number => (type === "REL" ? cur + v : v > 0 ? v - 1 : n + v);
    const lo = resolve(from, fromType);
    const hi = to === null ? n - 1 : resolve(to, toType);
    if (fromType === "REL" && loc.current.length !== 1) return spec.relation.pick([]);
    const positions: number[] = [];
    for (let p = Math.max(lo, 0); p <= Math.min(hi, n - 1); p++) positions.push(p);
    return rowsAt(spec, loc, positions);
  },
  ROWNUMBER: (it, a, env) => {
    const spec = specOf(it, a, env);
    const loc = locate(it, env, spec);
    return loc.current.length === 1 ? loc.current[0] + 1 : null;
  },
  RANK: (it, a, env) => {
    const spec = specOf(it, a, env);
    const loc = locate(it, env, spec);
    if (loc.current.length !== 1) return null;
    const keyOf = (pos: number): Cell[] => loc.keys[loc.order[pos]];
    const me = keyOf(loc.current[0]);
    const exprs = spec.orderBy.length ? spec.orderBy : spec.relation.cols.map(() => ({ desc: false }));
    const before = (pos: number): boolean => {
      const k = keyOf(pos);
      for (let i = 0; i < exprs.length; i++) {
        const c = compareCells(k[i], me[i]);
        if (c) return exprs[i].desc ? c > 0 : c < 0;
      }
      return false;
    };
    if (spec.ties === "DENSE") {
      const seen = new Set<string>();
      for (let p = 0; p < loc.order.length; p++) if (before(p)) seen.add(tupleKey(keyOf(p)));
      return seen.size + 1;
    }
    let n = 0;
    for (let p = 0; p < loc.order.length; p++) if (before(p)) n++;
    return n + 1;
  },
};
