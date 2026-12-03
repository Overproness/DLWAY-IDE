// Date and time functions: DATE, YEAR, EOMONTH, DATEDIFF, WEEKNUM, CALENDAR…

import type { Cell } from "../../types";
import { DaxError, Tbl, type TCol } from "../value";
import {
  addMonths,
  dateDiff,
  daysInMonth,
  endOfMonth,
  intervalOf,
  isoWeekOf,
  parseDate,
  quarterOf,
  serialFromYmd,
  usWeekOf,
  weekdayOf,
  ymdOf,
  type Interval,
} from "../dates";
import type { Env, Fn, Interp } from "../interp";
import type { Node } from "../ast";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

/** A date argument: a date number, or text that reads as a date. */
export function dateArg(it: Interp, node: Node, env: Env): number | null {
  const v = it.scalar(node, env);
  if (v === null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const d = parseDate(v);
    if (d === null) throw new DaxError(`The text "${v}" cannot be read as a date.`);
    return d;
  }
  throw new DaxError("A date was expected.");
}

/** DAY, MONTH, "month" … */
export function intervalArg(node: Node): Interval {
  const name = node.t === "ident" ? node.name : node.t === "str" ? node.v : node.t === "col" ? node.name : "";
  const unit = intervalOf(name);
  if (!unit) throw new DaxError(`"${name}" is not a date interval (use DAY, WEEK, MONTH, QUARTER or YEAR).`);
  return unit;
}

const part = (f: (serial: number) => number): Fn => (it, a, env) => {
  const d = dateArg(it, a[0], env);
  return d === null ? null : f(d);
};

