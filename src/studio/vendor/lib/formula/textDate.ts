// The text and date and time functions of the formula language. Plain functions of their arguments, so the engine (components/studio/dashboard/
// calculatedFields.ts) can mix them into its table and tests can call them directly.
//
// Dates are written and read as text: "2021-03-05" for a date, "2021-03-05 10:11:12" for a date with a time. That keeps them sortable and means a date
// column that arrived as text works without a conversion step. They are worked out as plain calendar dates, with no time zone: what the cell says is
// what is used, so a date does not move a day because of where the viewer is.

import { isBlank, toNumber } from "./values";

type Fn = (args: unknown[]) => unknown;

const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const whole = (v: unknown): number | null => {
  const n = toNumber(v);
  return n === null ? null : Math.trunc(n);
};

// ---- dates -------------------------------------------------------------------------------------------------------------------------------

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n: number, width = 2): string => String(Math.trunc(Math.abs(n))).padStart(width, "0");

/** A point in time as milliseconds since 1970 on the calendar clock (no time zone). */
type Ms = number;

/** Reads a date from text, a Date, or a stored timestamp. Null when it is not one. Year-first text ("2021-03-05", with an optional time) is read as written;
 *  "3/5/2021" is read month first, as in the US. */
export function toMs(value: unknown): Ms | null {
  if (isBlank(value)) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : Date.UTC(value.getFullYear(), value.getMonth(), value.getDate(), value.getHours(), value.getMinutes(), value.getSeconds());
  if (typeof value === "number") return null;
  const s = String(value).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (m) return build(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) return build(+m[3], +m[1], +m[2], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return null;
}

/** A calendar date that really exists (no 31 February), or null. */
function build(y: number, mo: number, d: number, h: number, mi: number, s: number): Ms | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  return check.getUTCMonth() === mo - 1 && check.getUTCDate() === d ? ms : null;
}

const fields = (ms: Ms) => {
  const d = new Date(ms);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
};

/** Whether a moment can be written as a date: the text form has four digits for the year, so a year from 1 to 9999. Anything else (DATEADD by 6 million years) is empty. */
const writable = (ms: Ms): boolean => Number.isFinite(ms) && fields(ms).y >= 1 && fields(ms).y <= 9999;

/** The text a date is written as: the date alone when it has no time of day. */
export function msToText(ms: Ms, withTime = false): string {
  const f = fields(ms);
  const date = `${pad(f.y, 4)}-${pad(f.mo)}-${pad(f.d)}`;
  return withTime || f.h || f.mi || f.s ? `${date} ${pad(f.h)}:${pad(f.mi)}:${pad(f.s)}` : date;
}

const hasTime = (value: unknown): boolean => typeof value === "string" && /[T\s]\d{1,2}:\d{2}/.test(value.trim());

