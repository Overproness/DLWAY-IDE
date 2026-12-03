// Table functions: ADDCOLUMNS, SELECTCOLUMNS, SUMMARIZE, SUMMARIZECOLUMNS, GROUPBY, TOPN, UNION, CROSSJOIN, GENERATE, GENERATESERIES, ROW, DATATABLE…

import type { Cell, ColumnType } from "../../types";
import type { ColRt } from "../../model";
import { colKey, typeOfCells } from "../helpers";
import { DaxError, Tbl, compareCells, norm, tupleKey, type TCol } from "../value";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";
import { calculateEnv, relatedCell } from "./filter";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

/** `"name", expr, "name", expr …` after some arguments. */
function namedPairs(it: Interp, a: Node[], from: number, env: Env): { name: string; expr: Node }[] {
  const out: { name: string; expr: Node }[] = [];
  for (let i = from; i < a.length; i += 2) {
    const n = a[i];
    if (n.t !== "str") throw new DaxError("A column name (in quotes) was expected before each expression.");
    if (i + 1 >= a.length) throw new DaxError(`The column "${n.v}" has no expression.`);
    out.push({ name: n.v, expr: a[i + 1] });
  }
  void it;
  void env;
  return out;
}

const tcolOf = (name: string, cells: Cell[], type?: ColumnType): TCol => ({ name, table: null, column: null, type: typeOfCells(cells, type) });

function linked(it: Interp, expr: Node): TCol | null {
  if (expr.t !== "col" || expr.table === null) return null;
  const t = it.model.findTable(expr.table);
  const c = t?.column(expr.name);
  return c ? { name: c.name, table: c.table.name, column: c.name, type: c.type } : null;
}

