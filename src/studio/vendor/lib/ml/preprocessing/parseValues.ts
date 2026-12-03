// Reading numbers and dates the way people write them in other countries and other programs: "1.234,56", "(1,234.56)", "€ 12,50", "12%", "05.01.2024", "5 janvier 2024", "20240105", an Excel serial 45296, a Unix time 1704412800.
// What the "Using locale" of Power Query, KNIME's Locale settings and Tableau's data-type menu do. Pure functions, no dependencies, shared by the transform step and its Python twin's tests.

export type DecimalSetting = "." | "," | "auto";

export interface NumberParseOptions {
  /** The decimal mark; "auto" reads the last separator as the mark when both occur, and a single "," or "." followed by other than three digits as one. */
  decimal?: DecimalSetting;
  /** What groups digits: any of space, no-break space, apostrophe, ".", ","; empty means "whatever is not the decimal mark". */
  thousands?: string;
  /** Strip currency signs and ISO codes. */
  currency?: boolean;
  /** A trailing % divides by 100 (percentAs "fraction") or just goes (percentAs "number"). */
  percentAs?: "fraction" | "number";
}

const CURRENCY = /(?:[$€£¥₹₩₽₺₪฿₫₴₦]|\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|CNY|INR|SEK|NOK|DKK|PLN|CZK|HUF|BRL|MXN|ZAR|RUB|TRY|KRW)\b|\bkr\b|\bCHF\b|\bFr\.?|\bR\$|\bRs\.?)/gi;
const SPACES = /[   \s]/g;

export interface NumberParse {
  value: number | null;
  /** The text could be read two ways ("1,234": one thousand two hundred thirty-four, or 1.234) and the setting picked one. */
  ambiguous?: boolean;
}

/** Reads one number. null when the text is not a number in the given convention. */
export function parseNumber(raw: unknown, options: NumberParseOptions = {}): NumberParse {
  if (typeof raw === "number") return { value: Number.isFinite(raw) ? raw : null };
  if (raw === null || raw === undefined) return { value: null };
  let s = String(raw).trim();
  if (s === "") return { value: null };
  const decimalSetting = options.decimal ?? "auto";
  let negative = false;
  // Accounting negative (1,234.50), a trailing minus 1234.50- , a leading minus or a Unicode minus.
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[−‒–]/g, "-");
  if (/-$/.test(s)) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (/^[-+]/.test(s)) {
    if (s[0] === "-") negative = !negative;
    s = s.slice(1).trim();
  }
  let percent = false;
  if (/%$/.test(s)) {
    percent = true;
    s = s.slice(0, -1).trim();
  }
  if (options.currency !== false) s = s.replace(CURRENCY, "").trim();
  if (/[-+]/.test(s.replace(/[eE][-+]?\d+$/, ""))) return { value: null };
  // Spaces between digits (1 234,56 or 1 234,56 with a no-break space) are group marks.
  s = s.replace(/(\d)[\s\u00a0\u202f\u2009]+(?=\d)/g, "$1\u0001");
  if (s === "") return { value: null };

  let ambiguous = false;
  let decimal: "." | "," | null;
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  if (decimalSetting === "auto") {
    if (dots > 0 && commas > 0) decimal = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    else if (dots + commas === 0) decimal = null;
    else {
      const sep = dots > 0 ? "." : ",";
      const count = dots > 0 ? dots : commas;
      const after = s.slice(s.lastIndexOf(sep) + 1);
      if (count > 1) decimal = null; // 1.234.567: the mark groups
      else if (/^\d{3}$/.test(after) && !/^0/.test(s)) {
        // "1,234" or "1.234": a group of three, so a thousands mark... unless it is the only way to read a decimal. Read it as a group, and say so.
        decimal = null;
        ambiguous = true;
      } else decimal = sep;
    }
  } else decimal = decimalSetting;

  // Remove the groups.
  const groupChars = "\u0001" + (options.thousands !== undefined && options.thousands !== "" ? options.thousands : decimal === "." ? ",'   " : decimal === "," ? ".'   " : ",.'   ");
  const clean: string[] = [];
  let seenDecimal = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (decimal !== null && ch === decimal) {
      if (seenDecimal) return { value: null };
      seenDecimal = true;
      clean.push(".");
    } else if (groupChars.includes(ch)) {
      // A group mark inside the number only (not leading, not trailing, not after the decimal mark).
      if (seenDecimal || i === 0 || i === s.length - 1) return { value: null };
    } else clean.push(ch);
  }
  const text = clean.join("");
  if (!/^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(text)) return { value: null };
  let n = Number(text);
  if (!Number.isFinite(n)) return { value: null };
  if (percent && (options.percentAs ?? "fraction") === "fraction") n /= 100;
  return { value: negative ? -n : n, ...(ambiguous ? { ambiguous } : {}) };
}

