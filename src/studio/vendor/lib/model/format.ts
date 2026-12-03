// Format strings, the DAX FORMAT() and a measure's own format: `"$#,0.00"`, `"0.0%"`, `"#,0,K"` (a comma after the digits divides by a thousand), `"yyyy-MM-dd"`, `"MMM yyyy"`, sections for
// positive, negative and zero (`"0;(0);-"`), and the named formats ("Currency", "Percent", "Short Date", …). Dates come in as the model's date numbers.

import { DAY_NAMES, MONTH_NAMES, isoWeekOf, serialFromYmd, weekdayOf, ymdOf } from "./dax/dates";
import { roundDigits } from "../formula/rounding";

const pad = (n: number, w = 2): string => String(Math.trunc(Math.abs(n))).padStart(w, "0");

const NAMED: Record<string, string> = {
  "general number": "General",
  currency: "$#,0.00;($#,0.00)",
  fixed: "0.00",
  standard: "#,0.00",
  percent: "0.00%",
  scientific: "0.00E+00",
  "short date": "M/d/yyyy",
  "medium date": "dd-MMM-yy",
  "long date": "dddd, MMMM d, yyyy",
  "short time": "HH:mm",
  "medium time": "hh:mm tt",
  "long time": "HH:mm:ss",
  "general date": "M/d/yyyy HH:mm:ss",
};

