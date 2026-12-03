// When a timed schedule comes due, in a time zone of its choosing and with a business calendar. A schedule that is not given a zone reads the clock of the computer it is open on, as before; given one ("Europe/London"), "08:30"
// means 08:30 there, whatever the computer's clock says — across daylight-saving changes too (a time that does not exist on the day the clocks go forward is skipped, one that happens twice runs once). A business calendar
// lists the days that are closed (weekends, and holidays by date): a run due on one is dropped, or moved to the next open day.
import type { CronSpec } from "./cron";

export interface BusinessCalendar {
  /** The days of the week that are closed (0 is Sunday). Weekends when "weekdaysOnly" is set. */
  closedWeekdays?: number[];
  /** Holidays, as dates: 2026-12-25. */
  holidays?: string[];
  /** A run due on a closed day is dropped ("skip", the default) or moves to the next open day at the same time ("next"). */
  onClosedDay?: "skip" | "next";
}

export interface ScheduleOptions {
  /** An IANA time zone name. Without one, the computer's own. */
  timeZone?: string;
  calendar?: BusinessCalendar;
}

export const WEEKENDS = [0, 6];

export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The time zones this browser knows (a short list of common ones where it cannot say). */
export function knownTimeZones(): string[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  if (supported) {
    try {
      return supported("timeZone");
    } catch {
      /* fall through */
    }
  }
  return ["UTC", "America/New_York", "America/Chicago", "America/Los_Angeles", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin", "Africa/Johannesburg", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(zone, f);
  }
  return f;
}

export interface WallClock {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

/** What the clock on the wall reads at an instant, in a zone (the computer's own when none). */
export function wallClock(at: number, zone?: string): WallClock {
  if (!zone) {
    const d = new Date(at);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), weekday: d.getDay() };
  }
  const parts = Object.fromEntries(formatterFor(zone).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return { year, month, day, hour: Number(parts.hour) % 24, minute: Number(parts.minute), weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** The instant a wall clock reads the given time on the given date in a zone, or null when the clock never reads it there (the hour that is skipped when clocks go forward). The first of two, when it happens twice. */
export function instantAt(year: number, month: number, day: number, hour: number, minute: number, zone?: string): number | null {
  if (!zone) {
    const d = new Date(year, month - 1, day, hour, minute, 0, 0);
    return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day && d.getHours() === hour && d.getMinutes() === minute ? d.getTime() : null;
  }
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // the zone's offset at that moment, found from the wall clock it shows (twice, since the first guess can be on the other side of a change)
  const offsetAt = (instant: number): number => {
    const w = wallClock(instant, zone);
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - instant;
  };
  const candidates = new Set<number>();
  for (const guess of [naive - offsetAt(naive), naive - offsetAt(naive - 12 * 3_600_000), naive - offsetAt(naive + 12 * 3_600_000)]) {
    const w = wallClock(guess, zone);
    if (w.year === year && w.month === month && w.day === day && w.hour === hour && w.minute === minute) candidates.add(guess);
  }
  return candidates.size === 0 ? null : Math.min(...candidates);
}

const dateKey = (y: number, m: number, d: number): string => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Whether a day (year, month, day, and its weekday) is closed by the calendar. */
export function isClosed(calendar: BusinessCalendar | undefined, y: number, m: number, d: number): boolean {
  if (!calendar) return false;
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (calendar.closedWeekdays?.includes(weekday)) return true;
  return !!calendar.holidays?.includes(dateKey(y, m, d));
}

/** The next open day on or after a date (within a year; the date itself when the calendar closes every day). */
function nextOpenDay(calendar: BusinessCalendar | undefined, y: number, m: number, d: number): { y: number; m: number; d: number } {
  let cursor = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 366; i++) {
    const [yy, mm, dd] = [cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate()];
    if (!isClosed(calendar, yy, mm, dd)) return { y: yy, m: mm, d: dd };
    cursor = new Date(cursor.getTime() + 86_400_000);
  }
  return { y, m, d };
}

const SEARCH_DAYS = 366 * 5;

/** The times of the days from `from`'s day on that a daily list of (hour, minute) comes due, each as an instant, with the calendar applied; `matchesDay` says which days the schedule is on. */
function* dueInstants(from: number, options: ScheduleOptions, matchesDay: (y: number, m: number, d: number, weekday: number) => boolean, times: readonly { hour: number; minute: number }[]): Generator<number> {
  const start = wallClock(from, options.timeZone);
  let cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const seen = new Set<number>();
  for (let i = 0; i < SEARCH_DAYS + 7; i++) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth() + 1;
    const d = cursor.getUTCDate();
    if (matchesDay(y, m, d, cursor.getUTCDay())) {
      let day = { y, m, d };
      let drop = false;
      if (isClosed(options.calendar, y, m, d)) {
        if (options.calendar?.onClosedDay === "next") day = nextOpenDay(options.calendar, y, m, d);
        else drop = true;
      }
      if (!drop) {
        for (const { hour, minute } of times) {
          const at = instantAt(day.y, day.m, day.d, hour, minute, options.timeZone);
          if (at !== null && !seen.has(at)) {
            seen.add(at);
            yield at;
          }
        }
      }
    }
    cursor = new Date(cursor.getTime() + 86_400_000);
  }
}