// ---- dates -------------------------------------------------------------------------------------------------------------------------------------------------------

export type DateLocale = "en" | "de" | "fr" | "es" | "it" | "pt" | "nl";

const MONTHS: Record<DateLocale, { long: string[]; short: string[] }> = {
  en: { long: ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"], short: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] },
  de: { long: ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"], short: ["jan", "feb", "mär", "apr", "mai", "jun", "jul", "aug", "sep", "okt", "nov", "dez"] },
  fr: { long: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"], short: ["janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc"] },
  es: { long: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"], short: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] },
  it: { long: ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"], short: ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"] },
  pt: { long: ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"], short: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"] },
  nl: { long: ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"], short: ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"] },
};

const strip = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\.$/, "");

function monthIndex(name: string, locale: DateLocale): number {
  const n = strip(name);
  for (const loc of [locale, "en" as DateLocale]) {
    const { long, short } = MONTHS[loc];
    const i = long.findIndex((m) => strip(m) === n);
    if (i >= 0) return i + 1;
    const j = short.findIndex((m) => strip(m) === n || strip(m).slice(0, 3) === n);
    if (j >= 0) return j + 1;
  }
  return -1;
}

export interface DateParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  ms: number;
  /** Offset from UTC in minutes when the text carries one. */
  offset: number | null;
}

const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Turns a format ("dd.MM.yyyy HH:mm", "d MMMM yyyy", "yyyyMMdd") into a reader. */
function compileFormat(format: string, locale: DateLocale, pivot: number): (text: string) => DateParts | null {
  const tokens = format.match(/yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|H|hh|h|mm|m|ss|s|fff|f+|tt|a|zzz|z|Z|'[^']*'|[^yMdHhmsfaztZ']+|./g) ?? [];
  const groups: string[] = [];
  let pattern = "^\\s*";
  for (const t of tokens) {
    switch (t) {
      case "yyyy":
        pattern += "(\\d{4})";
        groups.push("yyyy");
        break;
      case "yy":
        pattern += "(\\d{2})";
        groups.push("yy");
        break;
      case "MMMM":
      case "MMM":
        pattern += "([\\p{L}.]+)";
        groups.push("name");
        break;
      case "MM":
        pattern += "(\\d{2})";
        groups.push("M");
        break;
      case "M":
        pattern += "(\\d{1,2})";
        groups.push("M");
        break;
      case "dd":
        pattern += "(\\d{2})";
        groups.push("d");
        break;
      case "d":
        pattern += "(\\d{1,2})";
        groups.push("d");
        break;
      case "HH":
      case "hh":
        pattern += "(\\d{2})";
        groups.push(t === "HH" ? "H" : "h");
        break;
      case "H":
      case "h":
        pattern += "(\\d{1,2})";
        groups.push(t);
        break;
      case "mm":
        pattern += "(\\d{2})";
        groups.push("mi");
        break;
      case "m":
        pattern += "(\\d{1,2})";
        groups.push("mi");
        break;
      case "ss":
        pattern += "(\\d{2})";
        groups.push("s");
        break;
      case "s":
        pattern += "(\\d{1,2})";
        groups.push("s");
        break;
      case "tt":
      case "a":
        pattern += "([AaPp]\\.?[Mm]\\.?)";
        groups.push("ampm");
        break;
      case "z":
      case "zzz":
      case "Z":
        pattern += "(Z|[+-]\\d{2}:?\\d{2})";
        groups.push("tz");
        break;
      default:
        if (/^f+$/.test(t)) {
          pattern += "(\\d{1,9})";
          groups.push("frac");
        } else if (t.startsWith("'")) pattern += t.slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        else pattern += /^\s+$/.test(t) ? "\\s+" : t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  pattern += "\\s*$";
  const re = new RegExp(pattern, "u");
  return (text) => {
    const m = re.exec(text);
    if (!m) return null;
    const parts: DateParts = { y: 1970, m: 1, d: 1, h: 0, mi: 0, s: 0, ms: 0, offset: null };
    let pm: boolean | null = null;
    let hour12 = false;
    groups.forEach((g, i) => {
      const v = m[i + 1];
      switch (g) {
        case "yyyy":
          parts.y = +v;
          break;
        case "yy": {
          const two = +v;
          // A two-digit year within `pivot` years of now is this century, otherwise the last one: 24 → 2024, 85 → 1985 (pivot 30 → up to 2054).
          const base = Math.floor(new Date().getUTCFullYear() / 100) * 100;
          parts.y = base + two > new Date().getUTCFullYear() + pivot ? base - 100 + two : base + two;
          break;
        }
        case "name":
          parts.m = monthIndex(v, locale);
          break;
        case "M":
          parts.m = +v;
          break;
        case "d":
          parts.d = +v;
          break;
        case "H":
          parts.h = +v;
          break;
        case "h":
          parts.h = +v;
          hour12 = true;
          break;
        case "mi":
          parts.mi = +v;
          break;
        case "s":
          parts.s = +v;
          break;
        case "ampm":
          pm = /^p/i.test(v);
          break;
        case "frac":
          parts.ms = Math.round(Number(`0.${v}`) * 1000);
          break;
        case "tz": {
          if (v === "Z") parts.offset = 0;
          else {
            const sign = v[0] === "-" ? -1 : 1;
            const digits = v.replace(/[^\d]/g, "");
            parts.offset = sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4));
          }
          break;
        }
      }
    });
    if (hour12 || pm !== null) {
      if (parts.h < 1 || parts.h > 12) return null;
      parts.h = (parts.h % 12) + (pm ? 12 : 0);
    }
    if (parts.m < 1 || parts.m > 12 || parts.d < 1 || parts.d > daysIn(parts.y, parts.m) || parts.h > 23 || parts.mi > 59 || parts.s > 59) return null;
    return parts;
  };
}

