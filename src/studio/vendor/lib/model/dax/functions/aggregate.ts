// Aggregations over a column (SUM, AVERAGE, DISTINCTCOUNT…) and the iterators that do the same over an expression evaluated for every row of a table (SUMX, AVERAGEX, RANKX, CONCATENATEX…).

import type { Cell } from "../../types";
import { percentileExc, percentileInc } from "../../../stats/descriptive";
import { DaxError, cellsEqual, compareCells, norm, text, toNumber, type Tbl } from "../value";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

/** The numbers among some cells (a date is a number). */
const numbersOf = (cells: Cell[]): number[] => {
  const out: number[] = [];
  for (const c of cells) {
    if (typeof c === "number") out.push(c);
    else if (typeof c === "boolean") out.push(c ? 1 : 0);
  }
  return out;
};

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sumOfSquares = (xs: number[]): number => {
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) * (b - m), 0);
};
const variance = (xs: number[], sample: boolean): number | null => (xs.length - (sample ? 1 : 0) <= 0 ? null : sumOfSquares(xs) / (xs.length - (sample ? 1 : 0)));
const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** The values of a column in the visible rows. */
function columnCells(it: Interp, node: Node, env: Env): Cell[] {
  return it.visibleValues(env, it.columnOf(node));
}

function numericColumn(it: Interp, node: Node, env: Env, fn: string): Cell[] {
  const col = it.columnOf(node);
  if (col.type === "text") throw new DaxError(`${fn} cannot work with the values in the text column '${col.table.name}'[${col.name}].`);
  return it.visibleValues(env, col);
}

function countOf(cells: Cell[], test: (c: Cell) => boolean): number | null {
  if (cells.length === 0) return null;
  let n = 0;
  for (const c of cells) if (test(c)) n++;
  return n;
}

/** The value of the expression in every row of the table. */
export function valuesPerRow(it: Interp, tableNode: Node, expr: Node, env: Env): Cell[] {
  const t = it.tbl(tableNode, env);
  const out: Cell[] = new Array(t.n);
  it.forRows(t, env, (e, r) => {
    out[r] = it.scalar(expr, e);
  });
  return out;
}

const aggregate = (fn: (xs: number[]) => number | null, name: string): Fn => (it, a, env) => {
  const xs = numbersOf(numericColumn(it, a[0], env, name));
  return xs.length === 0 ? null : fn(xs);
};

const iterate = (fn: (xs: number[], cells: Cell[]) => Cell, rawNumbers = false): Fn => (it, a, env) => {
  const cells = valuesPerRow(it, a[0], a[1], env);
  return fn(rawNumbers ? numbersOf(cells) : numbersOf(cells), cells);
};

