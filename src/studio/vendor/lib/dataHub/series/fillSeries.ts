// lib/dataHub/series/fillSeries.ts
// Autofill: given the cells at the top of a column, what comes next. Numbers go on by the step between the first two (or the step given, or a growth ratio); dates by a day, a week, a weekday, a
// month or a year; the months and weekdays by name, round again; text that ends in a number ("Item 8") counts on; a word in a list the person keeps goes on through it; anything else is repeated.
import type { CellValue } from "@/lib/ml/preprocessing/types";

export type SeriesKind = "auto" | "linear" | "growth" | "date" | "copy";
export type DateUnit = "day" | "weekday" | "week" | "month" | "year";

export interface SeriesOptions {
  kind?: SeriesKind;
  /** The step (numbers: added; dates: in the unit). */
  step?: number;
  unit?: DateUnit;
  /** Lists that continue round: ["Low", "Medium", "High"]. */
  lists?: readonly (readonly string[])[];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SHORT = (names: string[]) => names.map((n) => n.slice(0, 3));
const BUILT_IN: string[][] = [MONTHS, SHORT(MONTHS), WEEKDAYS, SHORT(WEEKDAYS)];

const DAY = 864e5;
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:([T ])(\d{2}:\d{2}(?::\d{2})?))?$/;

const isEmpty = (v: CellValue | undefined): boolean => v === null || v === undefined || v === "";
const asNumber = (v: CellValue | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

function parseDate(v: CellValue | undefined): { ms: number; sep: string; time: string } | null {
  if (typeof v !== "string") return null;
  const m = ISO.exec(v.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ms) ? null : { ms, sep: m[4] ?? "", time: m[5] ?? "" };
}

const writeDate = (ms: number, sep: string, time: string): string => `${new Date(ms).toISOString().slice(0, 10)}${time ? `${sep}${time}` : ""}`;

/** A date moved by whole months, a short month ending on its own last day (31 January + 1 month is 29 February). */
function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  const target = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(target / 12), month = ((target % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), last));
}

function nextWeekday(ms: number, steps: number): number {
  let out = ms;
  const dir = steps < 0 ? -1 : 1;
  for (let left = Math.abs(steps); left > 0; ) {
    out += dir * DAY;
    const dow = new Date(out).getUTCDay();
    if (dow !== 0 && dow !== 6) left--;
  }
  return out;
}

/** The unit and step between two dates: a number of days that is a whole number of weeks is weeks, a same-day-of-month gap of whole months is months, of whole years is years. */
function inferUnit(a: number, b: number): { unit: DateUnit; step: number } {
  const da = new Date(a), db = new Date(b);
  const months = (db.getUTCFullYear() - da.getUTCFullYear()) * 12 + db.getUTCMonth() - da.getUTCMonth();
  const sameDay = da.getUTCDate() === db.getUTCDate() || (db.getUTCDate() === new Date(Date.UTC(db.getUTCFullYear(), db.getUTCMonth() + 1, 0)).getUTCDate() && da.getUTCDate() >= db.getUTCDate());
  if (months !== 0 && sameDay) return months % 12 === 0 ? { unit: "year", step: months / 12 } : { unit: "month", step: months };
  const days = Math.round((b - a) / DAY);
  return Math.abs(days) % 7 === 0 && days !== 0 ? { unit: "week", step: days / 7 } : { unit: "day", step: days || 1 };
}

function caseLike(sample: string, word: string): string {
  if (sample === sample.toUpperCase() && sample.length > 1) return word.toUpperCase();
  if (sample === sample.toLowerCase()) return word.toLowerCase();
  return word;
}

