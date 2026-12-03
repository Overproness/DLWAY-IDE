// Time intelligence: DATESYTD, TOTALYTD, SAMEPERIODLASTYEAR, DATEADD, PARALLELPERIOD, PREVIOUSMONTH, DATESINPERIOD, STARTOFMONTH, FIRSTNONBLANK, CLOSINGBALANCEMONTH…
// They read the dates in view in the filter context and return a table of dates, which CALCULATE uses as a filter. A table of dates from here also lifts every other filter on the date table, as in DAX
// with a marked date table, so a month filter does not stop a year-to-date from reaching back to January.

import type { Cell } from "../../types";
import type { ColRt } from "../../model";
import { DaxError, Tbl, compareCells, type TCol } from "../value";
import {
  addMonths,
  endOfMonth,
  endOfQuarter,
  endOfYear,
  serialFromYmd,
  shift,
  startOfMonth,
  startOfQuarter,
  startOfYear,
  ymdOf,
  type Interval,
} from "../dates";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";
import { dateArg, intervalArg } from "./datetime";
import { calculateEnv } from "./filter";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

const allDatesCache = new WeakMap<Cell[], number[]>();

/** Every date the date column has, once each, in order. */
function allDates(it: Interp, col: ColRt): number[] {
  const values = it.model.valuesOf(col);
  let out = allDatesCache.get(values);
  if (!out) {
    const set = new Set<number>();
    for (const v of values) if (typeof v === "number") set.add(Math.floor(v));
    out = [...set].sort((a, b) => a - b);
    allDatesCache.set(values, out);
  }
  return out;
}

interface DateSource {
  col: ColRt;
  /** The dates in view, in order. */
  visible: number[];
}

/** A date column, or a table whose first column is one, read in the current context. */
function dateSource(it: Interp, node: Node, env: Env): DateSource {
  if (node.t === "col") {
    const col = it.columnOf(node);
    const visible = it.visibleValues(env, col).filter((v): v is number => typeof v === "number").map(Math.floor);
    return { col, visible: [...new Set(visible)].sort((a, b) => a - b) };
  }
  const t = it.tbl(node, env);
  const lineage = t.cols[0];
  if (!lineage?.table || !lineage.column) throw new DaxError("The dates have to come from a date column of the model.");
  const col = it.model.column(lineage.table, lineage.column);
  const visible: number[] = [];
  for (let r = 0; r < t.n; r++) {
    const v = t.get(r, 0);
    if (typeof v === "number") visible.push(Math.floor(v));
  }
  return { col, visible: [...new Set(visible)].sort((a, b) => a - b) };
}

function datesTable(it: Interp, col: ColRt, dates: number[]): Tbl {
  const cols: TCol[] = [{ name: col.name, table: col.table.name, column: col.name, type: "date" }];
  const t = new Tbl(cols, dates.length, (r) => dates[r] as Cell);
  t.tag = { clearTable: col.table.name };
  void it;
  return t;
}

const between = (it: Interp, col: ColRt, from: number, to: number): Tbl => datesTable(it, col, allDates(it, col).filter((d) => d >= from && d <= to));

/** "3-31", "6/30" or "12-31": the last day of the fiscal year. */
function yearEndArg(it: Interp, node: Node | undefined, env: Env): { m: number; d: number } {
  if (!node || node.t === "empty") return { m: 12, d: 31 };
  const s = it.str(node, env).trim();
  const m = /^(\d{1,2})\s*[-/]\s*(\d{1,2})$/.exec(s);
  if (!m) throw new DaxError(`"${s}" is not a year end date; write it like "6-30" or "3/31".`);
  let month = +m[1];
  let day = +m[2];
  if (month > 12 && day <= 12) [month, day] = [day, month];
  return { m: month, d: day };
}

/** The first day of the fiscal year a date falls in. */
function fiscalYearStart(date: number, end: { m: number; d: number }): number {
  const { y, m, d } = ymdOf(date);
  const endYear = m < end.m || (m === end.m && d <= end.d) ? y : y + 1;
  return serialFromYmd(endYear - 1, end.m, end.d) + 1;
}