export const AGGREGATE: Record<string, Fn> = {
  SUM: aggregate((xs) => xs.reduce((a, b) => a + b, 0), "SUM"),
  AVERAGE: aggregate(mean, "AVERAGE"),
  MEDIAN: aggregate(median, "MEDIAN"),
  "STDEV.S": aggregate((xs) => { const v = variance(xs, true); return v === null ? null : Math.sqrt(v); }, "STDEV.S"),
  "STDEV.P": aggregate((xs) => Math.sqrt(variance(xs, false) as number), "STDEV.P"),
  "VAR.S": aggregate((xs) => variance(xs, true), "VAR.S"),
  "VAR.P": aggregate((xs) => variance(xs, false), "VAR.P"),
  "PERCENTILE.INC": (it, a, env) => {
    const xs = numbersOf(numericColumn(it, a[0], env, "PERCENTILE.INC")).sort((p, q) => p - q);
    return xs.length === 0 ? null : percentileInc(xs, it.num(a[1], env) ?? 0.5);
  },
  "PERCENTILE.EXC": (it, a, env) => {
    const xs = numbersOf(numericColumn(it, a[0], env, "PERCENTILE.EXC")).sort((p, q) => p - q);
    return xs.length === 0 ? null : percentileExc(xs, it.num(a[1], env) ?? 0.5);
  },
  MIN: (it, a, env) => extreme(it, a, env, -1),
  MAX: (it, a, env) => extreme(it, a, env, 1),
  // A count over no rows at all is BLANK, as in DAX (so a visual leaves the cell empty instead of showing 0).
  COUNT: (it, a, env) => countOf(columnCells(it, a[0], env), (c) => typeof c === "number" || typeof c === "boolean"),
  COUNTA: (it, a, env) => countOf(columnCells(it, a[0], env), (c) => c !== null),
  COUNTBLANK: (it, a, env) => countOf(columnCells(it, a[0], env), (c) => c === null || c === ""),
  COUNTROWS: (it, a, env) => {
    if (a.length === 0) throw new DaxError("COUNTROWS needs a table.");
    const n = it.tbl(a[0], env).n;
    return n === 0 ? (it.model.def.countRowsOfNothing === "zero" ? 0 : null) : n;
  },
  DISTINCTCOUNT: (it, a, env) => {
    const cells = columnCells(it, a[0], env);
    return cells.length === 0 ? null : new Set(cells.map(norm)).size;
  },
  DISTINCTCOUNTNOBLANK: (it, a, env) => {
    const cells = columnCells(it, a[0], env);
    return cells.length === 0 ? null : new Set(cells.filter((c) => c !== null).map(norm)).size;
  },
  APPROXIMATEDISTINCTCOUNT: (it, a, env) => {
    const cells = columnCells(it, a[0], env);
    return cells.length === 0 ? null : new Set(cells.map(norm)).size;
  },

  SUMX: iterate((xs) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0))),
  AVERAGEX: iterate((xs) => (xs.length === 0 ? null : mean(xs))),
  MEDIANX: iterate((xs) => median(xs)),
  PRODUCTX: iterate((xs) => (xs.length === 0 ? null : xs.reduce((a, b) => a * b, 1))),
  GEOMEAN: (it, a, env) => {
    const xs = numbersOf(numericColumn(it, a[0], env, "GEOMEAN"));
    if (xs.length === 0) return null;
    if (xs.some((x) => x <= 0)) throw new DaxError("GEOMEAN needs numbers above zero.");
    return Math.exp(mean(xs.map(Math.log)));
  },
  GEOMEANX: iterate((xs) => (xs.length === 0 ? null : Math.exp(mean(xs.map(Math.log))))),
  "STDEVX.S": iterate((xs) => { const v = variance(xs, true); return v === null ? null : Math.sqrt(v); }),
  "STDEVX.P": iterate((xs) => { const v = variance(xs, false); return v === null ? null : Math.sqrt(v); }),
  "VARX.S": iterate((xs) => variance(xs, true)),
  "VARX.P": iterate((xs) => variance(xs, false)),
  COUNTX: iterate((_xs, cells) => countOf(cells, (c) => typeof c === "number" || typeof c === "boolean")),
  COUNTAX: iterate((_xs, cells) => countOf(cells, (c) => c !== null)),
  MINX: (it, a, env) => pick(valuesPerRow(it, a[0], a[1], env), -1),
  MAXX: (it, a, env) => pick(valuesPerRow(it, a[0], a[1], env), 1),
  "PERCENTILEX.INC": (it, a, env) => {
    const xs = numbersOf(valuesPerRow(it, a[0], a[1], env)).sort((p, q) => p - q);
    return xs.length === 0 ? null : percentileInc(xs, it.num(a[2], env) ?? 0.5);
  },
  "PERCENTILEX.EXC": (it, a, env) => {
    const xs = numbersOf(valuesPerRow(it, a[0], a[1], env)).sort((p, q) => p - q);
    return xs.length === 0 ? null : percentileExc(xs, it.num(a[2], env) ?? 0.5);
  },
  CONCATENATEX: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const delimiter = absent(a, 2) ? "" : it.str(a[2], env);
    const rows: { value: string; keys: Cell[] }[] = [];
    // The order: pairs of (expression, ASC|DESC) after the delimiter.
    const orderings: { expr: Node; desc: boolean }[] = [];
    for (let i = 3; i < a.length; i += 2) {
      const dir = a[i + 1];
      const desc = dir && dir.t !== "empty" && ((dir.t === "ident" && dir.name.toUpperCase() === "DESC") || (dir.t === "num" && dir.v === 0));
      orderings.push({ expr: a[i], desc: !!desc });
    }
    it.forRows(t, env, (e) => {
      rows.push({ value: it.str(a[1], e), keys: orderings.map((o) => it.scalar(o.expr, e)) });
    });
    if (orderings.length) {
      rows.sort((p, q) => {
        for (let i = 0; i < orderings.length; i++) {
          const c = compareCells(p.keys[i], q.keys[i]);
          if (c) return orderings[i].desc ? -c : c;
        }
        return 0;
      });
    }
    return rows.map((r) => r.value).join(delimiter);
  },
  RANKX: (it, a, env) => rankx(it, a, env),
};

/** The smallest (-1) or largest (1) of the non-blank cells. */
function pick(cells: Cell[], direction: -1 | 1): Cell {
  let best: Cell = null;
  for (const c of cells) {
    if (c === null) continue;
    if (best === null || compareCells(c, best) * direction > 0) best = c;
  }
  return best;
}

function extreme(it: Interp, a: Node[], env: Env, direction: -1 | 1): Cell {
  if (a.length === 2) {
    const x = it.scalar(a[0], env);
    const y = it.scalar(a[1], env);
    if (x === null) return y;
    if (y === null) return x;
    return compareCells(x, y) * direction >= 0 ? x : y;
  }
  return pick(columnCells(it, a[0], env), direction);
}

function rankx(it: Interp, a: Node[], env: Env): Cell {
  const t: Tbl = it.tbl(a[0], env);
  const order = absent(a, 3) ? "desc" : (a[3].t === "ident" ? a[3].name.toLowerCase() : a[3].t === "num" ? (a[3].v === 0 ? "desc" : "asc") : "desc");
  const dense = !absent(a, 4) && a[4].t === "ident" && a[4].name.toUpperCase() === "DENSE";
  const keys = valuesPerRow(it, a[0], a[1], env);
  const value = absent(a, 2) ? it.scalar(a[1], env) : it.scalar(a[2], env);
  if (value === null) return null;
  const v = typeof value === "number" ? value : (toNumber(value) ?? value);
  const better = (k: Cell): boolean => {
    if (k === null) return false;
    const c = compareCells(k, v as Cell);
    return order === "asc" ? c < 0 : c > 0;
  };
  if (dense) {
    const set = new Map<string, true>();
    for (const k of keys) if (better(k)) set.set(text(norm(k)), true);
    return set.size + 1;
  }
  void t;
  let count = 0;
  for (const k of keys) if (better(k)) count++;
  void cellsEqual;
  return count + 1;
}
