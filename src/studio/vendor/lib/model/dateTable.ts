// A Date table, made the way a modeller makes one: one row for every day from a start to an end, with the attributes reports group by. The calendar year, the fiscal year (starting in any month, named by the year it ends or
// starts in), ISO weeks and US weeks, weekends, holidays and business days, columns relative to a day taken as today, and the retail 4-4-5 / 4-5-4 / 5-4-4 calendar with its 53-week years.

import { DAY_NAMES, MONTH_NAMES, daysInMonth, isoWeekOf, parseDate, quarterOf, serialFromYmd, usWeekOf, weekdayOf, ymdOf, dayOfYear, addMonths } from "./dax/dates";
import type { Cell, ColumnType, ModelColumn, ModelTable } from "./types";

export interface RetailCalendar {
  /** Weeks in each period of a quarter: "4-4-5" is 4, 4 and 5 weeks, four times a year. */
  pattern: "4-4-5" | "4-5-4" | "5-4-4";
  /** The fiscal year ends on the weekday (0 = Sunday … 6 = Saturday) that is last in, or nearest to the end of, the month. */
  yearEnd: { month: number; weekday: number; mode: "last" | "nearest" };
  /** A year is named by the calendar year it starts in (the NRF calendar: FY2023 is 29 Jan 2023 to 3 Feb 2024) or ends in. Default "start". */
  naming?: "start" | "end";
}

export interface DateTableOptions {
  name?: string;
  start: string | number;
  end: string | number;
  /** The month a fiscal year starts in (1–12). Default 1. */
  fiscalYearStartMonth?: number;
  /** FY2025 is April 2024 to March 2025 when named by the year it ends in (default), April 2024 to March 2025 is FY2024 when named by the year it starts in. */
  fiscalYearNaming?: "end" | "start";
  /** The weekday a week starts on in the "Week Start" columns (0 = Sunday). Default 1 (Monday). */
  weekStartsOn?: number;
  /** Weekdays that are not working days (0 = Sunday). Default Saturday and Sunday. */
  weekend?: number[];
  holidays?: { date: string | number; name: string }[];
  /** The day that "relative" columns count from. Left out, there are none. */
  today?: string | number;
  retail?: RetailCalendar;
}

const num = (v: string | number): number => {
  if (typeof v === "number") return v;
  const d = parseDate(v);
  if (d === null) throw new Error(`"${v}" is not a date.`);
  return Math.floor(d);
};

/** The last day of the retail year that ends in calendar year `y` (or starts: see naming). */
function retailYearEnd(cal: RetailCalendar, y: number): number {
  // The anchor is the end of the month `month` of the calendar year the fiscal year ends in.
  const { month, weekday, mode } = cal.yearEnd;
  const anchor = serialFromYmd(y, month, daysInMonth(y, month));
  const wd = weekdayOf(anchor);
  if (mode === "last") return anchor - ((wd - weekday + 7) % 7);
  const back = (wd - weekday + 7) % 7;
  const forward = (weekday - wd + 7) % 7;
  return back <= forward ? anchor - back : anchor + forward;
}

interface RetailInfo {
  year: number;
  weekOfYear: number;
  period: number;
  weekOfPeriod: number;
  quarter: number;
  yearWeeks: number;
}