const maxOf = (xs: number[]): number | null => (xs.length ? xs[xs.length - 1] : null);

function toDate(it: Interp, node: Node | undefined, env: Env): number | null {
  return node && node.t !== "empty" ? dateArg(it, node, env) : null;
}

function periodStart(unit: "month" | "quarter" | "year", d: number): number {
  return unit === "month" ? startOfMonth(d) : unit === "quarter" ? startOfQuarter(d) : startOfYear(d);
}
function periodEnd(unit: "month" | "quarter" | "year", d: number): number {
  return unit === "month" ? endOfMonth(d) : unit === "quarter" ? endOfQuarter(d) : endOfYear(d);
}

/** DATEADD / SAMEPERIODLASTYEAR: the dates in view moved by n intervals. */
function dateAdd(it: Interp, src: DateSource, n: number, unit: Interval): Tbl {
  const moved = new Set<number>();
  for (const d of src.visible) moved.add(Math.floor(shift(d, n, unit)));
  return datesTable(it, src.col, allDates(it, src.col).filter((d) => moved.has(d)));
}

/** PARALLELPERIOD: the dates in view moved by n intervals, widened to whole periods. */
function parallelPeriod(it: Interp, src: DateSource, n: number, unit: Interval): Tbl {
  if (unit !== "month" && unit !== "quarter" && unit !== "year") return dateAdd(it, src, n, unit);
  if (src.visible.length === 0) return datesTable(it, src.col, []);
  const ranges = new Map<number, [number, number]>();
  for (const d of src.visible) {
    const s = shift(d, n, unit);
    const from = periodStart(unit, s);
    ranges.set(from, [from, periodEnd(unit, s)]);
  }
  const list = [...ranges.values()];
  return datesTable(it, src.col, allDates(it, src.col).filter((d) => list.some(([a, b]) => d >= a && d <= b)));
}

function previousOrNext(it: Interp, a: Node[], env: Env, unit: "month" | "quarter" | "year", direction: -1 | 1): Tbl {
  const src = dateSource(it, a[0], env);
  if (src.visible.length === 0) return datesTable(it, src.col, []);
  if (unit === "year" && !absent(a, 1)) {
    const end = yearEndArg(it, a[1], env);
    const anchor = direction < 0 ? src.visible[0] : (maxOf(src.visible) as number);
    const start = fiscalYearStart(anchor, end);
    const from = direction < 0 ? addMonths(start, -12) : addMonths(start, 12);
    return between(it, src.col, from, addMonths(from, 12) - 1);
  }
  const anchor = direction < 0 ? src.visible[0] : (maxOf(src.visible) as number);
  const target = shift(anchor, direction, unit);
  return between(it, src.col, periodStart(unit, target), periodEnd(unit, target));
}

function startEnd(it: Interp, a: Node[], env: Env, unit: "month" | "quarter" | "year", which: "start" | "end"): Tbl {
  const src = dateSource(it, a[0], env);
  if (src.visible.length === 0) return datesTable(it, src.col, []);
  if (which === "start") {
    const first = src.visible[0];
    const to = periodEnd(unit, first);
    const within = src.visible.filter((d) => d <= to);
    return datesTable(it, src.col, [within[0]]);
  }
  const last = maxOf(src.visible) as number;
  const from = periodStart(unit, last);
  const within = src.visible.filter((d) => d >= from);
  return datesTable(it, src.col, [maxOf(within) as number]);
}

function toDatePeriod(it: Interp, a: Node[], env: Env, unit: "year" | "quarter" | "month"): Tbl {
  const src = dateSource(it, a[0], env);
  const last = maxOf(src.visible);
  if (last === null) return datesTable(it, src.col, []);
  const start = unit === "year" ? fiscalYearStart(last, yearEndArg(it, a[1], env)) : periodStart(unit, last);
  return between(it, src.col, start, last);
}

