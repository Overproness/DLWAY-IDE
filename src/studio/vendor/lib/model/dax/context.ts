// The filter context: which rows of each table are visible right now. A measure is evaluated in one; CALCULATE makes a new one from the one it is in.
//
// A context keeps three kinds of restriction apart, because DAX treats them differently:
//   - column filters ("Customer[region] is East"): CALCULATE replaces the filter a column has, it does not add to it (but two filter arguments of one CALCULATE on the same column intersect);
//   - row masks (the one row an iteration is on, or the rows of a table used as a filter);
//   - security filters (a role's row filters): nothing in a formula can remove them.
// The visible rows of every table are worked out from those by following the active relationships: a filter on a dimension flows to the rows of the facts that point at it, and to the
// other way only through a relationship that filters both ways. A fact row whose key matches nothing belongs to a blank member of the dimension, the "(Blank)" a visual shows.

import type { Cell, CrossFilter } from "../types";
import { ColRt, RelRt, TableRt, type Model } from "../model";

/** One flag per row of a table, and one more at the end for the blank member. */
export type Mask = Uint8Array;

const colKey = (table: string, column: string): string => `${table.toLowerCase()}\u0000${column.toLowerCase()}`;

/** What one CALCULATE's own filter arguments have set so far: the columns (by `colKey` of helpers.ts) and the tables (lower-cased) whose rows they restrict. */
export interface Touched {
  cols: Set<string>;
  rows: Set<string>;
}

export interface Resolved {
  /** Visible rows by lower-cased table name; absent or null means nothing restricts the table. */
  vis: Map<string, Mask | null>;
  rels: { rel: RelRt; oneToMany: boolean; manyToOne: boolean }[];
}

export class FilterCtx {
  private resolved?: Resolved;
  private resolvedFor?: Model;
  private idCache = new Map<string, Int32Array>();

  constructor(
    readonly cols: ReadonlyMap<string, ReadonlySet<Cell>> = new Map(),
    readonly rows: ReadonlyMap<string, Mask> = new Map(),
    readonly security: ReadonlyMap<string, Mask> = new Map(),
    readonly relUse: ReadonlySet<string> = new Set(),
    /** Per relationship id: how it filters here, overriding the model (CROSSFILTER). */
    readonly cross: ReadonlyMap<string, CrossFilter | "none"> = new Map(),
    /** Relationship ids switched off for this evaluation. */
    readonly relOff: ReadonlySet<string> = new Set(),
  ) {}

  private copy(patch: Partial<{ cols: Map<string, Set<Cell>>; rows: Map<string, Mask>; security: Map<string, Mask>; relUse: Set<string>; cross: Map<string, CrossFilter | "none">; relOff: Set<string> }>): FilterCtx {
    return new FilterCtx(patch.cols ?? this.cols, patch.rows ?? this.rows, patch.security ?? this.security, patch.relUse ?? this.relUse, patch.cross ?? this.cross, patch.relOff ?? this.relOff);
  }

  // ---- changing a context: always a new one ----------------------------------------------------------------------------------------------

  /** The column keeps only these values (replacing any filter it had). */
  withCol(table: string, column: string, values: Iterable<Cell>): FilterCtx {
    const cols = new Map(this.cols as Map<string, Set<Cell>>);
    cols.set(colKey(table, column), new Set(values));
    return this.copy({ cols });
  }

  /** The column keeps the values it had and these (KEEPFILTERS). */
  intersectCol(table: string, column: string, values: Iterable<Cell>): FilterCtx {
    const key = colKey(table, column);
    const have = this.cols.get(key);
    const next = new Set<Cell>();
    for (const v of values) if (!have || have.has(v)) next.add(v);
    const cols = new Map(this.cols as Map<string, Set<Cell>>);
    cols.set(key, next);
    return this.copy({ cols });
  }