export const TABLE_FUNCS: Record<string, Fn> = {
  ADDCOLUMNS: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const pairs = namedPairs(it, a, 1, env);
    const ext: Cell[][] = pairs.map(() => new Array(t.n));
    it.forRows(t, env, (e, r) => {
      pairs.forEach((p, k) => {
        ext[k][r] = it.scalar(p.expr, e);
      });
    });
    const cols = [...t.cols, ...pairs.map((p, k) => tcolOf(p.name, ext[k]))];
    const k0 = t.cols.length;
    return new Tbl(cols, t.n, (r, c) => (c < k0 ? t.get(r, c) : ext[c - k0][r]), t.base);
  },
  SELECTCOLUMNS: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const pairs = namedPairs(it, a, 1, env);
    const ext: Cell[][] = pairs.map(() => new Array(t.n));
    it.forRows(t, env, (e, r) => {
      pairs.forEach((p, k) => {
        ext[k][r] = it.scalar(p.expr, e);
      });
    });
    const cols = pairs.map((p, k) => {
      const lineage = linked(it, p.expr);
      return lineage ? { ...lineage, name: p.name } : tcolOf(p.name, ext[k]);
    });
    return new Tbl(cols, t.n, (r, c) => ext[c][r]);
  },
  SUMMARIZE: (it, a, env) => {
    const t = it.tbl(a[0], env);
    let i = 1;
    const groupCols: ColRt[] = [];
    for (; i < a.length && a[i].t === "col"; i++) groupCols.push(it.columnOf(a[i]));
    const pairs = namedPairs(it, a, i, env);
    const base = t.base ? it.model.table(t.base.table) : null;
    const valueOf = (c: ColRt, r: number): Cell => {
      const idx = t.indexOf(c.name, c.table.name);
      if (idx >= 0) return t.get(r, idx);
      if (!base || !t.base) throw new DaxError(`SUMMARIZE cannot read ${c.table.name}[${c.name}] from this table.`);
      return relatedCell(it, env, base, t.base.ids[r] as number, c);
    };
    const groups = new Map<string, { row: Cell[] }>();
    for (let r = 0; r < t.n; r++) {
      const row = groupCols.map((c) => valueOf(c, r));
      const key = tupleKey(row);
      if (!groups.has(key)) groups.set(key, { row });
    }
    const list = [...groups.values()].sort((p, q) => {
      for (let k = 0; k < groupCols.length; k++) {
        const c = compareCells(p.row[k], q.row[k]);
        if (c) return c;
      }
      return 0;
    });
    const ext: Cell[][] = pairs.map(() => []);
    for (const g of list) {
      let ctx = env.ctx;
      groupCols.forEach((c, k) => {
        ctx = ctx.withCol(c.table.name, c.name, [norm(g.row[k])]);
      });
      const e: Env = { ...env, ctx };
      pairs.forEach((p, k) => ext[k].push(it.scalar(p.expr, e)));
    }
    const cols: TCol[] = [
      ...groupCols.map((c) => ({ name: c.name, table: c.table.name, column: c.name, type: c.type })),
      ...pairs.map((p, k) => tcolOf(p.name, ext[k])),
    ];
    const g = groupCols.length;
    return new Tbl(cols, list.length, (r, c) => (c < g ? list[r].row[c] : ext[c - g][r]));
  },
  SUMMARIZECOLUMNS: (it, a, env) => summarizeColumns(it, a, env),
  GROUPBY: (it, a, env) => {
    const t = it.tbl(a[0], env);
    let i = 1;
    const groupIdx: number[] = [];
    for (; i < a.length && a[i].t === "col"; i++) {
      const n = a[i] as Extract<Node, { t: "col" }>;
      const idx = t.indexOf(n.name, n.table);
      if (idx < 0) throw new DaxError(`GROUPBY cannot find the column ${n.name}.`);
      groupIdx.push(idx);
    }
    const pairs = namedPairs(it, a, i, env);
    const groups = new Map<string, number[]>();
    for (let r = 0; r < t.n; r++) {
      const key = tupleKey(groupIdx.map((c) => t.get(r, c)));
      const rows = groups.get(key);
      if (rows) rows.push(r);
      else groups.set(key, [r]);
    }
    const order = [...groups.values()];
    const ext: Cell[][] = pairs.map(() => []);
    for (const rows of order) {
      const e: Env = { ...env, group: t.pick(rows) };
      pairs.forEach((p, k) => ext[k].push(it.scalar(p.expr, e)));
    }
    const cols = [...groupIdx.map((c) => t.cols[c]), ...pairs.map((p, k) => tcolOf(p.name, ext[k]))];
    const g = groupIdx.length;
    return new Tbl(cols, order.length, (r, c) => (c < g ? t.get(order[r][0], groupIdx[c]) : ext[c - g][r]));
  },
  CURRENTGROUP: (_it, _a, env) => {
    if (!env.group) throw new DaxError("CURRENTGROUP can only be used inside GROUPBY.");
    return env.group;
  },
  TOPN: (it, a, env) => {
    const n = it.num(a[0], env) ?? 0;
    const t = it.tbl(a[1], env);
    const orders: { expr: Node; desc: boolean }[] = [];
    for (let i = 2; i < a.length; i += 2) {
      const dir = a[i + 1];
      const asc = dir && dir.t !== "empty" && ((dir.t === "ident" && dir.name.toUpperCase() === "ASC") || (dir.t === "num" && dir.v !== 0));
      orders.push({ expr: a[i], desc: !asc });
    }
    if (orders.length === 0) orders.push({ expr: { t: "num", v: 0 }, desc: true });
    const keys: Cell[][] = [];
    it.forRows(t, env, (e) => {
      keys.push(orders.map((o) => it.scalar(o.expr, e)));
    });
    const idx = Array.from({ length: t.n }, (_, r) => r);
    const cmp = (p: number, q: number): number => {
      for (let k = 0; k < orders.length; k++) {
        const c = compareCells(keys[p][k], keys[q][k]);
        if (c) return orders[k].desc ? -c : c;
      }
      return 0;
    };
    idx.sort((p, q) => cmp(p, q) || p - q);
    if (n <= 0) return t.pick([]);
    let take = Math.min(Math.floor(n), idx.length);
    // Rows tied with the last one taken are kept too.
    while (take < idx.length && cmp(idx[take - 1], idx[take]) === 0) take++;
    return t.pick(idx.slice(0, take));
  },
  // SAMPLE(n, table, orderBy, [order], …): n rows spread evenly through the table once it is ordered (ascending unless said otherwise), the first and the last among them.
  SAMPLE: (it, a, env) => {
    const n = Math.floor(it.num(a[0], env) ?? 0);
    const t = it.tbl(a[1], env);
    const orders: { expr: Node; desc: boolean }[] = [];
    for (let i = 2; i < a.length; i += 2) {
      const dir = a[i + 1];
      const desc = !!dir && dir.t !== "empty" && ((dir.t === "ident" && dir.name.toUpperCase() === "DESC") || (dir.t === "num" && dir.v === 0));
      orders.push({ expr: a[i], desc });
    }
    if (orders.length === 0) throw new DaxError("SAMPLE needs a column or an expression to order the table by: SAMPLE(5, Table, Table[Column]).");
    const keys: Cell[][] = [];
    it.forRows(t, env, (e) => {
      keys.push(orders.map((o) => it.scalar(o.expr, e)));
    });
    const idx = Array.from({ length: t.n }, (_, r) => r);
    idx.sort((p, q) => {
      for (let k = 0; k < orders.length; k++) {
        const c = compareCells(keys[p][k], keys[q][k]);
        if (c) return orders[k].desc ? -c : c;
      }
      return p - q;
    });
    if (n <= 0) return t.pick([]);
    if (n >= idx.length) return t.pick(idx);
    return t.pick(Array.from({ length: n }, (_, i) => idx[n === 1 ? 0 : Math.round((i * (idx.length - 1)) / (n - 1))]));
  },
  UNION: (it, a, env) => {
    const tables = a.map((n) => it.tbl(n, env));
    const first = tables[0];
    for (const t of tables) if (t.cols.length !== first.cols.length) throw new DaxError("UNION needs tables with the same number of columns.");
    const rows: Cell[][] = [];
    for (const t of tables) for (let r = 0; r < t.n; r++) rows.push(first.cols.map((_, c) => t.get(r, c)));
    return Tbl.fromRows(first.cols, rows);
  },
  INTERSECT: (it, a, env) => {
    const left = it.tbl(a[0], env);
    const right = it.tbl(a[1], env);
    const keys = new Set<string>();
    for (let r = 0; r < right.n; r++) keys.add(tupleKey(right.cols.map((_, c) => right.get(r, c))));
    const pass: number[] = [];
    for (let r = 0; r < left.n; r++) if (keys.has(tupleKey(left.cols.map((_, c) => left.get(r, c))))) pass.push(r);
    return left.pick(pass);
  },
  EXCEPT: (it, a, env) => {
    const left = it.tbl(a[0], env);
    const right = it.tbl(a[1], env);
    const keys = new Set<string>();
    for (let r = 0; r < right.n; r++) keys.add(tupleKey(right.cols.map((_, c) => right.get(r, c))));
    const pass: number[] = [];
    for (let r = 0; r < left.n; r++) if (!keys.has(tupleKey(left.cols.map((_, c) => left.get(r, c))))) pass.push(r);
    return left.pick(pass);
  },
  CROSSJOIN: (it, a, env) => {
    const tables = a.map((n) => it.tbl(n, env));
    let rows: Cell[][] = [[]];
    const cols: TCol[] = [];
    for (const t of tables) {
      cols.push(...t.cols);
      const next: Cell[][] = [];
      for (const prefix of rows) for (let r = 0; r < t.n; r++) next.push([...prefix, ...t.cols.map((_, c) => t.get(r, c))]);
      rows = next;
    }
    return Tbl.fromRows(cols, rows);
  },
  NATURALINNERJOIN: (it, a, env) => naturalJoin(it, a, env, false),
  NATURALLEFTOUTERJOIN: (it, a, env) => naturalJoin(it, a, env, true),
  GENERATE: (it, a, env) => generate(it, a, env, false),
  GENERATEALL: (it, a, env) => generate(it, a, env, true),
  GENERATESERIES: (it, a, env) => {
    const start = it.num(a[0], env) ?? 0;
    const end = it.num(a[1], env) ?? 0;
    const step = absent(a, 2) ? 1 : (it.num(a[2], env) ?? 1);
    if (step === 0) throw new DaxError("GENERATESERIES needs a step that is not 0.");
    const count = Math.max(0, Math.floor((end - start) / step + 1e-9) + 1);
    if (count > 1_000_000) throw new DaxError("GENERATESERIES would make more than a million rows.");
    return new Tbl([{ name: "Value", table: null, column: null, type: "number" }], count, (r) => Math.round((start + r * step) * 1e10) / 1e10);
  },
  ROW: (it, a, env) => {
    const pairs = namedPairs(it, a, 0, env);
    const cells = pairs.map((p) => it.scalar(p.expr, env));
    return Tbl.fromRows(pairs.map((p, k) => tcolOf(p.name, [cells[k]])), [cells]);
  },
  DATATABLE: (it, a, env) => {
    const last = a[a.length - 1];
    if (last.t !== "ctor") throw new DaxError("DATATABLE ends with its rows in braces: {{…},{…}}.");
    const cols: TCol[] = [];
    for (let i = 0; i + 1 < a.length - 1; i += 2) {
      const name = a[i];
      const type = a[i + 1];
      if (name.t !== "str" || type.t !== "ident") throw new DaxError('DATATABLE columns are written "Name", TYPE.');
      const t = type.name.toUpperCase();
      cols.push({ name: name.v, table: null, column: null, type: t === "STRING" ? "text" : t === "BOOLEAN" ? "boolean" : t === "DATETIME" ? "date" : "number" });
    }
    // The rows are written {{1,"a"},{2,"b"}}: each inner brace is one row of values (the parser read it as a list of one-value rows).
    const flat: Cell[][] = [];
    for (const row of last.rows) {
      const inner = row.length === 1 && row[0].t === "ctor" ? row[0] : null;
      flat.push(inner ? inner.rows.map((r) => it.scalar(r[0], env)) : row.map((n) => it.scalar(n, env)));
    }
    return Tbl.fromRows(cols, flat);
  },
  ADDMISSINGITEMS: (it, a, env) => it.tbl(a[a.length - 1], env),
};