export interface DateParseOptions {
  /** Formats tried in order. Empty: the common ones, ISO first. */
  formats?: string[];
  locale?: DateLocale;
  /** For "05/01/2024" with no format: read the day first (true) or the month first (false). */
  dayFirst?: boolean;
  /** Two-digit years up to this many years after this year are this century. */
  twoDigitYearPivot?: number;
  /** A number as a date: an Excel serial, or Unix time in this unit. */
  numberAs?: "excel-1900" | "excel-1904" | "unix-s" | "unix-ms" | "unix-us" | "unix-ns" | "none";
  /** Interpret the text as being in this IANA time zone when it has no offset of its own, and write it in `to` (both optional; none means the clock as written). */
  fromTimeZone?: string;
  toTimeZone?: string;
}

const DEFAULT_FORMATS = ["yyyy-MM-dd'T'HH:mm:ss.fffzzz", "yyyy-MM-dd'T'HH:mm:sszzz", "yyyy-MM-dd'T'HH:mm:ss.fff", "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm:ss.fff", "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm", "yyyy-MM-dd", "yyyy/MM/dd", "yyyy.MM.dd", "yyyyMMdd", "d MMMM yyyy", "d MMM yyyy", "MMMM d, yyyy", "MMM d, yyyy", "d-MMM-yyyy", "d-MMM-yy", "dd MMM yy"];

/** The offset (minutes east of UTC) a time zone has at a moment. */
export function zoneOffsetMinutes(zone: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(utcMs));
  const get = (t: string): number => +(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

function toMs(p: DateParts): number {
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s, p.ms);
}

/**
 * The moment in UTC milliseconds for a clock reading in a zone. A clock time that happens twice (the hour the clocks go back) is the first time; one that never happens (the hour they skip) is read with the offset from
 * before the jump, so 02:30 on the day the clocks go forward from 02:00 to 03:00 is 03:30 on the new clock (what Python's zoneinfo, Luxon and Java's ZonedDateTime give).
 */
function zonedToUtc(clockMs: number, zone: string): number {
  const DAY = 86_400_000;
  const before = zoneOffsetMinutes(zone, clockMs - DAY);
  const after = zoneOffsetMinutes(zone, clockMs + DAY);
  if (before === after) return clockMs - before * 60000;
  const viaBefore = clockMs - before * 60000;
  const viaAfter = clockMs - after * 60000;
  const okBefore = zoneOffsetMinutes(zone, viaBefore) === before;
  const okAfter = zoneOffsetMinutes(zone, viaAfter) === after;
  if (okBefore && okAfter) return Math.min(viaBefore, viaAfter);
  if (okBefore) return viaBefore;
  if (okAfter) return viaAfter;
  return viaBefore;
}

const pad = (n: number, w = 2): string => String(Math.abs(n)).padStart(w, "0");