/** TOTALYTD(expr, dates, [filter], [yearEnd]) and its relatives: CALCULATE with the dates of the period so far. */
function totalToDate(unit: "year" | "quarter" | "month"): Fn {
  return (it, a, env) => {
    // TOTALYTD(expr, dates, [filter], [yearEnd]); a text as the third argument is the year end ("3-31"). TOTALQTD and TOTALMTD have no year end.
    const third = a[2] && a[2].t !== "empty" ? a[2] : null;
    const thirdIsYearEnd = unit === "year" && third?.t === "str";
    const filterNode = third && !thirdIsYearEnd ? third : null;
    const yearEnd = unit === "year" ? (thirdIsYearEnd ? third : a.length > 3 ? a[3] : undefined) : undefined;
    const dates = toDatePeriod(it, [a[1], ...(yearEnd ? [yearEnd] : [])], env, unit);
    const inner = calculateEnv(it, env, filterNode ? [filterNode] : []);
    const withDates: Env = { ...inner, ctx: applyDates(it, inner.ctx, dates) };
    return it.eval(a[0], withDates);
  };
}

function applyDates(it: Interp, ctx: Env["ctx"], dates: Tbl): Env["ctx"] {
  const col = dates.cols[0];
  let out = ctx;
  if (dates.tag?.clearTable) out = out.withoutTable(dates.tag.clearTable);
  const values = new Set<Cell>();
  for (let r = 0; r < dates.n; r++) values.add(dates.get(r, 0));
  void it;
  return out.withCol(col.table as string, col.column as string, values);
}

/** CLOSINGBALANCE… and OPENINGBALANCE…: the expression at the last date of the period (or the day before its first). */
function balance(kind: "closing" | "opening", unit: "month" | "quarter" | "year"): Fn {
  return (it, a, env) => {
    const filterNode = a[2] && a[2].t !== "empty" ? a[2] : null;
    const src = dateSource(it, a[1], env);
    const inner = calculateEnv(it, env, filterNode ? [filterNode] : []);
    let date: number | null = null;
    if (src.visible.length) {
      if (kind === "closing") {
        const last = maxOf(src.visible) as number;
        const from = periodStart(unit, last);
        date = maxOf(src.visible.filter((d) => d >= from));
      } else {
        const first = src.visible[0];
        const to = periodEnd(unit, first);
        const firstOfPeriod = src.visible.filter((d) => d <= to)[0];
        const all = allDates(it, src.col);
        const before = all.filter((d) => d < firstOfPeriod);
        date = maxOf(before);
      }
    }
    const dates = datesTable(it, src.col, date === null ? [] : [date]);
    return it.eval(a[0], { ...inner, ctx: applyDates(it, inner.ctx, dates) });
  };
}

function firstLastNonBlank(which: "first" | "last", asValue: boolean): Fn {
  return (it, a, env) => {
    const col = it.columnOf(a[0]);
    const distinct = it.sortCells(it.distinct(it.visibleValues(env, col)));
    const ordered = which === "first" ? distinct : [...distinct].reverse();
    const lineage: TCol = { name: col.name, table: col.table.name, column: col.name, type: col.type };
    for (const v of ordered) {
      const t = Tbl.fromRows([lineage], [[v]]);
      let value: Cell = null;
      it.forRows(t, env, (e) => {
        value = it.scalar(a[1], it.transition(e));
      });
      if (value !== null) {
        if (asValue) return value;
        const out = Tbl.fromRows([lineage], [[v]]);
        return out;
      }
    }
    return asValue ? (absent(a, 2) ? null : it.scalar(a[2], env)) : Tbl.fromRows([lineage], []);
  };
}