function generate(it: Interp, a: Node[], env: Env, keepEmpty: boolean): Tbl {
  const left = it.tbl(a[0], env);
  const out: Cell[][] = [];
  let rightCols: TCol[] | null = null;
  it.forRows(left, env, (e, r) => {
    const right = it.tbl(a[1], e);
    rightCols ??= right.cols;
    const leftRow = left.cols.map((_, c) => left.get(r, c));
    if (right.n === 0 && keepEmpty) out.push([...leftRow, ...right.cols.map(() => null)]);
    for (let k = 0; k < right.n; k++) out.push([...leftRow, ...right.cols.map((_, c) => right.get(k, c))]);
  });
  const rc: TCol[] = rightCols ?? it.tbl(a[1], { ...env, frames: [...env.frames, { tbl: left, i: 0 }] }).cols;
  return Tbl.fromRows([...left.cols, ...rc], out);
}

function naturalJoin(it: Interp, a: Node[], env: Env, outer: boolean): Tbl {
  const left = it.tbl(a[0], env);
  const right = it.tbl(a[1], env);
  const pairs: [number, number][] = [];
  left.cols.forEach((lc, li) => {
    const ri = right.cols.findIndex((rc) => rc.name.toLowerCase() === lc.name.toLowerCase() && (rc.table ?? "") === (lc.table ?? ""));
    if (ri >= 0) pairs.push([li, ri]);
  });
  if (pairs.length === 0) throw new DaxError("The two tables have no column in common to join on.");
  const index = new Map<string, number[]>();
  for (let r = 0; r < right.n; r++) {
    const key = tupleKey(pairs.map(([, ri]) => right.get(r, ri)));
    const rows = index.get(key);
    if (rows) rows.push(r);
    else index.set(key, [r]);
  }
  const rightKeep = right.cols.map((_, i) => i).filter((i) => !pairs.some(([, ri]) => ri === i));
  const out: Cell[][] = [];
  for (let r = 0; r < left.n; r++) {
    const leftRow = left.cols.map((_, c) => left.get(r, c));
    const hits = index.get(tupleKey(pairs.map(([li]) => left.get(r, li)))) ?? [];
    if (hits.length === 0 && outer) out.push([...leftRow, ...rightKeep.map(() => null)]);
    for (const h of hits) out.push([...leftRow, ...rightKeep.map((c) => right.get(h, c))]);
  }
  return Tbl.fromRows([...left.cols, ...rightKeep.map((i) => right.cols[i])], out);
}