function firstAfter(from: number, candidates: Generator<number>): number | null {
  // moved days can give instants out of order, so the earliest after `from` among the next few days' worth is taken
  let best: number | null = null;
  let past = 0;
  for (const at of candidates) {
    if (at > from && (best === null || at < best)) best = at;
    if (best !== null && at > best + 8 * 86_400_000) past++;
    if (past > 3) break;
  }
  return best;
}

/** The first time strictly after `from` that a cron schedule matches, in the zone and with the calendar. Null when there is none within five years. */
export function nextCronIn(spec: CronSpec, from: number, options: ScheduleOptions = {}): number | null {
  const matches = (_y: number, m: number, d: number, weekday: number): boolean => {
    if (!spec.months.includes(m)) return false;
    const domOk = spec.daysOfMonth.includes(d);
    const dowOk = spec.daysOfWeek.includes(weekday);
    if (spec.domRestricted && spec.dowRestricted) return domOk || dowOk;
    if (spec.domRestricted) return domOk;
    if (spec.dowRestricted) return dowOk;
    return true;
  };
  const times = spec.hours.flatMap((hour) => spec.minutes.map((minute) => ({ hour, minute })));
  return firstAfter(from, dueInstants(from, options, matches, times));
}

/** The next time the clock reads `atMinutes` after midnight, in the zone and with the calendar. */
export function nextDailyIn(atMinutes: number, from: number, options: ScheduleOptions = {}): number | null {
  return firstAfter(from, dueInstants(from, options, () => true, [{ hour: Math.floor(atMinutes / 60), minute: atMinutes % 60 }]));
}

/** The next time an interval schedule is due: one interval on, moved to the next open moment when the calendar closes that day (the start of the next open day in the zone). */
export function nextIntervalIn(everyMinutes: number, from: number, options: ScheduleOptions = {}): number {
  const due = from + everyMinutes * 60_000;
  const w = wallClock(due, options.timeZone);
  if (!isClosed(options.calendar, w.year, w.month, w.day)) return due;
  const open = nextOpenDay(options.calendar, w.year, w.month, w.day);
  return instantAt(open.y, open.m, open.d, 0, 0, options.timeZone) ?? due;
}

/** A short phrase for the zone and calendar of a schedule: "Europe/London, not on weekends or 2 holidays". */
export function describeScheduleOptions(options: ScheduleOptions | undefined): string {
  if (!options) return "";
  const parts: string[] = [];
  if (options.timeZone) parts.push(options.timeZone);
  const c = options.calendar;
  if (c) {
    const closed: string[] = [];
    if (c.closedWeekdays && c.closedWeekdays.length > 0) closed.push(c.closedWeekdays.length === 2 && c.closedWeekdays.includes(0) && c.closedWeekdays.includes(6) ? "weekends" : `${c.closedWeekdays.length} day${c.closedWeekdays.length === 1 ? "" : "s"} of the week`);
    if (c.holidays && c.holidays.length > 0) closed.push(`${c.holidays.length} holiday${c.holidays.length === 1 ? "" : "s"}`);
    if (closed.length > 0) parts.push(`${c.onClosedDay === "next" ? "moved off" : "not on"} ${closed.join(" or ")}`);
  }
  return parts.join(", ");
}

/** What is wrong with a schedule's zone and calendar, or null. */
export function scheduleOptionsProblem(options: ScheduleOptions | undefined): string | null {
  if (!options) return null;
  if (options.timeZone !== undefined && options.timeZone !== "" && !isValidTimeZone(options.timeZone)) return `“${options.timeZone}” isn't a time zone. Use a name such as Europe/London or America/New_York.`;
  for (const h of options.calendar?.holidays ?? []) if (!/^\d{4}-\d{2}-\d{2}$/.test(h) || Number.isNaN(Date.parse(h))) return `“${h}” isn't a date. Write holidays as 2026-12-25.`;
  for (const day of options.calendar?.closedWeekdays ?? []) if (!Number.isInteger(day) || day < 0 || day > 6) return "A closed day of the week is a number from 0 (Sunday) to 6.";
  return null;
}
