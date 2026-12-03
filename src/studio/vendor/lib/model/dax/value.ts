// The values the DAX interpreter passes around: a scalar (a number, text, a boolean, or BLANK = null) or a table. Tables remember which model column each of their columns came from
// (its lineage), because that is what lets a table used as a filter know which columns to filter.

import type { Cell, ColumnType } from "../types";

export class DaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaxError";
  }
}

export interface TCol {
  /** The name a query shows: the column's own name, or the name given in ADDCOLUMNS. */
  name: string;
  /** The model table and column it came from; null for a calculated column. */
  table: string | null;
  column: string | null;
  type: ColumnType;
}

/** A table value: columns, and rows read through a function so a model table does not have to be copied to be iterated. */
export class Tbl {
  /** Set on the dates a time-intelligence function returns: used as a filter, they replace every filter on the whole date table, not only on the date column. */
  tag: { clearTable?: string } | null = null;

  constructor(
    readonly cols: TCol[],
    readonly n: number,
    private readonly read: (row: number, col: number) => Cell,
    /** Set when the rows are rows of one model table (every column of it): `ids` are the row numbers there. */
    readonly base: { table: string; ids: ArrayLike<number> } | null = null,
  ) {}

  get(row: number, col: number): Cell {
    return this.read(row, col);
  }

  static fromRows(cols: TCol[], rows: Cell[][]): Tbl {
    return new Tbl(cols, rows.length, (r, c) => rows[r][c]);
  }

  /** The index of a column by name (case-insensitive), optionally of one table. -1 when there is none. */
  indexOf(name: string, table?: string | null): number {
    const lower = name.toLowerCase();
    const t = table?.toLowerCase();
    for (let i = 0; i < this.cols.length; i++) {
      const c = this.cols[i];
      if (c.name.toLowerCase() !== lower && (c.column ?? "").toLowerCase() !== lower) continue;
      if (t !== undefined && (c.table ?? "").toLowerCase() !== t) continue;
      return i;
    }
    return -1;
  }

  rows(): Cell[][] {
    const out: Cell[][] = [];
    for (let r = 0; r < this.n; r++) {
      const row: Cell[] = [];
      for (let c = 0; c < this.cols.length; c++) row.push(this.read(r, c));
      out.push(row);
    }
    return out;
  }

  /** A table of the chosen rows, in that order. */
  pick(rows: ArrayLike<number>): Tbl {
    const ids = this.base ? Array.from({ length: rows.length }, (_, i) => (this.base as { ids: ArrayLike<number> }).ids[rows[i]]) : null;
    return new Tbl(this.cols, rows.length, (r, c) => this.read(rows[r], c), this.base && ids ? { table: this.base.table, ids } : null);
  }
}

export type Value = Cell | Tbl;

export const isTbl = (v: Value): v is Tbl => v instanceof Tbl;

/** What two cells have to share to be "the same value": text compares without regard to capitals, as in DAX. */
export function norm(c: Cell): Cell {
  return typeof c === "string" ? c.toLowerCase() : c;
}

/** A key for a row of values (for grouping and set membership). */
export function tupleKey(cells: Cell[]): string {
  let out = "";
  for (let i = 0; i < cells.length; i++) {
    const c = norm(cells[i]);
    out += (i ? "\u0001" : "") + (c === null ? "\u0000" : typeof c === "string" ? `s${c}` : typeof c === "boolean" ? `b${c ? 1 : 0}` : `n${c}`);
  }
  return out;
}

/** The order DAX sorts by: BLANK first, then numbers, then text (without regard to capitals), then booleans. */
export function compareCells(a: Cell, b: Cell): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const rank = (v: Cell): number => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return Number(a) - Number(b);
}

export function toNumber(v: Cell): number | null {
  if (v === null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t.replace(/,/g, ""));
  return Number.isNaN(n) ? null : n;
}

export function toBool(v: Cell): boolean {
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const t = v.toLowerCase();
  if (t === "true") return true;
  if (t === "false") return false;
  throw new DaxError(`The text "${v}" cannot be used as TRUE or FALSE.`);
}

export function text(v: Cell): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e12) / 1e12);
  return v;
}

/** DAX's "=": BLANK equals 0 and "", text is compared without regard to capitals. */
export function cellsEqual(a: Cell, b: Cell): boolean {
  if (a === null && b === null) return true;
  if (a === null) return b === 0 || b === "" || b === false;
  if (b === null) return a === 0 || a === "" || a === false;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  if (typeof a === typeof b) return a === b;
  throw new DaxError(`Cannot compare a ${typeof a} with a ${typeof b}.`);
}

/** Less-than for "<", ">", "<=", ">=". */
export function cellsCompare(a: Cell, b: Cell): number {
  const x = a ?? (typeof b === "string" ? "" : typeof b === "boolean" ? false : 0);
  const y = b ?? (typeof a === "string" ? "" : typeof a === "boolean" ? false : 0);
  if (typeof x === "string" && typeof y === "string") return compareCells(x, y);
  if (typeof x === typeof y) return Number(x) - Number(y);
  throw new DaxError(`Cannot compare a ${typeof x} with a ${typeof y}.`);
}