  withoutCol(table: string, column: string): FilterCtx {
    const key = colKey(table, column);
    if (!this.cols.has(key)) return this;
    const cols = new Map(this.cols as Map<string, Set<Cell>>);
    cols.delete(key);
    return this.copy({ cols });
  }

  /** Every column filter and row mask of the table goes (not the security filter). */
  withoutTable(table: string): FilterCtx {
    const prefix = `${table.toLowerCase()}\u0000`;
    let cols: Map<string, Set<Cell>> | undefined;
    for (const k of this.cols.keys()) {
      if (k.startsWith(prefix)) {
        cols ??= new Map(this.cols as Map<string, Set<Cell>>);
        cols.delete(k);
      }
    }
    const rows = this.rows.has(table.toLowerCase()) ? new Map(this.rows as Map<string, Mask>) : undefined;
    rows?.delete(table.toLowerCase());
    return !cols && !rows ? this : this.copy({ cols, rows });
  }

  /** Like withoutTable, but what the same CALCULATE's earlier filter arguments set stays: the columns in `keepCols` (by `colKey`), and the row mask when `keepRows` (its filter arguments intersect, they do not replace one another). */
  withoutTableExcept(table: string, keepCols: ReadonlySet<string>, keepRows: boolean): FilterCtx {
    const prefix = `${table.toLowerCase()}\u0000`;
    let cols: Map<string, Set<Cell>> | undefined;
    for (const k of this.cols.keys()) {
      if (k.startsWith(prefix) && !keepCols.has(k)) {
        cols ??= new Map(this.cols as Map<string, Set<Cell>>);
        cols.delete(k);
      }
    }
    const rows = !keepRows && this.rows.has(table.toLowerCase()) ? new Map(this.rows as Map<string, Mask>) : undefined;
    rows?.delete(table.toLowerCase());
    return !cols && !rows ? this : this.copy({ cols, rows });
  }

  /** Only these rows of the table (added to what it already restricts). */
  withRows(table: string, mask: Mask): FilterCtx {
    const key = table.toLowerCase();
    const have = this.rows.get(key);
    const rows = new Map(this.rows as Map<string, Mask>);
    rows.set(key, have ? and(have, mask) : mask);
    return this.copy({ rows });
  }

  /** Only these rows of the table, whatever restricted it before. */
  replaceRows(table: string, mask: Mask): FilterCtx {
    return this.withoutTable(table).withRows(table, mask);
  }

  withSecurity(table: string, mask: Mask): FilterCtx {
    const key = table.toLowerCase();
    const have = this.security.get(key);
    const security = new Map(this.security as Map<string, Mask>);
    security.set(key, have ? and(have, mask) : mask);
    return this.copy({ security });
  }

  /** No column filter or row mask anywhere (ALL() / REMOVEFILTERS()). */
  cleared(): FilterCtx {
    return new FilterCtx(new Map(), new Map(), this.security, this.relUse, this.cross, this.relOff);
  }

  useRelationship(id: string, disable: string[]): FilterCtx {
    const relUse = new Set(this.relUse);
    relUse.add(id);
    const relOff = new Set(this.relOff);
    for (const d of disable) relOff.add(d);
    relOff.delete(id);
    return this.copy({ relUse, relOff });
  }

  crossFilter(id: string, how: CrossFilter | "none"): FilterCtx {
    const cross = new Map(this.cross as Map<string, CrossFilter | "none">);
    cross.set(id, how);
    return this.copy({ cross });
  }

  // ---- reading a context -----------------------------------------------------------------------------------------------------------------

  hasColFilter(table: string, column: string): boolean {
    return this.cols.has(colKey(table, column));
  }

  colFilter(table: string, column: string): ReadonlySet<Cell> | undefined {
    return this.cols.get(colKey(table, column));
  }

  /** Whether any column of the table is filtered directly. */
  hasTableFilter(table: string): boolean {
    const prefix = `${table.toLowerCase()}\u0000`;
    for (const k of this.cols.keys()) if (k.startsWith(prefix)) return true;
    return this.rows.has(table.toLowerCase());
  }