function retailOf(cal: RetailCalendar, date: number): RetailInfo {
  const calendarYear = ymdOf(date).y;
  // The fiscal year `end` year is calendarYear or calendarYear + 1 (a date in the first weeks of the calendar year can still be in the year that ends in it).
  for (const endYear of [calendarYear, calendarYear + 1, calendarYear - 1]) {
    const end = retailYearEnd(cal, endYear);
    const start = retailYearEnd(cal, endYear - 1) + 1;
    if (date >= start && date <= end) {
      const weeks = (end - start + 1) / 7;
      const weekOfYear = Math.floor((date - start) / 7) + 1;
      const quarterPattern = cal.pattern.split("-").map(Number);
      const periods: number[] = [];
      for (let q = 0; q < 4; q++) periods.push(...quarterPattern);
      // A 53rd week goes to the last period.
      if (weeks === 53) periods[11] += 1;
      let left = weekOfYear;
      let period = 0;
      while (period < 12 && left > periods[period]) {
        left -= periods[period];
        period++;
      }
      const year = cal.naming === "end" ? endYear : endYear - 1;
      return { year, weekOfYear, period: Math.min(period + 1, 12), weekOfPeriod: left, quarter: Math.floor(Math.min(period, 11) / 3) + 1, yearWeeks: weeks };
    }
  }
  throw new Error("The date is outside the retail calendar.");
}

const MS_PER_DAY = 86_400_000;
void MS_PER_DAY;

