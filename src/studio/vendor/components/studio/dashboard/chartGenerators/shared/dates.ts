// dashboard/chartGenerators/shared/dates.ts
// Reading a category label as a day, for the charts that place things by date (the calendar heat map, a line chart's continuous time axis).

/** A date as the number of days since 1970 (UTC), from "2024-03-05", "2024-03-05T10:00", a number of milliseconds or seconds since 1970 (how a dataset's date column
 *  holds a date) or anything Date can read; null when it is not a date. */
export function dayNumber(text: unknown): number | null {
  const s = String(text ?? "").trim();
  if (/^-?\d{9,14}$/.test(s)) return Math.floor((Math.abs(Number(s)) >= 1e11 ? Number(s) : Number(s) * 1000) / 864e5);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (iso) return Math.floor(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) / 864e5);
  const ym = /^(\d{4})-(\d{2})$/.exec(s);
  if (ym) return Math.floor(Date.UTC(Number(ym[1]), Number(ym[2]) - 1, 1) / 864e5);
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
}

/** "2024-03-05" for a day number. */
export const isoDay = (day: number): string => new Date(day * 864e5).toISOString().slice(0, 10);
