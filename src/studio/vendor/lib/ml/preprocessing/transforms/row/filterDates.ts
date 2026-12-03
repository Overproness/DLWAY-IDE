// The calendar days the Filter rows date conditions (before, after, between, in a year / month / day) work on. A cell counts by the DAY it holds, in UTC, whatever the time of
// day: "after 5 March" means from the 6th on, "between 1 and 31 March" includes the whole of the 31st. Day numbers are days since 1970-01-01, so the JavaScript step, the SQL
// the engine runs (a DATE or a TIMESTAMP column) and the pandas code read every cell the same way. Dependency-light so the SQL and pandas writers can share it.

import type { CellValue } from "../../types";
import { readDate } from "../datetime/extractDateParts";

const DAY_MS = 86_400_000;

/** The day a cell holds, or null when it is empty or does not read as a date (see `readDate`; a number is a date only in a date column). */
export function dayOfCell(value: CellValue | undefined, columnIsDateTime: boolean): number | null {
  const ms = readDate(value, columnIsDateTime);
  return ms === null ? null : Math.floor(ms / DAY_MS);
}

/** "2024-03-05" as a day number; null when it is not written that way or is not a real date (30 February). */
export function dayOfIso(text: string | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((text ?? "").trim());
  if (!m) return null;
  const [year, month, date] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const moment = new Date(0);
  moment.setUTCFullYear(year, month - 1, date);
  if (moment.getUTCFullYear() !== year || moment.getUTCMonth() !== month - 1 || moment.getUTCDate() !== date) return null;
  return Math.round(moment.getTime() / DAY_MS);
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** A day number written 2024-03-05. Only years 0000 to 9999 have this form; null outside them. */
export function isoOfDay(day: number): string | null {
  if (!Number.isFinite(day)) return null;
  const moment = new Date(day * DAY_MS);
  const year = moment.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  return `${pad(year, 4)}-${pad(moment.getUTCMonth() + 1, 2)}-${pad(moment.getUTCDate(), 2)}`;
}

/** One ticked branch of a year → month → day tree: "2024", "2024-03" or "2024-03-05". */
export type DatePrefix = { kind: "year"; year: number } | { kind: "month"; year: number; month: number } | { kind: "day"; year: number; month: number; date: number };

export function parseDatePrefix(text: string): DatePrefix | null {
  const year = /^(\d{4})$/.exec(text);
  if (year) return { kind: "year", year: Number(year[1]) };
  const month = /^(\d{4})-(\d{2})$/.exec(text);
  if (month) {
    const n = Number(month[2]);
    return n >= 1 && n <= 12 ? { kind: "month", year: Number(month[1]), month: n } : null;
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (day && dayOfIso(text) !== null) return { kind: "day", year: Number(day[1]), month: Number(day[2]), date: Number(day[3]) };
  return null;
}

/** Whether a day falls in any of the ticked branches. A branch that is not a real year, month or day matches nothing. */
export function dayInPrefixes(day: number, prefixes: readonly string[]): boolean {
  const iso = isoOfDay(day);
  if (iso === null) return false;
  return prefixes.some((p) => parseDatePrefix(p) !== null && iso.startsWith(p));
}

/** The first and last day (inclusive, as 2024-03-01 / 2024-03-31) of a named range, counted from `today` (a local calendar date). Becomes a fixed "between" when picked, so a
 *  recipe means the same thing every time it runs. */
export type RelativeRange =
  | "today" | "yesterday" | "tomorrow" | "last-7-days" | "last-30-days"
  | "this-week" | "last-week" | "next-week"
  | "this-month" | "last-month" | "next-month"
  | "this-quarter" | "last-quarter" | "next-quarter"
  | "this-year" | "last-year" | "next-year" | "year-to-date";

export const RELATIVE_RANGES: { id: RelativeRange; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "tomorrow", label: "Tomorrow" },
  { id: "last-7-days", label: "Last 7 days" },
  { id: "last-30-days", label: "Last 30 days" },
  { id: "this-week", label: "This week" },
  { id: "last-week", label: "Last week" },
  { id: "next-week", label: "Next week" },
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "next-month", label: "Next month" },
  { id: "this-quarter", label: "This quarter" },
  { id: "last-quarter", label: "Last quarter" },
  { id: "next-quarter", label: "Next quarter" },
  { id: "this-year", label: "This year" },
  { id: "last-year", label: "Last year" },
  { id: "next-year", label: "Next year" },
  { id: "year-to-date", label: "Year to date" },
];

export function relativeRange(range: RelativeRange, today: { year: number; month: number; date: number }): { from: string; to: string } {
  const at = (y: number, m: number, d: number): string => {
    const moment = new Date(0);
    moment.setUTCFullYear(y, m - 1, d);
    return `${pad(moment.getUTCFullYear(), 4)}-${pad(moment.getUTCMonth() + 1, 2)}-${pad(moment.getUTCDate(), 2)}`;
  };
  const { year, month, date } = today;
  // weeks run from Monday
  const weekday = (new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7;
  const week = (shift: number): { from: string; to: string } => ({ from: at(year, month, date - weekday + 7 * shift), to: at(year, month, date - weekday + 7 * shift + 6) });
  const quarterStart = Math.floor((month - 1) / 3) * 3 + 1;
  const quarter = (shift: number): { from: string; to: string } => ({ from: at(year, quarterStart + 3 * shift, 1), to: at(year, quarterStart + 3 * shift + 3, 0) });
  switch (range) {
    case "tomorrow":
      return { from: at(year, month, date + 1), to: at(year, month, date + 1) };
    case "this-week": return week(0);
    case "last-week": return week(-1);
    case "next-week": return week(1);
    case "this-quarter": return quarter(0);
    case "last-quarter": return quarter(-1);
    case "next-quarter": return quarter(1);
    case "next-month":
      return { from: at(year, month + 1, 1), to: at(year, month + 2, 0) };
    case "next-year":
      return { from: at(year + 1, 1, 1), to: at(year + 1, 12, 31) };
    case "year-to-date":
      return { from: at(year, 1, 1), to: at(year, month, date) };
    case "today":
      return { from: at(year, month, date), to: at(year, month, date) };
    case "yesterday":
      return { from: at(year, month, date - 1), to: at(year, month, date - 1) };
    case "last-7-days":
      return { from: at(year, month, date - 6), to: at(year, month, date) };
    case "last-30-days":
      return { from: at(year, month, date - 29), to: at(year, month, date) };
    case "this-month":
      return { from: at(year, month, 1), to: at(year, month + 1, 0) };
    case "last-month":
      return { from: at(year, month - 1, 1), to: at(year, month, 0) };
    case "this-year":
      return { from: at(year, 1, 1), to: at(year, 12, 31) };
    case "last-year":
      return { from: at(year - 1, 1, 1), to: at(year - 1, 12, 31) };
  }
}