/** The table, as a model table ready to be added to a model (its date column is marked). */
export function generateDateTable(options: DateTableOptions): ModelTable {
  const start = num(options.start);
  const end = num(options.end);
  if (end < start) throw new Error("The end date is before the start date.");
  const fyStart = options.fiscalYearStartMonth ?? 1;
  const fyNaming = options.fiscalYearNaming ?? "end";
  const weekStartsOn = options.weekStartsOn ?? 1;
  const weekend = new Set(options.weekend ?? [0, 6]);
  const holidays = new Map<number, string>((options.holidays ?? []).map((h) => [num(h.date), h.name]));
  const today = options.today === undefined ? null : num(options.today);
  const n = end - start + 1;

  const cols: { name: string; type: ColumnType; values: Cell[]; sortBy?: string; hidden?: boolean }[] = [];
  const add = (name: string, type: ColumnType, f: (d: number, i: number) => Cell, sortBy?: string): void => {
    cols.push({ name, type, values: Array.from({ length: n }, (_, i) => f(start + i, i)), sortBy });
  };
  const ymd = (d: number) => ymdOf(d);
  const pad = (v: number, w = 2): string => String(v).padStart(w, "0");

  add("Date", "date", (d) => d);
  add("Year", "number", (d) => ymd(d).y);
  add("Quarter #", "number", (d) => quarterOf(d));
  add("Quarter", "text", (d) => `Q${quarterOf(d)}`, "Quarter #");
  add("Year-Quarter", "text", (d) => `${ymd(d).y}-Q${quarterOf(d)}`);
  add("Month #", "number", (d) => ymd(d).m);
  add("Month", "text", (d) => MONTH_NAMES[ymd(d).m - 1].slice(0, 3), "Month #");
  add("Month Long", "text", (d) => MONTH_NAMES[ymd(d).m - 1], "Month #");
  add("Year-Month", "text", (d) => `${ymd(d).y}-${pad(ymd(d).m)}`);
  add("Year-Month #", "number", (d) => ymd(d).y * 100 + ymd(d).m);
  add("Day", "number", (d) => ymd(d).d);
  add("Day of Year", "number", (d) => dayOfYear(d));
  add("Days in Month", "number", (d) => daysInMonth(ymd(d).y, ymd(d).m));
  add("Weekday #", "number", (d) => ((weekdayOf(d) + 6) % 7) + 1);
  add("Weekday", "text", (d) => DAY_NAMES[weekdayOf(d)], "Weekday #");
  add("Weekday Short", "text", (d) => DAY_NAMES[weekdayOf(d)].slice(0, 3), "Weekday #");
  add("ISO Week", "number", (d) => isoWeekOf(d).week);
  add("ISO Year", "number", (d) => isoWeekOf(d).year);
  add("ISO Year-Week", "text", (d) => `${isoWeekOf(d).year}-W${pad(isoWeekOf(d).week)}`);
  add("US Week", "number", (d) => usWeekOf(d, 0));
  add("Week Start", "date", (d) => d - ((weekdayOf(d) - weekStartsOn + 7) % 7));
  add("Week End", "date", (d) => d - ((weekdayOf(d) - weekStartsOn + 7) % 7) + 6);
  add("Month Start", "date", (d) => serialFromYmd(ymd(d).y, ymd(d).m, 1));
  add("Month End", "date", (d) => serialFromYmd(ymd(d).y, ymd(d).m, daysInMonth(ymd(d).y, ymd(d).m)));
  add("Is Weekend", "boolean", (d) => weekend.has(weekdayOf(d)));
  add("Is Holiday", "boolean", (d) => holidays.has(d));
  add("Holiday Name", "text", (d) => holidays.get(d) ?? null);
  add("Is Business Day", "boolean", (d) => !weekend.has(weekdayOf(d)) && !holidays.has(d));

  // The fiscal year: when it starts in a month after January it runs across two calendar years, and is named by one of them.
  const fiscalYear = (d: number): number => {
    const { y, m } = ymd(d);
    if (fyStart === 1) return y;
    const startsThisYear = m >= fyStart;
    return fyNaming === "end" ? (startsThisYear ? y + 1 : y) : startsThisYear ? y : y - 1;
  };
  const fiscalMonth = (d: number): number => ((ymd(d).m - fyStart + 12) % 12) + 1;
  add("Fiscal Year #", "number", fiscalYear);
  add("Fiscal Year", "text", (d) => `FY${fiscalYear(d)}`);
  add("Fiscal Quarter #", "number", (d) => Math.floor((fiscalMonth(d) - 1) / 3) + 1);
  add("Fiscal Quarter", "text", (d) => `Q${Math.floor((fiscalMonth(d) - 1) / 3) + 1}`, "Fiscal Quarter #");
  add("Fiscal Year-Quarter", "text", (d) => `FY${fiscalYear(d)}-Q${Math.floor((fiscalMonth(d) - 1) / 3) + 1}`);
  add("Fiscal Month #", "number", fiscalMonth);
  add("Fiscal Year Start", "date", (d) => {
    const { y, m } = ymd(d);
    return serialFromYmd(m >= fyStart ? y : y - 1, fyStart, 1);
  });

  if (today !== null) {
    const t = ymd(today);
    const monthsFrom = (d: number): number => (ymd(d).y - t.y) * 12 + (ymd(d).m - t.m);
    add("Days From Today", "number", (d) => d - today);
    add("Months From Today", "number", monthsFrom);
    add("Years From Today", "number", (d) => ymd(d).y - t.y);
    add("Is Today", "boolean", (d) => d === today);
    add("Is Current Month", "boolean", (d) => monthsFrom(d) === 0);
    add("Is Current Year", "boolean", (d) => ymd(d).y === t.y);
    add("Is Year To Date", "boolean", (d) => ymd(d).y === t.y && d <= today);
    add("Is Past", "boolean", (d) => d < today);
    add("Is Last 30 Days", "boolean", (d) => d <= today && d > today - 30);
    void addMonths;
  }

  if (options.retail) {
    const cal = options.retail;
    const info = new Map<number, RetailInfo>();
    const get = (d: number): RetailInfo => {
      let r = info.get(d);
      if (!r) {
        r = retailOf(cal, d);
        info.set(d, r);
      }
      return r;
    };
    add("Retail Year", "number", (d) => get(d).year);
    add("Retail Year Weeks", "number", (d) => get(d).yearWeeks);
    add("Retail Quarter", "number", (d) => get(d).quarter);
    add("Retail Period", "number", (d) => get(d).period);
    add("Retail Week of Year", "number", (d) => get(d).weekOfYear);
    add("Retail Week of Period", "number", (d) => get(d).weekOfPeriod);
  }

  const columns: ModelColumn[] = cols.map((c) => ({ name: c.name, type: c.type, values: c.values, sortByColumn: c.sortBy, isKey: c.name === "Date" }));
  return { name: options.name ?? "Date", columns, rowCount: n, dateColumn: "Date" };
}