export function formatClock(ms: number, withTime: boolean): string {
  const d = new Date(ms);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (!withTime) return date;
  const base = `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return d.getUTCMilliseconds() ? `${base}.${pad(d.getUTCMilliseconds(), 3)}` : base;
}

export interface DateParse {
  /** Calendar milliseconds (the clock as it reads in the target zone), or null. */
  ms: number | null;
  hasTime: boolean;
}

const compiled = new Map<string, (text: string) => DateParts | null>();
function reader(format: string, locale: DateLocale, pivot: number): (text: string) => DateParts | null {
  const key = `${format}|${locale}|${pivot}`;
  let r = compiled.get(key);
  if (!r) {
    r = compileFormat(format, locale, pivot);
    if (compiled.size > 200) compiled.clear();
    compiled.set(key, r);
  }
  return r;
}

/** Reads one date or date-time. */
export function parseDate(raw: unknown, options: DateParseOptions = {}): DateParse {
  const none: DateParse = { ms: null, hasTime: false };
  if (raw === null || raw === undefined || raw === "") return none;
  const locale = options.locale ?? "en";
  const pivot = options.twoDigitYearPivot ?? 30;
  const numberAs = options.numberAs ?? "none";
  let utc: number | null = null;
  let hasTime = false;
  let offset: number | null = null;
  let clock: number | null = null;

  const numeric = typeof raw === "number" ? raw : /^-?\d+(\.\d+)?$/.test(String(raw).trim()) && String(raw).trim().length !== 8 ? Number(String(raw).trim()) : null;
  if (numeric !== null && numberAs !== "none") {
    switch (numberAs) {
      case "excel-1900": {
        // Excel counts 29 February 1900 (which did not exist): serials from 61 on are one day ahead of the calendar.
        const whole = Math.floor(numeric);
        if (numeric < 0 || numeric >= 2_958_466) return none;
        const days = whole > 60 ? whole - 25569 : whole - 25568;
        clock = (days + (numeric - whole)) * 86_400_000;
        hasTime = numeric !== whole;
        break;
      }
      case "excel-1904":
        clock = (numeric - 24107) * 86_400_000;
        hasTime = numeric !== Math.floor(numeric);
        break;
      case "unix-s":
        utc = numeric * 1000;
        hasTime = true;
        break;
      case "unix-ms":
        utc = numeric;
        hasTime = true;
        break;
      case "unix-us":
        utc = numeric / 1000;
        hasTime = true;
        break;
      case "unix-ns":
        utc = numeric / 1_000_000;
        hasTime = true;
        break;
    }
    if (clock !== null) clock = Math.round(clock / 1000) * 1000;
    if (utc !== null) utc = Math.round(utc);
  } else {
    const text = String(raw).trim();
    const formats = options.formats && options.formats.length ? options.formats : null;
    let parts: DateParts | null = null;
    if (formats) {
      for (const f of formats) {
        parts = reader(f, locale, pivot)(text);
        if (parts) {
          hasTime = /[Hhms]/.test(f.replace(/'[^']*'/g, ""));
          break;
        }
      }
    } else {
      for (const f of DEFAULT_FORMATS) {
        parts = reader(f, locale, pivot)(text);
        if (parts) {
          hasTime = /[Hhms]/.test(f.replace(/'[^']*'/g, ""));
          break;
        }
      }
      if (!parts) {
        // A numeric date with separators and no format: dd/mm/yyyy or mm/dd/yyyy, by the dayFirst setting; a four-digit year may lead or trail.
        const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
        if (m) {
          const a = +m[1];
          const b = +m[2];
          const dayFirst = options.dayFirst ?? false;
          const [d, mo] = dayFirst || a > 12 ? [a, b] : [b, a];
          let y = +m[3];
          if (m[3].length === 2) {
            const now = new Date().getUTCFullYear();
            const base = Math.floor(now / 100) * 100;
            y = base + y > now + pivot ? base - 100 + y : base + y;
          }
          if (mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo)) {
            parts = { y, m: mo, d, h: m[4] ? +m[4] : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0, ms: 0, offset: null };
            hasTime = m[4] !== undefined;
          }
        }
      }
    }
    if (!parts) return none;
    if (parts.offset !== null) {
      offset = parts.offset;
      utc = toMs(parts) - parts.offset * 60000;
    } else clock = toMs(parts);
  }

  // Zones. A moment with its own offset (or a Unix time) is an instant; a clock reading is an instant only if its zone is said. With a target zone the result is the clock there; with a source zone and no target it is UTC;
  // with neither, a clock reading stays as written.
  if (options.toTimeZone) {
    const instant = utc ?? (clock === null ? null : options.fromTimeZone ? zonedToUtc(clock, options.fromTimeZone) : clock);
    return instant === null ? none : { ms: instant + zoneOffsetMinutes(options.toTimeZone, instant) * 60000, hasTime: true };
  }
  if (options.fromTimeZone && clock !== null) return { ms: zonedToUtc(clock, options.fromTimeZone), hasTime: true };
  void offset;
  return { ms: clock ?? utc, hasTime };
}

/** The text a parsed date is written as: yyyy-mm-dd, or with the time when it has one. */
export function writeDate(p: DateParse): string | null {
  return p.ms === null ? null : formatClock(p.ms, p.hasTime);
}