  /** Visible rows by table, after the filters have flowed along the relationships. */
  resolve(model: Model): Resolved {
    if (this.resolved && this.resolvedFor === model) return this.resolved;
    const vis = new Map<string, Mask | null>();
    const direct = (t: TableRt): Mask | null => {
      let mask: Mask | null = null;
      const prefix = `${t.lower}\u0000`;
      for (const [k, set] of this.cols) {
        if (!k.startsWith(prefix)) continue;
        const col = t.column(k.slice(prefix.length));
        if (!col) continue;
        mask = mask ? and(mask, columnMask(col, set)) : columnMask(col, set);
      }
      const r = this.rows.get(t.lower);
      if (r) mask = mask ? and(mask, r) : r;
      const s = this.security.get(t.lower);
      if (s) mask = mask ? and(mask, s) : s;
      return mask;
    };
    for (const t of model.tables.values()) {
      const m = direct(t);
      if (m) vis.set(t.lower, m);
    }

    // Which relationships work here, and in which directions.
    const rels = this.effectiveRelationships(model);
    // Flow the restrictions along them until nothing changes. A relationship that filters both ways can hand a restriction back, which only ever removes rows, so this stops.
    for (let round = 0; round < rels.length * 2 + 2; round++) {
      let changed = false;
      for (const { rel, oneToMany, manyToOne } of rels) {
        const one = rel.one.table;
        const many = rel.many.table;
        if (oneToMany) changed = pushFilter(model, vis, rel, one, many, true) || changed;
        if (manyToOne) changed = pushFilter(model, vis, rel, many, one, false) || changed;
      }
      if (!changed) break;
    }
    this.resolved = { vis, rels };
    this.resolvedFor = model;
    return this.resolved;
  }

  /** The relationships in force, with the directions each filters in. */
  effectiveRelationships(model: Model): { rel: RelRt; oneToMany: boolean; manyToOne: boolean }[] {
    const all = model.relationships();
    // USERELATIONSHIP switches one on, and switches off the active one between the same two tables.
    const used = all.filter((r) => this.relUse.has(r.id));
    const out: { rel: RelRt; oneToMany: boolean; manyToOne: boolean }[] = [];
    for (const rel of all) {
      let on = rel.active || this.relUse.has(rel.id);
      if (this.relOff.has(rel.id)) on = false;
      if (on && rel.active && !this.relUse.has(rel.id)) {
        const pair = (r: RelRt): string => [r.many.table.lower, r.one.table.lower].sort().join("|");
        if (used.some((u) => u.id !== rel.id && pair(u) === pair(rel))) on = false;
      }
      if (!on) continue;
      const how = this.cross.get(rel.id) ?? rel.crossFilter;
      if (how === "none") continue;
      out.push({ rel, oneToMany: true, manyToOne: how === "both" || rel.kind === "one-to-one" });
    }
    return out;
  }

  /** The visible rows of a table as a list of row numbers (the blank member is `table.n`, present only when something points at it). */
  ids(model: Model, table: TableRt): Int32Array {
    const cached = this.idCache.get(table.lower);
    if (cached) return cached;
    const { vis } = this.resolve(model);
    const mask = vis.get(table.lower) ?? null;
    const blank = this.blankVisible(model, table);
    let out: Int32Array;
    if (!mask) {
      if (!blank) out = table.allIds();
      else {
        out = new Int32Array(table.n + 1);
        for (let i = 0; i <= table.n; i++) out[i] = i;
      }
    } else {
      const list: number[] = [];
      for (let i = 0; i < table.n; i++) if (mask[i]) list.push(i);
      if (blank && mask[table.n]) list.push(table.n);
      out = Int32Array.from(list);
    }
    this.idCache.set(table.lower, out);
    return out;
  }