interface GroupItem {
  cols: ColRt[];
  /** ROLLUPADDISSUBTOTAL: also list the rows where these columns are rolled up, flagged in a column of this name. */
  flag: string | null;
  rollup: boolean;
}

function summarizeColumns(it: Interp, a: Node[], env: Env): Tbl {
  const items: GroupItem[] = [];
  const filters: Node[] = [];
  const measures: { name: string; expr: Node }[] = [];
  for (let i = 0; i < a.length; i++) {
    const n = a[i];
    if (n.t === "col") items.push({ cols: [it.columnOf(n)], flag: null, rollup: false });
    else if (n.t === "call" && (n.name === "ROLLUPADDISSUBTOTAL" || n.name === "ROLLUP" || n.name === "ROLLUPGROUP")) {
      const cols: ColRt[] = [];
      let flag: string | null = null;
      for (const arg of n.args) {
        if (arg.t === "col") cols.push(it.columnOf(arg));
        else if (arg.t === "str") flag = arg.v;
        else if (arg.t === "call" && arg.name === "ROLLUPGROUP") for (const g of arg.args) cols.push(it.columnOf(g));
      }
      items.push({ cols, flag, rollup: true });
    } else if (n.t === "str") {
      if (i + 1 >= a.length) throw new DaxError(`The column "${n.v}" has no expression.`);
      measures.push({ name: n.v, expr: a[i + 1] });
      i++;
    } else if (n.t === "call" && (n.name === "IGNORE" || n.name === "NONVISUAL")) {
      filters.push(n.args[0]);
    } else filters.push(n);
  }
  // The filters outside the visual are applied first; ALLSELECTED goes back to that context.
  const outer = filters.length ? calculateEnv(it, env, filters) : it.transition(env);
  const ctx0 = outer.ctx;
  const shadow = ctx0;

  // Columns of one table that are not rolled up are grouped together: only the combinations the table has are listed (auto-exists), not every pairing of their values.
  interface Unit {
    cols: ColRt[];
    /** Where each of the columns goes in the result. */
    slots: number[];
    flag: string | null;
    rollup: boolean;
  }
  const units: Unit[] = [];
  const unitOfTable = new Map<string, Unit>();
  let slot = 0;
  const slotCols: ColRt[] = [];
  for (const item of items) {
    const slots = item.cols.map((c) => {
      slotCols[slot] = c;
      return slot++;
    });
    if (item.rollup) {
      units.push({ cols: item.cols, slots, flag: item.flag, rollup: true });
      continue;
    }
    const key = item.cols[0].table.lower;
    let unit = unitOfTable.get(key);
    if (!unit) {
      unit = { cols: [], slots: [], flag: null, rollup: false };
      unitOfTable.set(key, unit);
      units.push(unit);
    }
    unit.cols.push(...item.cols);
    unit.slots.push(...slots);
  }

  // The options each unit offers: the rows its columns have in view, and a total row when it is rolled up.
  type Option = { values: Cell[]; total: boolean };
  const options: Option[][] = units.map((unit) => {
    const table = unit.cols[0].table;
    if (unit.cols.some((c) => c.table !== table)) throw new DaxError("The columns of one group have to be from the same table.");
    const ids = ctx0.ids(it.model, table);
    const arrays = unit.cols.map((c) => it.model.valuesOf(c));
    const seen = new Set<string>();
    const rows: Cell[][] = [];
    for (let k = 0; k < ids.length; k++) {
      const row = arrays.map((vs) => (ids[k] >= table.n ? null : vs[ids[k]]));
      const key = tupleKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
    rows.sort((p, q) => {
      for (let c = 0; c < p.length; c++) {
        const d = compareCells(p[c], q[c]);
        if (d) return d;
      }
      return 0;
    });
    // A table that rows of another point at with no match has a blank member; it is listed when any relationship (even one a measure switches on) leaves rows unmatched, and dropped below when nothing is there.
    const hasBlank = rows.some((r) => r.every((v) => v === null));
    // A filter the query applies to one of the columns (FILTER(ALL(col), …)) that leaves BLANK out leaves the blank member out too.
    const blankFiltered = unit.cols.some((c) => {
      const set = ctx0.colFilter(c.table.name, c.name);
      return set !== undefined && !set.has(null);
    });
    const blankPossible = !hasBlank && !blankFiltered && it.model.relationships().some((rel) => rel.one.table === table && rel.kind !== "many-to-many" && rel.hasOrphans);
    if (blankPossible) rows.unshift(unit.cols.map(() => null));
    const out: Option[] = rows.map((values) => ({ values, total: false }));
    if (unit.rollup && unit.flag !== null) out.push({ values: unit.cols.map(() => null), total: true });
    return out;
  });

  const flagUnits = units.map((unit, k) => ({ unit, k })).filter((x) => x.unit.flag !== null);
  const outCols: TCol[] = [
    ...slotCols.map((c) => ({ name: c.name, table: c.table.name, column: c.name, type: c.type })),
    ...flagUnits.map(({ unit }) => ({ name: unit.flag as string, table: null, column: null, type: "boolean" as ColumnType })),
  ];
  const measureValues: Cell[][] = measures.map(() => []);
  const kept: Cell[][] = [];

  const walk = (k: number, chosen: Option[]): void => {
    if (k === units.length) {
      let ctx = ctx0;
      const scope = new Set<string>();
      chosen.forEach((opt, ui) => {
        if (opt.total) return;
        units[ui].cols.forEach((c, ci) => {
          ctx = ctx.withCol(c.table.name, c.name, [norm(opt.values[ci])]);
          scope.add(colKey(c.table.name, c.name));
        });
      });
      const e: Env = { ...outer, ctx, scope, shadow, frames: [] };
      const values = measures.map((m) => it.scalar(m.expr, e));
      if (measures.length > 0 ? values.every((v) => v === null) : !rowExists(it, ctx)) return;
      const row: Cell[] = new Array(slotCols.length + flagUnits.length).fill(null);
      chosen.forEach((opt, ui) => units[ui].slots.forEach((sl, ci) => (row[sl] = opt.values[ci])));
      flagUnits.forEach(({ k: ui }, fi) => (row[slotCols.length + fi] = chosen[ui].total));
      kept.push(row);
      values.forEach((v, mi) => measureValues[mi].push(v));
      return;
    }
    for (const opt of options[k]) walk(k + 1, [...chosen, opt]);
  };
  const total = options.reduce((p, o) => p * Math.max(1, o.length), 1);
  if (total > 2_000_000) throw new DaxError("SUMMARIZECOLUMNS would have to look at more than 2 million combinations of the columns it groups by.");
  walk(0, []);
  const rows = kept;
  const g = outCols.length;
  const cols = [...outCols, ...measures.map((m, k) => tcolOf(m.name, measureValues[k]))];
  return new Tbl(cols, rows.length, (r, c) => (c < g ? rows[r][c] : measureValues[c - g][r]));
}

/** Whether any fact table (a table with a many side) has a row visible: a combination of group-by values exists when something is there for it. */
function rowExists(it: Interp, ctx: Env["ctx"]): boolean {
  const manySides = new Set(it.model.relationships().map((r) => r.many.table));
  if (manySides.size === 0) return true;
  for (const t of manySides) if (ctx.ids(it.model, t).length > 0) return true;
  return false;
}