/** What follows `seed` (the cells at the top of a column), `count` cells of it. */
export function continueSeries(seed: readonly CellValue[], count: number, options: SeriesOptions = {}): CellValue[] {
  const cells = seed.filter((v) => !isEmpty(v));
  if (cells.length === 0 || count <= 0) return Array.from({ length: Math.max(0, count) }, () => null);
  const kind = options.kind ?? "auto";
  if (kind === "copy") return Array.from({ length: count }, (_, i) => cells[i % cells.length]);

  // numbers
  const numbers = cells.map(asNumber);
  if (numbers.every((n) => n !== null) && !cells.some((c) => typeof c === "string" && parseDate(c))) {
    const ns = numbers as number[];
    const last = ns[ns.length - 1];
    if (kind === "growth") {
      const ratio = options.step ?? (ns.length >= 2 && ns[0] !== 0 ? Math.pow(last / ns[0], 1 / (ns.length - 1)) : 1);
      return Array.from({ length: count }, (_, i) => Math.round(last * ratio ** (i + 1) * 1e9) / 1e9);
    }
    const diffs = ns.slice(1).map((n, i) => n - ns[i]);
    const regular = diffs.length > 0 && diffs.every((d) => Math.abs(d - diffs[0]) < 1e-9);
    // one number counts on by 1; several that are not evenly spaced follow the straight line through them
    const step = options.step ?? (ns.length === 1 ? 1 : regular ? diffs[0] : (last - ns[0]) / (ns.length - 1));
    return Array.from({ length: count }, (_, i) => Math.round((last + step * (i + 1)) * 1e9) / 1e9);
  }

  // dates
  const dates = cells.map(parseDate);
  if (dates.every((d) => d !== null)) {
    const ds = dates as NonNullable<(typeof dates)[number]>[];
    const first = ds[ds.length - 1];
    const inferred = ds.length >= 2 ? inferUnit(ds[ds.length - 2].ms, ds[ds.length - 1].ms) : { unit: "day" as DateUnit, step: 1 };
    const unit = options.unit ?? inferred.unit;
    const step = options.step ?? (options.unit && options.unit !== inferred.unit ? 1 : inferred.step);
    return Array.from({ length: count }, (_, i) => {
      const n = (i + 1) * step;
      const ms = unit === "weekday" ? nextWeekday(first.ms, n) : unit === "week" ? first.ms + 7 * n * DAY : unit === "month" ? addMonths(first.ms, n) : unit === "year" ? addMonths(first.ms, 12 * n) : first.ms + n * DAY;
      return writeDate(ms, first.sep, first.time);
    });
  }

  // names that go round: months, weekdays and the lists the person keeps
  const texts = cells.map((c) => String(c));
  for (const list of [...(options.lists ?? []), ...BUILT_IN]) {
    const lower = list.map((w) => w.toLowerCase());
    const at = texts.map((t) => lower.indexOf(t.trim().toLowerCase()));
    if (at.every((i) => i >= 0)) {
      const step = options.step ?? (at.length >= 2 ? (((at[at.length - 1] - at[at.length - 2]) % list.length) + list.length) % list.length || 1 : 1);
      const lastText = texts[texts.length - 1].trim();
      return Array.from({ length: count }, (_, i) => caseLike(lastText, list[(at[at.length - 1] + step * (i + 1)) % list.length]));
    }
  }

  // text that ends in a number counts on: Item 8, Q1, A-007
  const pattern = /^(.*?)(\d+)(\D*)$/;
  const parts = texts.map((t) => pattern.exec(t));
  if (parts.every((p) => p !== null)) {
    const ps = parts as RegExpExecArray[];
    const last = ps[ps.length - 1];
    const prev = ps.length >= 2 ? ps[ps.length - 2] : null;
    const step = options.step ?? (prev && prev[1] === last[1] ? Number(last[2]) - Number(prev[2]) || 1 : 1);
    const width = last[2].length > 1 && last[2].startsWith("0") ? last[2].length : 0;
    return Array.from({ length: count }, (_, i) => `${last[1]}${String(Number(last[2]) + step * (i + 1)).padStart(width, "0")}${last[3]}`);
  }

  // anything else is repeated
  return Array.from({ length: count }, (_, i) => cells[i % cells.length]);
}