/** ISO week number (weeks start on Monday; week 1 holds the year's first Thursday). */
export function isoWeek(ms: Ms): number {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

const daysInMonth = (y: number, mo: number): number => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/** Adds whole months, stopping at the end of a shorter month: 31 January plus one month is 28 (or 29) February. */
function addMonths(ms: Ms, months: number): Ms {
  const f = fields(ms);
  const total = f.y * 12 + (f.mo - 1) + months;
  const y = Math.floor(total / 12);
  const mo = (((total % 12) + 12) % 12) + 1;
  return Date.UTC(y, mo - 1, Math.min(f.d, daysInMonth(y, mo)), f.h, f.mi, f.s);
}

const UNIT_ALIASES: Record<string, string> = { d: "day", days: "day", w: "week", weeks: "week", m: "month", months: "month", q: "quarter", quarters: "quarter", y: "year", years: "year", yy: "year", yyyy: "year", h: "hour", hours: "hour", n: "minute", minutes: "minute", minute: "minute", s: "second", seconds: "second" };
// "calendar month", "calendar_months", "calendar-month" are one unit: months, quarters or years counted by the calendar boundaries crossed (31 Jan to 1 Feb is 1 month), as DAX, SQL and Tableau do.
// "month" is the whole months that have passed (31 Jan to 1 Feb is 0), as Excel's DATEDIF does.
const unitOf = (v: unknown, fallback = "day"): string => {
  const u = text(v).trim().toLowerCase().replace(/[\s_]+/g, "-");
  const boundary = /^calendar-(month|quarter|year)s?$/.exec(u);
  if (boundary) return `calendar-${boundary[1]}`;
  return u === "" ? fallback : (UNIT_ALIASES[u] ?? u);
};

function dateAdd(ms: Ms, n: number, unit: string): Ms | null {
  switch (unit) {
    case "day":
      return ms + n * 86_400_000;
    case "week":
      return ms + n * 7 * 86_400_000;
    case "month":
      return addMonths(ms, n);
    case "quarter":
      return addMonths(ms, n * 3);
    case "year":
      return addMonths(ms, n * 12);
    case "hour":
      return ms + n * 3_600_000;
    case "minute":
      return ms + n * 60_000;
    case "second":
      return ms + n * 1000;
    default:
      return null;
  }
}

/** Whole units from `a` to `b`, counting only completed ones (a month from 15 January to 14 February is not complete). Negative when b is before a. */
function dateDiff(a: Ms, b: Ms, unit: string): number | null {
  const sign = b < a ? -1 : 1;
  const [from, to] = sign === 1 ? [a, b] : [b, a];
  switch (unit) {
    case "second":
      return sign * Math.floor((to - from) / 1000);
    case "minute":
      return sign * Math.floor((to - from) / 60_000);
    case "hour":
      return sign * Math.floor((to - from) / 3_600_000);
    case "day":
      return sign * Math.floor((to - from) / 86_400_000);
    case "week":
      return sign * Math.floor((to - from) / (7 * 86_400_000));
    case "calendar-month":
    case "calendar-quarter":
    case "calendar-year": {
      const f = fields(from);
      const t = fields(to);
      const months = (t.y - f.y) * 12 + (t.mo - f.mo);
      return sign * (unit === "calendar-month" ? months : unit === "calendar-quarter" ? t.y * 4 + Math.floor((t.mo - 1) / 3) - (f.y * 4 + Math.floor((f.mo - 1) / 3)) : t.y - f.y);
    }
    case "month":
    case "quarter":
    case "year": {
      const f = fields(from);
      const t = fields(to);
      let months = (t.y - f.y) * 12 + (t.mo - f.mo);
      // The last month counts only once the end has reached the same day and time of the month as the start (a short month's last day counts as reaching it).
      if (addMonths(from, months) > to) months -= 1;
      return sign * Math.trunc(unit === "month" ? months : unit === "quarter" ? months / 3 : months / 12);
    }
    default:
      return null;
  }
}

function dateTrunc(ms: Ms, unit: string): Ms | null {
  const f = fields(ms);
  switch (unit) {
    case "year":
      return Date.UTC(f.y, 0, 1);
    case "quarter":
      return Date.UTC(f.y, Math.floor((f.mo - 1) / 3) * 3, 1);
    case "month":
      return Date.UTC(f.y, f.mo - 1, 1);
    case "week":
      return Date.UTC(f.y, f.mo - 1, f.d - ((f.wd + 6) % 7));
    case "day":
      return Date.UTC(f.y, f.mo - 1, f.d);
    case "hour":
      return Date.UTC(f.y, f.mo - 1, f.d, f.h);
    case "minute":
      return Date.UTC(f.y, f.mo - 1, f.d, f.h, f.mi);
    case "second":
      return ms;
    default:
      return null;
  }
}

const part = (pick: (f: ReturnType<typeof fields>, ms: Ms) => number | string): Fn => (a) => {
  const ms = toMs(a[0]);
  return ms === null ? null : pick(fields(ms), ms);
};

const now = (): Ms => {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
};

export const DATE_FUNCTIONS: Record<string, Fn> = {
  TODAY: () => msToText(dateTrunc(now(), "day") as number),
  NOW: () => msToText(now(), true),
  DATE: (a) => {
    const y = whole(a[0]);
    const mo = whole(a[1]);
    const d = whole(a[2]);
    if (y === null || mo === null || d === null) return null;
    // Rolls over like Excel: month 14 is February of next year, day 0 is the last day of the month before.
    const ms = Date.UTC(y, mo - 1, d);
    return writable(ms) ? msToText(ms) : null;
  },
  DATEVALUE: (a) => {
    const ms = toMs(a[0]);
    return ms === null ? null : msToText(dateTrunc(ms, "day") as number);
  },
  YEAR: part((f) => f.y),
  QUARTER: part((f) => Math.ceil(f.mo / 3)),
  MONTH: part((f) => f.mo),
  MONTHNAME: part((f) => MONTHS[f.mo - 1]),
  DAY: part((f) => f.d),
  HOUR: part((f) => f.h),
  MINUTE: part((f) => f.mi),
  SECOND: part((f) => f.s),
  WEEKNUM: part((_f, ms) => isoWeek(ms)),
  // 1 is Sunday and 7 Saturday, as in Excel; WEEKDAY(date, 2) counts Monday as 1.
  WEEKDAY: (a) => {
    const ms = toMs(a[0]);
    if (ms === null) return null;
    const wd = fields(ms).wd;
    return toNumber(a[1]) === 2 ? ((wd + 6) % 7) + 1 : wd + 1;
  },
  DAYNAME: part((f) => DAYS[f.wd]),
  DATEADD: (a) => {
    const ms = toMs(a[0]);
    const n = toNumber(a[1]);
    if (ms === null || n === null) return null;
    const moved = dateAdd(ms, n, unitOf(a[2]));
    return moved === null || !writable(moved) ? null : msToText(moved, hasTime(a[0]));
  },
  DATEDIFF: (a) => {
    const start = toMs(a[0]);
    const end = toMs(a[1]);
    if (start === null || end === null) return null;
    return dateDiff(start, end, unitOf(a[2]));
  },
  EOMONTH: (a) => {
    const ms = toMs(a[0]);
    if (ms === null) return null;
    const moved = addMonths(ms, whole(a[1]) ?? 0);
    if (!writable(moved)) return null;
    const f = fields(moved);
    return msToText(Date.UTC(f.y, f.mo - 1, daysInMonth(f.y, f.mo)));
  },
  DATETRUNC: (a) => {
    const ms = toMs(a[0]);
    if (ms === null) return null;
    const unit = unitOf(a[1]);
    const cut = dateTrunc(ms, unit);
    return cut === null ? null : msToText(cut, ["hour", "minute", "second"].includes(unit));
  },
};

// ---- text --------------------------------------------------------------------------------------------------------------------------------

/** The characters of some text, an emoji counting as one (the length and the positions of every text function count these, as the database does). */
const characters = (s: string): string[] => Array.from(s);

/** Where `needle` first occurs in `hay` at or after the 1-based character `start`, counted in characters from 1; null when it does not. Looking for nothing finds the place it starts. */
function positionOf(hay: string, needle: string, start: number): number | null {
  const chars = characters(hay);
  const skip = Math.min(Math.max(0, start - 1), chars.length);
  const at = hay.indexOf(needle, chars.slice(0, skip).join("").length);
  return at < 0 ? null : characters(hay.slice(0, at)).length + 1;
}

/** The longest padding a text function will add. */
const MAX_PAD = 1_000_000;

/** `value` padded with copies of `fill` (cut to fit) up to `length` characters, on the left or the right; as it is when it is that long already. */
function padded(value: string, length: number, fill: string, left: boolean): string {
  const missing = Math.min(length, MAX_PAD) - characters(value).length;
  if (!(missing > 0)) return value;
  const unit = characters(fill);
  const padding = Array.from({ length: missing }, (_, i) => unit[i % unit.length]).join("");
  return left ? padding + value : value + padding;
}

/** Cuts text at the `instance`th occurrence of a delimiter (counted from the end when negative); the part before or after it. */
function around(source: string, delimiter: string, instance: number, side: "before" | "after"): string | null {
  if (delimiter === "" || instance === 0) return null;
  const positions: number[] = [];
  for (let at = source.indexOf(delimiter); at >= 0; at = source.indexOf(delimiter, at + delimiter.length)) positions.push(at);
  const chosen = instance > 0 ? positions[instance - 1] : positions[positions.length + instance];
  if (chosen === undefined) return null;
  return side === "before" ? source.slice(0, chosen) : source.slice(chosen + delimiter.length);
}

/** A regular expression from text, or null when it is not one (a bad pattern gives an empty cell rather than stopping the formula). */
function regex(pattern: unknown, flags = ""): RegExp | null {
  try {
    return new RegExp(text(pattern), flags);
  } catch {
    return null;
  }
}

/** The number formats TEXT understands: 0 and # digits, a thousands comma, a decimal point, a trailing %, and any text around them. */
function formatNumber(n: number, pattern: string): string {
  const match = /^([^0#,.]*)([#0,]*)(?:\.([0#]*))?(%?)(.*)$/.exec(pattern);
  if (!match) return String(n);
  const [, prefix, intPart, decPart = "", percent, suffix] = match;
  const value = percent ? n * 100 : n;
  const decimals = decPart.length;
  const fixed = Math.abs(value).toFixed(decimals);
  let [integer, fraction = ""] = fixed.split(".");
  // # leaves out trailing zeros of the fraction.
  const optional = (decPart.match(/#+$/) ?? [""])[0].length;
  for (let i = 0; i < optional && fraction.endsWith("0"); i++) fraction = fraction.slice(0, -1);
  const minInt = (intPart.match(/0/g) ?? []).length;
  integer = integer.padStart(minInt, "0");
  if (intPart.includes(",")) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 && Number(fixed) !== 0 ? "-" : ""}${prefix}${integer}${fraction ? `.${fraction}` : ""}${percent}${suffix}`;
}

/** The date formats TEXT understands: yyyy yy mmmm mmm mm m dddd ddd dd d hh mi ss (and "mm" right after hh or before ss means minutes). */
function formatDate(ms: Ms, pattern: string): string {
  const f = fields(ms);
  const tokens = /yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|[^ymdhs]+/gi;
  const parts = pattern.match(tokens) ?? [];
  return parts
    .map((token, i) => {
      const t = token.toLowerCase();
      const around = (offset: number) => (parts[i + offset] ?? "").toLowerCase();
      const isMinute = (t === "mm" || t === "m") && (around(-2) === "hh" || around(-2) === "h" || around(2) === "ss" || around(2) === "s") && (around(-1) === ":" || around(1) === ":");
      if (isMinute) return t === "mm" ? pad(f.mi) : String(f.mi);
      switch (t) {
        case "yyyy":
          return pad(f.y, 4);
        case "yy":
          return pad(f.y % 100);
        case "mmmm":
          return MONTHS[f.mo - 1];
        case "mmm":
          return MONTHS[f.mo - 1].slice(0, 3);
        case "mm":
          return pad(f.mo);
        case "m":
          return String(f.mo);
        case "dddd":
          return DAYS[f.wd];
        case "ddd":
          return DAYS[f.wd].slice(0, 3);
        case "dd":
          return pad(f.d);
        case "d":
          return String(f.d);
        case "hh":
          return pad(f.h);
        case "h":
          return String(f.h);
        case "ss":
          return pad(f.s);
        case "s":
          return String(f.s);
        default:
          return token;
      }
    })
    .join("");
}

export const TEXT_FUNCTIONS: Record<string, Fn> = {
  PROPER: (a) => text(a[0]).toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_m, lead: string, letter: string) => lead + letter.toUpperCase()),
  // Removes characters that do not print: control characters and the zero-width ones that arrive with pasted text.
  CLEAN: (a) => text(a[0]).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200d\ufeff]/g, ""),
  TEXT: (a) => {
    const pattern = text(a[1]);
    if (pattern === "") return text(a[0]);
    if (/[ymdhs]/i.test(pattern.replace(/"[^"]*"/g, "")) && !/^[^ymdhs]*[0#]/i.test(pattern)) {
      const ms = toMs(a[0]);
      return ms === null ? "" : formatDate(ms, pattern);
    }
    const n = toNumber(a[0]);
    return n === null ? text(a[0]) : formatNumber(n, pattern);
  },
  // Text as a number: thousands commas, a currency sign and a trailing % are allowed ("12%" is 0.12).
  VALUE: (a) => {
    const raw = text(a[0]).trim();
    if (raw === "") return null;
    const percent = raw.endsWith("%");
    const cleaned = raw.replace(/[,\s$€£¥₹]/g, "").replace(/%$/, "");
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(cleaned)) return null;
    const n = percent ? Number(cleaned) / 100 : Number(cleaned);
    // "1e999" is shaped like a number but is not one that fits: it is empty, as everywhere else.
    return Number.isFinite(n) ? n : null;
  },
  // 1-based position of the text, or empty when it is not there. FIND tells capitals apart; SEARCH does not.
  FIND: (a) => positionOf(text(a[1]), text(a[0]), whole(a[2]) ?? 1),
  SEARCH: (a) => positionOf(text(a[1]).toLowerCase(), text(a[0]).toLowerCase(), whole(a[2]) ?? 1),
  TEXTBEFORE: (a) => around(text(a[0]), text(a[1]), whole(a[2]) ?? 1, "before"),
  TEXTAFTER: (a) => around(text(a[0]), text(a[1]), whole(a[2]) ?? 1, "after"),
  TEXTBETWEEN: (a) => {
    const after = around(text(a[0]), text(a[1]), 1, "after");
    return after === null ? null : around(after, text(a[2]), 1, "before");
  },
  // SPLIT(text, delimiter, n): the nth piece, counting from 1; empty when there are fewer pieces.
  SPLIT: (a) => {
    const delimiter = text(a[1]);
    const n = whole(a[2]) ?? 1;
    if (delimiter === "") return n === 1 ? text(a[0]) : null;
    const pieces = text(a[0]).split(delimiter);
    return pieces[n - 1] ?? null;
  },
  // TEXTJOIN(delimiter, ignoreEmpty, text1, text2, ...)
  TEXTJOIN: (a) => {
    const ignoreEmpty = a[1] === true || /^(true|yes|1)$/i.test(text(a[1]));
    const pieces = a.slice(2).filter((v) => !(ignoreEmpty && isBlank(v))).map(text);
    return pieces.join(text(a[0]));
  },
  REPT: (a) => {
    const n = whole(a[1]);
    return n === null || n < 0 ? null : text(a[0]).repeat(Math.min(n, 10_000));
  },
  PADLEFT: (a) => {
    const length = whole(a[1]);
    return length === null ? null : padded(text(a[0]), length, text(a[2] ?? " ") || " ", true);
  },
  PADRIGHT: (a) => {
    const length = whole(a[1]);
    return length === null ? null : padded(text(a[0]), length, text(a[2] ?? " ") || " ", false);
  },
  EXACT: (a) => text(a[0]) === text(a[1]),
  REGEXMATCH: (a) => {
    const re = regex(a[1]);
    return re === null ? null : re.test(text(a[0]));
  },
  // The first match, or its first group when the pattern has one; empty when nothing matches.
  REGEXEXTRACT: (a) => {
    const re = regex(a[1]);
    if (re === null) return null;
    const m = re.exec(text(a[0]));
    return m === null ? null : (m[1] ?? m[0]);
  },
  REGEXREPLACE: (a) => {
    const re = regex(a[1], "g");
    return re === null ? null : text(a[0]).replace(re, text(a[2]));
  },
};

// ---- more date functions: the ones Excel has beyond the base set --------------------------------------------------------------------------
// Week numbers and weekdays in Excel's return types, working days (with the holidays, the weekend codes and masks of the .INTL forms), the year fraction of a day-count basis,
// the full DATEDIF, serial numbers, Unix time, fiscal calendars and time-zone conversion. Dates stay text and calendar dates, as above.

const DAY_MS = 86_400_000;
/** Whole days since 1970-01-01. */
const dayNumber = (ms: Ms): number => Math.floor(ms / DAY_MS);
const dayStart = (ms: Ms): Ms => dayNumber(ms) * DAY_MS;

/** The weekday (0 = Sunday) a WEEKNUM or WEEKDAY return type starts its week on, or null for a type that does not exist. */
function weekStartOf(type: number): number | null {
  if (type === 1 || type === 17) return 0;
  if (type === 2) return 1;
  if (type >= 11 && type <= 16) return type - 10;
  return null;
}

/** Excel's WEEKNUM: week 1 is the week with 1 January in it; the week starts on Sunday for type 1 and Monday for type 2, or the day type 11–17 names. Type 21 is the ISO week. */
function weekNumberOf(ms: Ms, type: number): number | null {
  if (type === 21) return isoWeek(ms);
  const start = weekStartOf(type);
  if (start === null) return null;
  const f = fields(ms);
  const jan1 = Date.UTC(f.y, 0, 1);
  const dayOfYear = dayNumber(ms) - dayNumber(jan1);
  const offset = (fields(jan1).wd - start + 7) % 7;
  return Math.floor((dayOfYear + offset) / 7) + 1;
}

const isoYearOf = (ms: Ms): number => {
  const d = new Date(ms);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  return d.getUTCFullYear();
};

/** The days of the week that are not working days, as seven booleans from Sunday (0) to Saturday (6), from a WORKDAY.INTL weekend argument: a code 1–7 or 11–17, or a string of seven 0s and 1s starting on Monday. */
function weekendOf(arg: unknown): boolean[] | null {
  const none = (): boolean[] => [false, false, false, false, false, false, false];
  if (arg === undefined || isBlank(arg)) return Object.assign(none(), { 0: true, 6: true });
  const raw = text(arg).trim();
  if (/^[01]{7}$/.test(raw)) {
    const mask = none();
    for (let i = 0; i < 7; i++) mask[(i + 1) % 7] = raw[i] === "1";
    return mask.some((x) => !x) ? mask : null;
  }
  const code = toNumber(arg);
  if (code === null) return null;
  const mask = none();
  if (code >= 1 && code <= 7) {
    // 1 = Saturday and Sunday, 2 = Sunday and Monday, ... 7 = Friday and Saturday
    mask[(5 + code) % 7] = true;
    mask[(6 + code) % 7] = true;
    return mask;
  }
  if (code >= 11 && code <= 17) {
    // 11 = Sunday only, 12 = Monday only, ... 17 = Saturday only
    mask[(code - 11) % 7] = true;
    return mask;
  }
  return null;
}

function holidaysOf(args: unknown[]): Set<number> {
  const set = new Set<number>();
  for (const a of args) {
    const ms = toMs(a);
    if (ms !== null) set.add(dayNumber(ms));
  }
  return set;
}

function networkDays(a: Ms, b: Ms, weekend: boolean[], holidays: Set<number>): number {
  const [from, to, sign] = a <= b ? [dayNumber(a), dayNumber(b), 1] : [dayNumber(b), dayNumber(a), -1];
  let count = 0;
  for (let d = from; d <= to && d - from < 4_000_000; d++) {
    const wd = new Date(d * DAY_MS).getUTCDay();
    if (!weekend[wd] && !holidays.has(d)) count++;
  }
  return sign * count;
}

function workDay(start: Ms, days: number, weekend: boolean[], holidays: Set<number>): Ms | null {
  let d = dayNumber(start);
  const step = days >= 0 ? 1 : -1;
  let left = Math.abs(days);
  for (let guard = 0; left > 0 && guard < 400_000; guard++) {
    d += step;
    const wd = new Date(d * DAY_MS).getUTCDay();
    if (!weekend[wd] && !holidays.has(d)) left--;
  }
  return left > 0 ? null : d * DAY_MS;
}

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** DAYS360 between two dates: the US (NASD) method, or the European one. */
export function days360(a: Ms, b: Ms, european: boolean): number {
  const f = fields(a);
  const t = fields(b);
  let d1 = f.d;
  let d2 = t.d;
  if (european) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    const lastFeb = (x: ReturnType<typeof fields>) => x.mo === 2 && x.d === daysInMonth(x.y, 2);
    if (lastFeb(f) && lastFeb(t)) d2 = 30;
    if (lastFeb(f)) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
    if (d1 === 31) d1 = 30;
  }
  return (t.y - f.y) * 360 + (t.mo - f.mo) * 30 + (d2 - d1);
}

/** YEARFRAC on one of Excel's five day-count bases. */
export function yearFraction(a: Ms, b: Ms, basis: number): number | null {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const f = fields(from);
  const t = fields(to);
  const days = dayNumber(to) - dayNumber(from);
  switch (basis) {
    case 0:
      return days360(from, to, false) / 360;
    case 4:
      return days360(from, to, true) / 360;
    case 2:
      return days / 360;
    case 3:
      return days / 365;
    case 1: {
      // actual/actual: days over the average year length of the years spanned (Excel's rule)
      if (f.y === t.y) return days / (isLeap(f.y) ? 366 : 365);
      let total = 0;
      for (let y = f.y; y <= t.y; y++) total += isLeap(y) ? 366 : 365;
      return days / (total / (t.y - f.y + 1));
    }
    default:
      return null;
  }
}

/** The part of DATEDIF: complete years (Y), months (M), days (D), or the days (MD), months (YM) or days (YD) left once the larger units are taken out. */
function dateDif(a: Ms, b: Ms, unit: string): number | null {
  if (b < a) return null;
  switch (unit) {
    case "Y":
      return dateDiff(a, b, "year");
    case "M":
      return dateDiff(a, b, "month");
    case "D":
      return dayNumber(b) - dayNumber(a);
    case "YM":
      return (dateDiff(a, b, "month") as number) % 12;
    case "MD": {
      const months = dateDiff(a, b, "month") as number;
      return dayNumber(b) - dayNumber(addMonths(a, months));
    }
    case "YD": {
      const years = dateDiff(a, b, "year") as number;
      return dayNumber(b) - dayNumber(addMonths(a, years * 12));
    }
    default:
      return null;
  }
}

type SerialSystem = "1900" | "excel" | "1904";
const serialSystem = (v: unknown): SerialSystem => {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "1904" ? "1904" : s === "excel" || s === "1900 bug" || s === "excel1900" ? "excel" : "1900";
};

/** Excel's 1900 date system: 1 is 1900-01-01, and the non-existent 1900-02-29 is counted, so every date from 1 March 1900 is its days since 1899-12-30. */
const EXCEL_EPOCH_DAY = dayNumber(Date.UTC(1899, 11, 30));

const PART_UNITS: Record<string, string> = { year: "year", yyyy: "year", yy: "year", quarter: "quarter", qq: "quarter", q: "quarter", month: "month", mm: "month", m: "month", week: "week", wk: "week", ww: "week", day: "day", dd: "day", d: "day", dayofyear: "dayofyear", dy: "dayofyear", y: "dayofyear", weekday: "weekday", dw: "weekday", hour: "hour", hh: "hour", minute: "minute", mi: "minute", n: "minute", second: "second", ss: "second", s: "second" };

function datePart(ms: Ms, unit: string): number | string | null {
  const f = fields(ms);
  switch (PART_UNITS[unit.toLowerCase()]) {
    case "year":
      return f.y;
    case "quarter":
      return Math.ceil(f.mo / 3);
    case "month":
      return f.mo;
    case "week":
      return isoWeek(ms);
    case "day":
      return f.d;
    case "dayofyear":
      return dayNumber(ms) - dayNumber(Date.UTC(f.y, 0, 1)) + 1;
    case "weekday":
      return f.wd + 1;
    case "hour":
      return f.h;
    case "minute":
      return f.mi;
    case "second":
      return f.s;
    default:
      return null;
  }
}

/** The offset of a time zone from UTC at an instant, in minutes. */
function zoneOffsetMinutes(instant: number, zone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / 60_000);
  } catch {
    return null;
  }
}

/** The instant a wall-clock reading (as calendar milliseconds) is in a zone. Null when that reading does not exist there (the hour skipped when clocks go forward). */
function instantOf(wall: Ms, zone: string): number | null {
  const first = zoneOffsetMinutes(wall, zone);
  if (first === null) return null;
  let instant = wall - first * 60_000;
  const second = zoneOffsetMinutes(instant, zone);
  if (second === null) return null;
  if (second !== first) instant = wall - second * 60_000;
  const check = zoneOffsetMinutes(instant, zone);
  // the reading must come back the same when the instant is written in the zone again
  return check !== null && instant + check * 60_000 === wall ? instant : null;
}

export const EXTRA_DATE_FUNCTIONS: Record<string, Fn> = {
  EDATE: (a) => {
    const ms = toMs(a[0]);
    const months = whole(a[1]);
    if (ms === null || months === null) return null;
    const moved = addMonths(ms, months);
    return writable(moved) ? msToText(dayStart(moved)) : null;
  },
  ISOWEEKNUM: part((_f, ms) => isoWeek(ms)),
  ISOYEAR: part((_f, ms) => isoYearOf(ms)),
  // WEEKNUM(date, [type]): without a type the ISO week, as in this tool's earlier WEEKNUM; with one, Excel's return types (1, 2, 11–17, 21).
  WEEKNUM: (a) => {
    const ms = toMs(a[0]);
    if (ms === null) return null;
    if (a[1] === undefined || isBlank(a[1])) return isoWeek(ms);
    const type = whole(a[1]);
    return type === null ? null : weekNumberOf(ms, type);
  },
  // WEEKDAY(date, [type]): 1 Sunday = 1 (default), 2 Monday = 1, 3 Monday = 0, 11–17 a week that starts on Monday … Sunday.
  WEEKDAY: (a) => {
    const ms = toMs(a[0]);
    if (ms === null) return null;
    const wd = fields(ms).wd;
    const type = a[1] === undefined || isBlank(a[1]) ? 1 : whole(a[1]);
    if (type === 1) return wd + 1;
    if (type === 2) return ((wd + 6) % 7) + 1;
    if (type === 3) return (wd + 6) % 7;
    if (type !== null && type >= 11 && type <= 17) return ((wd - (type - 10) + 7) % 7) + 1;
    return null;
  },
  NETWORKDAYS: (a) => {
    const [s, e] = [toMs(a[0]), toMs(a[1])];
    return s === null || e === null ? null : networkDays(s, e, weekendOf(undefined)!, holidaysOf(a.slice(2)));
  },
  "NETWORKDAYS.INTL": (a) => {
    const [s, e] = [toMs(a[0]), toMs(a[1])];
    const weekend = weekendOf(a[2]);
    return s === null || e === null || weekend === null ? null : networkDays(s, e, weekend, holidaysOf(a.slice(3)));
  },
  WORKDAY: (a) => {
    const [s, n] = [toMs(a[0]), whole(a[1])];
    if (s === null || n === null) return null;
    const out = workDay(s, n, weekendOf(undefined)!, holidaysOf(a.slice(2)));
    return out === null ? null : msToText(out);
  },
  "WORKDAY.INTL": (a) => {
    const [s, n] = [toMs(a[0]), whole(a[1])];
    const weekend = weekendOf(a[2]);
    if (s === null || n === null || weekend === null) return null;
    const out = workDay(s, n, weekend, holidaysOf(a.slice(3)));
    return out === null ? null : msToText(out);
  },
  YEARFRAC: (a) => {
    const [s, e] = [toMs(a[0]), toMs(a[1])];
    const basis = a[2] === undefined || isBlank(a[2]) ? 0 : whole(a[2]);
    return s === null || e === null || basis === null ? null : yearFraction(s, e, basis);
  },
  DAYS: (a) => {
    const [e, s] = [toMs(a[0]), toMs(a[1])];
    return e === null || s === null ? null : dayNumber(e) - dayNumber(s);
  },
  DAYS360: (a) => {
    const [s, e] = [toMs(a[0]), toMs(a[1])];
    return s === null || e === null ? null : days360(s, e, a[2] !== undefined && /^(true|1|yes)$/i.test(text(a[2])));
  },
  // DATEDIF(start, end, unit): "Y", "M" and "D" count complete years, months and days (the same as DATEDIFF, which also accepts words and gives a negative number when the end is
  // first); "YM", "MD" and "YD" are what is left over once the larger units are taken out, and are empty when the end is before the start, as in Excel.
  DATEDIF: (a) => {
    const [s, e] = [toMs(a[0]), toMs(a[1])];
    if (s === null || e === null) return null;
    const unit = text(a[2]).trim().toUpperCase();
    if (unit === "YM" || unit === "MD" || unit === "YD") return dateDif(s, e, unit);
    return DATE_FUNCTIONS.DATEDIFF(a);
  },
  // TIME(hour, minute, second): the part of a day, 0 up to (not including) 1.
  TIME: (a) => {
    const [h, m, s] = [whole(a[0]), whole(a[1]), whole(a[2])];
    if (h === null || m === null || s === null) return null;
    const seconds = h * 3600 + m * 60 + s;
    return (((seconds % 86400) + 86400) % 86400) / 86400;
  },
  TIMEVALUE: (a) => {
    const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text(a[0]));
    if (!m) return null;
    let h = Number(m[1]);
    if (m[4]) h = (h % 12) + (m[4].toLowerCase() === "pm" ? 12 : 0);
    return (h * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) / 86400;
  },
  // DATESERIAL(date): the day number in Excel's 1900 system (2024-01-05 is 45296). DATEFROMSERIAL is its inverse.
  // The optional system: "excel" counts as Excel's 1900 system does, with its day that never was (serial 60 is 1900-02-29); "1904" counts from 1904-01-01 (serial 0), the system of Excel for the Mac.
  DATESERIAL: (a) => {
    const system = serialSystem(a[1]);
    if (system === "excel" && typeof a[0] === "string" && /^\s*1900-02-29\s*$/.test(a[0])) return 60;
    const ms = toMs(a[0]);
    if (ms === null) return null;
    if (system === "1904") return dayNumber(ms) - dayNumber(Date.UTC(1904, 0, 1));
    const days = dayNumber(ms) - EXCEL_EPOCH_DAY;
    if (system === "excel") return days <= 60 ? days - 1 : days;
    return days < 60 && days >= 1 ? days - 1 : days;
  },
  DATEFROMSERIAL: (a) => {
    const system = serialSystem(a[1]);
    const n = toNumber(a[0]);
    if (n === null) return null;
    if (system === "1904") {
      if (n < 0) return null;
      const ms1904 = Math.floor(n) * DAY_MS + dayNumber(Date.UTC(1904, 0, 1)) * DAY_MS;
      return writable(ms1904) ? msToText(ms1904, n % 1 !== 0) : null;
    }
    if (n < 1) return null;
    const days = Math.floor(n);
    if (system === "excel" && days === 60) return "1900-02-29";
    const ms = (days < 60 ? days + 1 : days) * DAY_MS + EXCEL_EPOCH_DAY * DAY_MS;
    return writable(ms) ? msToText(ms, n % 1 !== 0) : null;
  },
  // UNIXTIME(date): seconds since 1970-01-01 (the calendar clock, no zone). FROMUNIXTIME(n, [unit]) takes seconds, or "ms".
  UNIXTIME: (a) => {
    const ms = toMs(a[0]);
    return ms === null ? null : Math.floor(ms / 1000);
  },
  FROMUNIXTIME: (a) => {
    const n = toNumber(a[0]);
    if (n === null) return null;
    const ms = text(a[1]).toLowerCase() === "ms" ? n : n * 1000;
    return writable(ms) ? msToText(ms, true) : null;
  },
  DATEPART: (a) => {
    const ms = toMs(a[1]);
    return ms === null ? null : (datePart(ms, text(a[0])) as number | string | null);
  },
  DATENAME: (a) => {
    const ms = toMs(a[1]);
    if (ms === null) return null;
    const unit = PART_UNITS[text(a[0]).toLowerCase()];
    if (unit === "month") return MONTHS[fields(ms).mo - 1];
    if (unit === "weekday") return DAYS[fields(ms).wd];
    return datePart(ms, text(a[0]));
  },
  MAKEDATE: (a) => DATE_FUNCTIONS.DATE(a),
  ISDATE: (a) => toMs(a[0]) !== null,
  // FISCALYEAR(date, [first month of the fiscal year = 1]): named for the year it ends in, so a year starting in April 2024 is FY2025.
  FISCALYEAR: (a) => {
    const ms = toMs(a[0]);
    const start = a[1] === undefined || isBlank(a[1]) ? 1 : whole(a[1]);
    if (ms === null || start === null || start < 1 || start > 12) return null;
    const f = fields(ms);
    return start === 1 ? f.y : f.mo >= start ? f.y + 1 : f.y;
  },
  FISCALQUARTER: (a) => {
    const ms = toMs(a[0]);
    const start = a[1] === undefined || isBlank(a[1]) ? 1 : whole(a[1]);
    if (ms === null || start === null || start < 1 || start > 12) return null;
    return Math.floor(((fields(ms).mo - start + 12) % 12) / 3) + 1;
  },
  FISCALMONTH: (a) => {
    const ms = toMs(a[0]);
    const start = a[1] === undefined || isBlank(a[1]) ? 1 : whole(a[1]);
    if (ms === null || start === null || start < 1 || start > 12) return null;
    return ((fields(ms).mo - start + 12) % 12) + 1;
  },
  // CONVERTTZ(datetime, from zone, to zone): the same moment on another clock, with daylight-saving rules ("America/New_York"). Empty when the reading does not exist in the first zone.
  CONVERTTZ: (a) => {
    const wall = toMs(a[0]);
    if (wall === null) return null;
    const instant = instantOf(wall, text(a[1]));
    if (instant === null) return null;
    const offset = zoneOffsetMinutes(instant, text(a[2]));
    return offset === null ? null : msToText(instant + offset * 60_000, true);
  },
  // TZOFFSET(datetime, zone): the zone's offset from UTC at that time, in hours.
  TZOFFSET: (a) => {
    const wall = toMs(a[0]);
    if (wall === null) return null;
    const instant = instantOf(wall, text(a[1]));
    const offset = instant === null ? null : zoneOffsetMinutes(instant, text(a[1]));
    return offset === null ? null : offset / 60;
  },
};