export const TIME_FUNCTIONS: Record<string, Fn> = {
  DATESYTD: (it, a, env) => toDatePeriod(it, a, env, "year"),
  DATESQTD: (it, a, env) => toDatePeriod(it, a, env, "quarter"),
  DATESMTD: (it, a, env) => toDatePeriod(it, a, env, "month"),
  TOTALYTD: totalToDate("year"),
  TOTALQTD: totalToDate("quarter"),
  TOTALMTD: totalToDate("month"),
  SAMEPERIODLASTYEAR: (it, a, env) => dateAdd(it, dateSource(it, a[0], env), -1, "year"),
  DATEADD: (it, a, env) => dateAdd(it, dateSource(it, a[0], env), it.num(a[1], env) ?? 0, intervalArg(a[2])),
  PARALLELPERIOD: (it, a, env) => parallelPeriod(it, dateSource(it, a[0], env), it.num(a[1], env) ?? 0, intervalArg(a[2])),
  PREVIOUSDAY: (it, a, env) => {
    const src = dateSource(it, a[0], env);
    const d = src.visible[0];
    return datesTable(it, src.col, d === undefined ? [] : allDates(it, src.col).filter((x) => x === d - 1));
  },
  NEXTDAY: (it, a, env) => {
    const src = dateSource(it, a[0], env);
    const d = maxOf(src.visible);
    return datesTable(it, src.col, d === null ? [] : allDates(it, src.col).filter((x) => x === d + 1));
  },
  PREVIOUSMONTH: (it, a, env) => previousOrNext(it, a, env, "month", -1),
  PREVIOUSQUARTER: (it, a, env) => previousOrNext(it, a, env, "quarter", -1),
  PREVIOUSYEAR: (it, a, env) => previousOrNext(it, a, env, "year", -1),
  NEXTMONTH: (it, a, env) => previousOrNext(it, a, env, "month", 1),
  NEXTQUARTER: (it, a, env) => previousOrNext(it, a, env, "quarter", 1),
  NEXTYEAR: (it, a, env) => previousOrNext(it, a, env, "year", 1),
  DATESBETWEEN: (it, a, env) => {
    const col = it.columnOf(a[0]);
    const all = allDates(it, col);
    const from = toDate(it, a[1], env) ?? (all[0] ?? 0);
    const to = toDate(it, a[2], env) ?? (maxOf(all) ?? 0);
    return between(it, col, from, to);
  },
  DATESINPERIOD: (it, a, env) => {
    const col = it.columnOf(a[0]);
    const start = dateArg(it, a[1], env);
    const n = it.num(a[2], env) ?? 0;
    const unit = intervalArg(a[3]);
    if (start === null) return datesTable(it, col, []);
    if (n < 0) return between(it, col, Math.floor(shift(start, n, unit)) + 1, Math.floor(start));
    return between(it, col, Math.floor(start), Math.floor(shift(start, n, unit)) - 1);
  },
  STARTOFMONTH: (it, a, env) => startEnd(it, a, env, "month", "start"),
  STARTOFQUARTER: (it, a, env) => startEnd(it, a, env, "quarter", "start"),
  STARTOFYEAR: (it, a, env) => startEnd(it, a, env, "year", "start"),
  ENDOFMONTH: (it, a, env) => startEnd(it, a, env, "month", "end"),
  ENDOFQUARTER: (it, a, env) => startEnd(it, a, env, "quarter", "end"),
  ENDOFYEAR: (it, a, env) => startEnd(it, a, env, "year", "end"),
  FIRSTDATE: (it, a, env) => {
    const src = dateSource(it, a[0], env);
    return datesTable(it, src.col, src.visible.length ? [src.visible[0]] : []);
  },
  LASTDATE: (it, a, env) => {
    const src = dateSource(it, a[0], env);
    const d = maxOf(src.visible);
    return datesTable(it, src.col, d === null ? [] : [d]);
  },
  FIRSTNONBLANK: firstLastNonBlank("first", false),
  LASTNONBLANK: firstLastNonBlank("last", false),
  FIRSTNONBLANKVALUE: firstLastNonBlank("first", true),
  LASTNONBLANKVALUE: firstLastNonBlank("last", true),
  CLOSINGBALANCEMONTH: balance("closing", "month"),
  CLOSINGBALANCEQUARTER: balance("closing", "quarter"),
  CLOSINGBALANCEYEAR: balance("closing", "year"),
  OPENINGBALANCEMONTH: balance("opening", "month"),
  OPENINGBALANCEQUARTER: balance("opening", "quarter"),
  OPENINGBALANCEYEAR: balance("opening", "year"),
};

export { compareCells };