function yearFrac(a: number, b: number, basis: number): number {
  let s = Math.min(a, b);
  let e = Math.max(a, b);
  const S = ymdOf(s);
  const E = ymdOf(e);
  switch (basis) {
    case 1: {
      s = Math.floor(s);
      e = Math.floor(e);
      const years = E.y - S.y + 1;
      let total = 0;
      for (let y = S.y; y <= E.y; y++) total += (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 366 : 365;
      return (e - s) / (total / years);
    }
    case 2:
      return (Math.floor(e) - Math.floor(s)) / 360;
    case 3:
      return (Math.floor(e) - Math.floor(s)) / 365;
    case 4: {
      const d1 = Math.min(S.d, 30);
      const d2 = Math.min(E.d, 30);
      return ((E.y - S.y) * 360 + (E.m - S.m) * 30 + (d2 - d1)) / 360;
    }
    default: {
      let d1 = S.d;
      let d2 = E.d;
      if (d1 === 31) d1 = 30;
      if (d2 === 31 && d1 >= 30) d2 = 30;
      return ((E.y - S.y) * 360 + (E.m - S.m) * 30 + (d2 - d1)) / 360;
    }
  }
}

export const DATETIME: Record<string, Fn> = {
  DATE: (it, a, env) => {
    const y = it.num(a[0], env) ?? 0;
    const m = it.num(a[1], env) ?? 1;
    const d = it.num(a[2], env) ?? 1;
    // Months and days outside their range roll over, as in DAX: DATE(2024, 14, 1) is 1 February 2025.
    const total = Math.trunc(y) * 12 + (Math.trunc(m) - 1);
    const year = Math.floor(total / 12);
    const month = (((total % 12) + 12) % 12) + 1;
    return serialFromYmd(year, month, 1) + (Math.trunc(d) - 1);
  },
  TIME: (it, a, env) => ((it.num(a[0], env) ?? 0) * 3600 + (it.num(a[1], env) ?? 0) * 60 + (it.num(a[2], env) ?? 0)) / 86400,
  YEAR: part((d) => ymdOf(d).y),
  MONTH: part((d) => ymdOf(d).m),
  DAY: part((d) => ymdOf(d).d),
  QUARTER: part(quarterOf),
  HOUR: part((d) => Math.floor(Math.round((d - Math.floor(d)) * 86400) / 3600) % 24),
  MINUTE: part((d) => Math.floor((Math.round((d - Math.floor(d)) * 86400) % 3600) / 60)),
  SECOND: part((d) => Math.round((d - Math.floor(d)) * 86400) % 60),
  WEEKDAY: (it, a, env) => {
    const d = dateArg(it, a[0], env);
    if (d === null) return null;
    const type = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
    const wd = weekdayOf(d); // 0 = Sunday
    if (type === 1) return wd + 1;
    if (type === 2) return ((wd + 6) % 7) + 1;
    if (type === 3) return (wd + 6) % 7;
    if (type >= 11 && type <= 17) {
      const start = type === 17 ? 0 : type - 10; // the weekday the week starts on
      return ((wd - start + 7) % 7) + 1;
    }
    throw new DaxError(`WEEKDAY does not have a return type ${type}.`);
  },
  WEEKNUM: (it, a, env) => {
    const d = dateArg(it, a[0], env);
    if (d === null) return null;
    const type = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
    if (type === 21) return isoWeekOf(d).week;
    if (type === 1) return usWeekOf(d, 0);
    if (type === 2) return usWeekOf(d, 1);
    if (type >= 11 && type <= 17) return usWeekOf(d, type === 17 ? 0 : type - 10);
    throw new DaxError(`WEEKNUM does not have a return type ${type}.`);
  },
  EOMONTH: (it, a, env) => {
    const d = dateArg(it, a[0], env);
    const n = it.num(a[1], env) ?? 0;
    return d === null ? null : endOfMonth(addMonths(Math.floor(d), n));
  },
  EDATE: (it, a, env) => {
    const d = dateArg(it, a[0], env);
    const n = it.num(a[1], env) ?? 0;
    return d === null ? null : addMonths(Math.floor(d), n);
  },
  DATEDIFF: (it, a, env) => {
    const s = dateArg(it, a[0], env);
    const e = dateArg(it, a[1], env);
    if (s === null || e === null) return null;
    const unit = intervalArg(a[2]);
    return e < s ? -dateDiff(e, s, unit) : dateDiff(s, e, unit);
  },
  DATEVALUE: (it, a, env) => {
    const s = it.str(a[0], env);
    const d = parseDate(s);
    if (d === null) throw new DaxError(`The text "${s}" cannot be read as a date.`);
    return d;
  },
  TODAY: (it) => it.model.options.today,
  NOW: (it) => it.model.options.today + 0.5,
  UTCTODAY: (it) => it.model.options.today,
  UTCNOW: (it) => it.model.options.today + 0.5,
  YEARFRAC: (it, a, env) => {
    const s = dateArg(it, a[0], env);
    const e = dateArg(it, a[1], env);
    if (s === null || e === null) return null;
    return yearFrac(s, e, absent(a, 2) ? 0 : (it.num(a[2], env) ?? 0));
  },
  DAYSINMONTH: (it, a, env) => {
    const d = dateArg(it, a[0], env);
    if (d === null) return null;
    const { y, m } = ymdOf(d);
    return daysInMonth(y, m);
  },
  CALENDAR: (it, a, env) => {
    const s = dateArg(it, a[0], env);
    const e = dateArg(it, a[1], env);
    if (s === null || e === null) throw new DaxError("CALENDAR needs a start and an end date.");
    return calendarTable(Math.floor(s), Math.floor(e));
  },
  CALENDARAUTO: (it, a, env) => {
    const fyEnd = absent(a, 0) ? 12 : (it.num(a[0], env) ?? 12);
    let min = Infinity;
    let max = -Infinity;
    for (const t of it.model.tables.values()) {
      if (t.def === null) continue;
      for (const c of t.cols) {
        if (c.type !== "date") continue;
        for (const v of it.model.valuesOf(c)) {
          if (typeof v === "number") {
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
      }
    }
    if (!Number.isFinite(min)) throw new DaxError("CALENDARAUTO found no dates in the model.");
    const fyStartMonth = (fyEnd % 12) + 1;
    const startOfFy = (serial: number): number => {
      const { y, m } = ymdOf(serial);
      return serialFromYmd(m >= fyStartMonth ? y : y - 1, fyStartMonth, 1);
    };
    const start = startOfFy(min);
    const end = addMonths(startOfFy(max), 12) - 1;
    return calendarTable(start, end);
  },
};

function calendarTable(start: number, end: number): Tbl {
  if (end < start) return Tbl.fromRows([{ name: "Date", table: null, column: null, type: "date" }], []);
  if (end - start > 400_000) throw new DaxError("CALENDAR would make more than 400,000 rows.");
  const col: TCol = { name: "Date", table: null, column: null, type: "date" };
  const n = Math.floor(end) - Math.floor(start) + 1;
  return new Tbl([col], n, (r) => (start + r) as Cell);
}

export { calendarTable };
export type { Interval };