  /** Whether the table has a blank member in view: rows of a table pointing at it have no match, and the blank member is not filtered out. Where the relationship filters this way (the many side narrows the one side) the blank
   *  member needs an unmatched row in view; where it does not, an unfiltered table keeps its blank member. */
  blankVisible(model: Model, table: TableRt): boolean {
    const { vis, rels } = this.resolve(model);
    const mask = vis.get(table.lower) ?? null;
    if (mask && !mask[table.n]) return false;
    for (const { rel, manyToOne } of rels) {
      if (rel.one.table !== table || rel.kind === "many-to-many" || !rel.hasOrphans) continue;
      if (!manyToOne) return true;
      const manyMask = vis.get(rel.many.table.lower) ?? null;
      if (!manyMask) return true;
      for (const r of rel.orphans) if (manyMask[r]) return true;
    }
    return false;
  }

  /** The blank member could exist in this table at all, ignoring what is filtered (ALL of a column lists it). */
  blankExists(model: Model, table: TableRt): boolean {
    return this.effectiveRelationships(model).some(({ rel }) => rel.one.table === table && rel.kind !== "many-to-many" && rel.hasOrphans);
  }
}

function and(a: Mask, b: Mask): Mask {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] & b[i];
  return out;
}

/** The rows of a column whose value is one of `values` (text without regard to capitals); the blank member when BLANK is in it. */
export function columnMask(col: ColRt, values: ReadonlySet<Cell>): Mask {
  const keys = col.keys();
  const n = col.table.n;
  const mask = new Uint8Array(n + 1);
  for (let i = 0; i < n; i++) if (values.has(keys[i])) mask[i] = 1;
  mask[n] = values.has(null) ? 1 : 0;
  return mask;
}

export function maskOfIds(n: number, ids: Iterable<number>): Mask {
  const mask = new Uint8Array(n + 1);
  for (const id of ids) if (id >= 0 && id <= n) mask[id] = 1;
  return mask;
}

/** Carries the restriction on `from` over to `to` along one relationship. Returns whether `to` got narrower. */
export function pushFilter(model: Model, vis: Map<string, Mask | null>, rel: RelRt, from: TableRt, to: TableRt, oneToMany: boolean): boolean {
  const src = vis.get(from.lower);
  if (!src) return false;
  const have = vis.get(to.lower) ?? null;
  let image: Mask;
  if (rel.kind === "many-to-many") {
    // Rows of the target whose key matches the key of a visible source row.
    const srcCol = from === rel.one.table ? rel.one : rel.many;
    const dstCol = from === rel.one.table ? rel.many : rel.one;
    const keys = new Set<Cell>();
    const sk = srcCol.keys();
    for (let i = 0; i < from.n; i++) if (src[i] && sk[i] !== null) keys.add(sk[i]);
    image = new Uint8Array(to.n + 1);
    const dk = dstCol.keys();
    for (let i = 0; i < to.n; i++) if (keys.has(dk[i])) image[i] = 1;
    image[to.n] = src[from.n];
  } else if (oneToMany) {
    // The one side filters the many side: a many row stays when the row it points at stays; a row with no match points at the blank member.
    const m2o = rel.m2o;
    image = new Uint8Array(to.n + 1);
    for (let i = 0; i < to.n; i++) image[i] = src[m2o[i]];
    image[to.n] = src[from.n];
  } else {
    // The many side filters the one side: a one row stays when some visible many row points at it.
    const m2o = rel.m2o;
    image = new Uint8Array(to.n + 1);
    for (let i = 0; i < from.n; i++) if (src[i]) image[m2o[i]] = 1;
  }
  const next = have ? and(have, image) : image;
  if (have) {
    let same = true;
    for (let i = 0; i < next.length; i++) {
      if (next[i] !== have[i]) {
        same = false;
        break;
      }
    }
    if (same) return false;
  }
  vis.set(to.lower, next);
  void model;
  return true;
}