/** Splits a format on the `;` that are not inside quotes or escaped. */
function sections(format: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = false;
  for (let i = 0; i < format.length; i++) {
    const ch = format[i];
    if (ch === '"') quote = !quote;
    if (ch === "\\" && !quote) {
      cur += ch + (format[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === ";" && !quote) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

interface NumberPattern {
  prefix: string;
  suffix: string;
  intDigits: string;
  fracDigits: string;
  grouping: boolean;
  scale: number;
  percent: number;
  exponent: { sign: boolean; digits: number } | null;
}

function parseNumberPattern(section: string): NumberPattern {
  const p: NumberPattern = { prefix: "", suffix: "", intDigits: "", fracDigits: "", grouping: false, scale: 0, percent: 0, exponent: null };
  let i = 0;
  let seenDigit = false;
  let afterPoint = false;
  const emit = (text: string): void => {
    if (!seenDigit) p.prefix += text;
    else p.suffix += text;
  };
  while (i < section.length) {
    const ch = section[i];
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      const text = section.slice(i + 1, end < 0 ? section.length : end);
      emit(text);
      i = end < 0 ? section.length : end + 1;
      continue;
    }
    if (ch === "\\") {
      emit(section[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === "0" || ch === "#") {
      if (seenDigit && p.suffix) {
        // A digit after a literal: treat the literal as part of the suffix (not supported inside a number).
      }
      seenDigit = true;
      if (afterPoint) p.fracDigits += ch;
      else {
        p.intDigits += ch;
      }
      i++;
      continue;
    }
    if (ch === ".") {
      if (seenDigit || /[0#]/.test(section.slice(i + 1))) {
        afterPoint = true;
        seenDigit = true;
      } else emit(ch);
      i++;
      continue;
    }
    if (ch === ",") {
      if (!seenDigit) {
        i++;
        continue;
      }
      // A comma between digit placeholders groups thousands; one after the last of them divides by a thousand (Excel and Power BI both read "#,0.0,K" as thousands).
      const next = section.slice(i + 1).replace(/^,+/, "")[0];
      if (next === "0" || next === "#") p.grouping = true;
      else p.scale++;
      i++;
      continue;
    }
    if (ch === "%") {
      p.percent++;
      emit("%");
      i++;
      continue;
    }
    if ((ch === "E" || ch === "e") && (section[i + 1] === "+" || section[i + 1] === "-") && /^[0#]/.test(section.slice(i + 2))) {
      const digits = /^[0#]+/.exec(section.slice(i + 2)) as RegExpExecArray;
      p.exponent = { sign: section[i + 1] === "+", digits: digits[0].length };
      i += 2 + digits[0].length;
      continue;
    }
    if (ch === "_" || ch === "*") {
      i += 2;
      continue;
    }
    emit(ch);
    i++;
  }
  return p;
}

function renderNumber(value: number, p: NumberPattern): string {
  const v = (Math.abs(value) * Math.pow(100, p.percent)) / Math.pow(1000, p.scale);
  const decimals = p.fracDigits.length;
  if (p.exponent) {
    const mantissaDigits = Math.max(1, p.intDigits.length);
    const exp = v === 0 ? 0 : Math.floor(Math.log10(v)) - (mantissaDigits - 1);
    const mantissa = v / Math.pow(10, exp);
    const body = rounded(mantissa, decimals, p);
    const sign = exp < 0 ? "-" : p.exponent.sign ? "+" : "";
    return `${p.prefix}${body}E${sign}${pad(exp, p.exponent.digits)}${p.suffix}`;
  }
  return `${p.prefix}${rounded(v, decimals, p)}${p.suffix}`;
}

function rounded(v: number, decimals: number, p: NumberPattern): string {
  const r = roundDigits(v, decimals);
  const fixed = r.toFixed(decimals);
  let [integer, fraction = ""] = fixed.split(".");
  // # at the end of the fraction leaves trailing zeros out.
  const optional = (p.fracDigits.match(/#+$/) ?? [""])[0].length;
  for (let i = 0; i < optional && fraction.endsWith("0"); i++) fraction = fraction.slice(0, -1);
  const minInt = (p.intDigits.match(/0/g) ?? []).length;
  if (integer === "0" && minInt === 0) integer = "";
  integer = integer.padStart(minInt, "0");
  if (p.grouping) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${integer}${fraction ? `.${fraction}` : ""}`;
}

/** A number written with a format string. */
export function formatNumber(value: number, format: string): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
  const named = NAMED[format.trim().toLowerCase()];
  if (named === "General") return String(Math.round(value * 1e12) / 1e12);
  const spec = named ?? format;
  if (/^(yes\/no|true\/false|on\/off)$/i.test(spec)) {
    const [yes, no] = spec.toLowerCase() === "yes/no" ? ["Yes", "No"] : spec.toLowerCase() === "on/off" ? ["On", "Off"] : ["True", "False"];
    return value !== 0 ? yes : no;
  }
  const parts = sections(spec);
  const section = value > 0 || (value === 0 && parts.length < 3) ? parts[0] : value < 0 ? (parts[1] ?? parts[0]) : (parts[2] ?? parts[0]);
  const pattern = parseNumberPattern(section);
  const text = renderNumber(value, pattern);
  // A negative number in a one-section format gets a minus; with its own section the section says how it looks. Nothing shows a minus for a zero.
  const negativeSection = value < 0 && parts.length > 1;
  const isZeroResult = /^[^1-9]*$/.test(text.replace(/[^0-9]/g, "") || "0");
  return value < 0 && !negativeSection && !isZeroResult ? `-${text}` : text;
}

const DATE_TOKENS = /yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|tt|t|ww|w|q|"[^"]*"|\\.|[^yMdHhmstwq"\\]+/g;

/** A date number written with a date format. */
export function formatDate(serial: number, format: string): string {
  const spec = NAMED[format.trim().toLowerCase()] ?? format;
  const { y, m, d } = ymdOf(serial);
  const frac = serial - Math.floor(serial);
  const secs = Math.round(frac * 86400);
  const hh = Math.floor(secs / 3600) % 24;
  const mi = Math.floor((secs % 3600) / 60);
  const ss = secs % 60;
  const wd = weekdayOf(serial);
  const tokens = spec.match(DATE_TOKENS) ?? [];
  const twelve = tokens.some((t) => t === "tt" || t === "t");
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  return tokens
    .map((tok, i) => {
      switch (tok) {
        case "yyyy":
          return pad(y, 4);
        case "yy":
          return pad(y % 100);
        case "MMMM":
          return MONTH_NAMES[m - 1];
        case "MMM":
          return MONTH_NAMES[m - 1].slice(0, 3);
        case "MM":
          return pad(m);
        case "M":
          return String(m);
        case "dddd":
          return DAY_NAMES[wd];
        case "ddd":
          return DAY_NAMES[wd].slice(0, 3);
        case "dd":
          return pad(d);
        case "d":
          return String(d);
        case "HH":
          return pad(hh);
        case "H":
          return String(hh);
        case "hh":
          return pad(twelve ? hour12 : hh);
        case "h":
          return String(twelve ? hour12 : hh);
        case "mm":
        case "m": {
          // After an hour or before a second it is a minute, otherwise a month.
          const prev = (tokens[i - 2] ?? "").toLowerCase();
          const next = (tokens[i + 2] ?? "").toLowerCase();
          const minute = ((prev === "h" || prev === "hh") && tokens[i - 1] === ":") || ((next === "s" || next === "ss") && tokens[i + 1] === ":");
          if (minute) return tok === "mm" ? pad(mi) : String(mi);
          return tok === "mm" ? pad(m) : String(m);
        }
        case "ss":
          return pad(ss);
        case "s":
          return String(ss);
        case "tt":
          return hh < 12 ? "AM" : "PM";
        case "t":
          return hh < 12 ? "A" : "P";
        case "ww":
          return pad(isoWeekOf(serial).week);
        case "w":
          return String(wd + 1);
        case "q":
          return String(Math.floor((m - 1) / 3) + 1);
        default:
          if (tok.startsWith('"')) return tok.slice(1, -1);
          if (tok.startsWith("\\")) return tok.slice(1);
          return tok;
      }
    })
    .join("");
}

const looksLikeDateFormat = (format: string): boolean => {
  const named = NAMED[format.trim().toLowerCase()];
  if (named && /[yMd]/.test(named) && !/[0#]/.test(named)) return true;
  const stripped = format.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  return /[yMdHhsm]/.test(stripped) && !/[0#]/.test(stripped);
};

/** FORMAT(value, format): the text a value is written as. `isDate` says a number is a date number. */
export function formatValue(value: number | string | boolean | null, format: string, isDate = false): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return value;
  if (format === "") return String(Math.round(value * 1e12) / 1e12);
  if (isDate || looksLikeDateFormat(format)) return formatDate(value, format);
  return formatNumber(value, format);
}

/** A date number from year, month, day (re-exported so format callers need one import). */
export const dateNumber = serialFromYmd;
