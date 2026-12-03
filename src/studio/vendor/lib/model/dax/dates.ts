// Date arithmetic on DAX's own date number: days since 1899-12-30, the fraction being the time of day. Everything is calendar arithmetic, no time zones.

const DAY_MS = 86_400_000;
/** Days from 1899-12-30 to 1970-01-01. */
const EPOCH_OFFSET = 25569;

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

export function serialFromYmd(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d) / DAY_MS + EPOCH_OFFSET;
}

export function ymdOf(serial: number): Ymd {
  const date = new Date(Math.floor(serial) * DAY_MS - EPOCH_OFFSET * DAY_MS);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(serial: number): number {
  return new Date(Math.floor(serial) * DAY_MS - EPOCH_OFFSET * DAY_MS).getUTCDay();
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isoText(serial: number): string {
  const { y, m, d } = ymdOf(serial);
  const date = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const frac = serial - Math.floor(serial);
  if (frac < 1e-9) return date;
  const secs = Math.round(frac * 86400);
  return `${date} ${String(Math.floor(secs / 3600)).padStart(2, "0")}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
}

/** "2024-01-05" (or with a time) to a date number; null when it is not a date. */
export function parseDate(text: string): number | null {
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*$/.exec(text) ?? null;
  if (m) {
    const y = +m[1];
    const mo = +m[2];
    const d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return serialFromYmd(y, mo, d) + (+(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + +(m[6] ?? 0)) / 86400;
  }
  const us = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(text);
  if (us) {
    const mo = +us[1];
    const d = +us[2];
    const y = +us[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return serialFromYmd(y, mo, d);
  }
  return null;
}

/** Adds months, stopping at the end of a shorter month. */
export function addMonths(serial: number, months: number): number {
  const { y, m, d } = ymdOf(serial);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return serialFromYmd(ny, nm, Math.min(d, daysInMonth(ny, nm))) + (serial - Math.floor(serial));
}

export type Interval = "day" | "week" | "month" | "quarter" | "year" | "hour" | "minute" | "second";

export function intervalOf(text: string): Interval | null {
  const t = text.trim().toLowerCase().replace(/s$/, "");
  return (["day", "week", "month", "quarter", "year", "hour", "minute", "second"] as const).find((u) => u === t) ?? null;
}

export function shift(serial: number, n: number, unit: Interval): number {
  switch (unit) {
    case "day":
      return serial + n;
    case "week":
      return serial + 7 * n;
    case "month":
      return addMonths(serial, n);
    case "quarter":
      return addMonths(serial, 3 * n);
    case "year":
      return addMonths(serial, 12 * n);
    case "hour":
      return serial + n / 24;
    case "minute":
      return serial + n / 1440;
    case "second":
      return serial + n / 86400;
  }
}

export const startOfMonth = (serial: number): number => {
  const { y, m } = ymdOf(serial);
  return serialFromYmd(y, m, 1);
};
export const endOfMonth = (serial: number): number => {
  const { y, m } = ymdOf(serial);
  return serialFromYmd(y, m, daysInMonth(y, m));
};
export const startOfQuarter = (serial: number): number => {
  const { y, m } = ymdOf(serial);
  return serialFromYmd(y, Math.floor((m - 1) / 3) * 3 + 1, 1);
};
export const endOfQuarter = (serial: number): number => {
  const { y, m } = ymdOf(serial);
  const last = Math.floor((m - 1) / 3) * 3 + 3;
  return serialFromYmd(y, last, daysInMonth(y, last));
};
export const startOfYear = (serial: number): number => serialFromYmd(ymdOf(serial).y, 1, 1);
export const endOfYear = (serial: number): number => serialFromYmd(ymdOf(serial).y, 12, 31);

/** DATEDIFF: how many unit boundaries are crossed going from a to b (31 January to 1 February is one month). */
export function dateDiff(a: number, b: number, unit: Interval): number {
  const A = ymdOf(a);
  const B = ymdOf(b);
  switch (unit) {
    case "day":
      return Math.floor(b) - Math.floor(a);
    case "week":
      return Math.trunc((Math.floor(b) - Math.floor(a)) / 7);
    case "month":
      return (B.y - A.y) * 12 + (B.m - A.m);
    case "quarter":
      return (B.y - A.y) * 4 + (Math.floor((B.m - 1) / 3) - Math.floor((A.m - 1) / 3));
    case "year":
      return B.y - A.y;
    case "hour":
      return Math.floor((b - a) * 24);
    case "minute":
      return Math.floor((b - a) * 1440);
    case "second":
      return Math.floor((b - a) * 86400);
  }
}

/** ISO 8601 week number and week-year. */
export function isoWeekOf(serial: number): { week: number; year: number } {
  const day = Math.floor(serial);
  const wd = (weekdayOf(day) + 6) % 7; // Monday = 0
  const thursday = day - wd + 3;
  const year = ymdOf(thursday).y;
  const jan1 = serialFromYmd(year, 1, 1);
  return { week: Math.floor((thursday - jan1) / 7) + 1, year };
}

/** The week of the year counting from the week with 1 January in it (US style, weeks starting on Sunday unless `start` says otherwise: 0 = Sunday). */
export function usWeekOf(serial: number, start = 0): number {
  const day = Math.floor(serial);
  const { y } = ymdOf(day);
  const jan1 = serialFromYmd(y, 1, 1);
  const offset = (weekdayOf(jan1) - start + 7) % 7;
  return Math.floor((day - jan1 + offset) / 7) + 1;
}

export function dayOfYear(serial: number): number {
  const day = Math.floor(serial);
  return day - serialFromYmd(ymdOf(day).y, 1, 1) + 1;
}

export function quarterOf(serial: number): number {
  return Math.floor((ymdOf(serial).m - 1) / 3) + 1;
}
