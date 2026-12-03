// Five-field cron expressions ("minute hour day-of-month month day-of-week"), read in the local time
// zone, for pipeline schedules. Supports lists (1,15), ranges (9-17), steps (*/10, 0-30/5), and the
// month and weekday names. Like classic cron, when BOTH day fields are restricted a day matches if
// EITHER does. Kept pure: given an expression and a time, when is the next occurrence.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface CronSpec {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  /** 1–12. */
  months: number[];
  /** 0–6, Sunday = 0. */
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

export type CronParse = { ok: true; spec: CronSpec } | { ok: false; message: string };

interface FieldDef {
  name: string;
  min: number;
  max: number;
  names?: string[];
  /** Added to a name's position to get its number (months start at 1). */
  nameOffset?: number;
}

const FIELDS: FieldDef[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS, nameOffset: 1 },
  { name: "day of week", min: 0, max: 7, names: WEEKDAYS, nameOffset: 0 },
];

function valueOf(token: string, def: FieldDef): number | null {
  const lower = token.toLowerCase();
  if (def.names) {
    const at = def.names.indexOf(lower);
    if (at >= 0) return at + (def.nameOffset ?? 0);
  }
  return /^\d+$/.test(token) ? Number(token) : null;
}

function parseField(text: string, def: FieldDef): number[] | string {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range, stepText, extra] = part.split("/");
    if (extra !== undefined || part === "") return `The ${def.name} field "${text}" isn't valid.`;
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) return `The ${def.name} step "${stepText}" must be a whole number of at least 1.`;
      step = Number(stepText);
    }
    let from: number;
    let to: number;
    if (range === "*") {
      from = def.min;
      to = def.max === 7 ? 6 : def.max; // a weekday `*` is 0–6; 7 is only an alias for Sunday
    } else if (range.includes("-")) {
      const [a, b, more] = range.split("-");
      const lo = valueOf(a, def);
      const hi = valueOf(b, def);
      if (more !== undefined || lo === null || hi === null) return `The ${def.name} range "${range}" isn't valid.`;
      from = lo;
      to = hi;
    } else {
      const single = valueOf(range, def);
      if (single === null) return `The ${def.name} value "${range}" isn't valid.`;
      from = single;
      to = stepText !== undefined ? (def.max === 7 ? 6 : def.max) : single; // "5/15" means from 5 up in steps of 15
    }
    if (from < def.min || to > def.max || from > to) return `The ${def.name} "${part}" is out of range (${def.min}-${def.max}).`;
    for (let v = from; v <= to; v += step) values.add(def.max === 7 && v === 7 ? 0 : v);
  }
  return [...values].sort((x, y) => x - y);
}

export function parseCron(text: string): CronParse {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 5) return { ok: false, message: "A schedule has five parts: minute, hour, day of month, month and day of week, for example 30 8 * * 1-5." };
  const parsed: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const result = parseField(fields[i], FIELDS[i]);
    if (typeof result === "string") return { ok: false, message: result };
    parsed.push(result);
  }
  const spec: CronSpec = {
    minutes: parsed[0],
    hours: parsed[1],
    daysOfMonth: parsed[2],
    months: parsed[3],
    daysOfWeek: parsed[4],
    domRestricted: !fields[2].startsWith("*"),
    dowRestricted: !fields[4].startsWith("*"),
  };
  if (nextCronOccurrence(spec, Date.now()) === null) return { ok: false, message: "This schedule never comes due (for example, February 30th)." };
  return { ok: true, spec };
}

function matchesDay(spec: CronSpec, day: Date): boolean {
  if (!spec.months.includes(day.getMonth() + 1)) return false;
  const domOk = spec.daysOfMonth.includes(day.getDate());
  const dowOk = spec.daysOfWeek.includes(day.getDay());
  if (spec.domRestricted && spec.dowRestricted) return domOk || dowOk;
  if (spec.domRestricted) return domOk;
  if (spec.dowRestricted) return dowOk;
  return true;
}

const SEARCH_DAYS = 366 * 5;

/** The first time strictly after `from` that matches, in local time; null when there is none within five years. */
export function nextCronOccurrence(spec: CronSpec, from: number): number | null {
  const start = new Date(from);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < SEARCH_DAYS; i++) {
    if (matchesDay(spec, day)) {
      for (const hour of spec.hours) {
        for (const minute of spec.minutes) {
          const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0).getTime();
          if (candidate >= start.getTime()) return candidate;
        }
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return null;
}

/** The time between two consecutive occurrences of a schedule after `from`, in milliseconds — what "how often" means for a cron
 *  expression that isn't a plain interval. Null when the expression can't be read or has fewer than two occurrences to find. */
export function cronGapMs(expression: string, from = Date.now()): number | null {
  const parsed = parseCron(expression);
  if (!parsed.ok) return null;
  const first = nextCronOccurrence(parsed.spec, from);
  if (first === null) return null;
  const second = nextCronOccurrence(parsed.spec, first);
  return second === null ? null : second - first;
}
