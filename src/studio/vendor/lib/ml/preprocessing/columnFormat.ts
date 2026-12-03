import type { CellValue } from "./types";
import { parseBooleanLike } from "./booleanWords";
import { formatWithPattern } from "./customFormat";

// PowerBI/Excel-style column formatting: a display transform layered on top of the underlying
// value, NOT a value mutation. This matters because "Currency"/"Percentage" in PowerBI are
// presentational — the underlying number is unchanged and still usable by downstream
// aggregations/scaling. The spec is kept next to the data (DataFrame.metadata.columnFormats while a
// recipe runs, DatasetVersion.columnFormats once it is saved) — see transforms/structural/formatColumn.ts,
// which writes the spec without touching `values`.

export type ColumnFormatKind = "number" | "currency" | "percentage" | "scientific" | "date" | "time" | "datetime" | "boolean" | "text" | "binary" | "datetimezone";

/** How a percentage column holds its values: 0.42 for 42% ("fraction"), 42 for 42% ("percent"), or "auto" to decide from the data. */
export type PercentageStored = "auto" | "fraction" | "percent";

export interface ColumnFormatSpec {
  kind: ColumnFormatKind;
  currencySymbol?: string;
  /** Where the symbol goes: "before" ($1,234) or "after" (1,234 $). */
  currencyPosition?: "before" | "after";
  decimalPlaces?: number;
  thousandsSeparator?: boolean;
  /** How a negative number reads: -1,234 or (1,234). */
  negativeStyle?: "minus" | "parentheses";
  /** If true, a value like 42 is displayed as "42%"; if false (default), 0.42 is displayed as "42%". Use resolveFormatSpec to decide it from the data. */
  percentageAlreadyScaled?: boolean;
  /** What the person chose. "auto" is decided from the data by resolveFormatSpec, which sets percentageAlreadyScaled. */
  percentageStored?: PercentageStored;
  /** Shows a big number in thousands, millions or billions: 1,250,000 as "1.3M". "auto" picks by size. */
  units?: "none" | "auto" | "K" | "M" | "B";
  /** Text placed before and after the number, such as "~" or " months". */
  prefix?: string;
  suffix?: string;
  /** "auto" writes numbers (the thousands and decimal separators) and a "locale" date the way the viewer's own browser does, so two people see the same value in their own convention; a language tag such as "de-DE" fixes it. */
  locale?: string;
  /** A number format written the spreadsheet way: sections for positive, negative, zero and text, with colours and conditions — #,##0.00;[Red]-#,##0.00;"–", [>=1000]0.0,"K";0. It overrides the kind. */
  pattern?: string;
  dateFormat?: string;
  timeFormat?: string;
  /** What true and false read as, in that order: ["Yes", "No"]. */
  booleanLabels?: [string, string];
  /** What the cell shows besides its text: a link (the value is a web address), a picture (the value is the address of an image) or a check box (the value is true or false). */
  display?: "link" | "image" | "checkbox";
  /** A link: the words shown for it instead of the address ("Open"). */
  linkLabel?: string;
  /** A picture: the height it is drawn at, in pixels (24 when not set). */
  imageHeight?: number;
}

export type CellDisplay =
  | { kind: "text"; text: string }
  | { kind: "link"; href: string; text: string }
  | { kind: "image"; src: string; alt: string }
  | { kind: "checkbox"; checked: boolean; text: string };

/** The addresses a link may go to: web pages, mail and phone. Anything else (javascript:, data:, a file) is shown as the text it is. */
const SAFE_LINK = /^(https?:\/\/|mailto:|tel:)/i;
/** The addresses a picture may be loaded from: a web address, or an image written into the cell itself. */
const SAFE_IMAGE = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp|svg\+xml|bmp);)/i;

/** What a cell shows, given the format of its column: a link, a picture, a check box, or its text (also when the value does not fit what the column is set to show). */
export function cellDisplay(value: CellValue, spec: ColumnFormatSpec | undefined): CellDisplay {
  const text = value === null || value === undefined ? "" : spec ? formatCellValue(value, spec) : String(value);
  if (!spec?.display || value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return { kind: "text", text };
  const raw = String(value).trim();
  if (spec.display === "link") return SAFE_LINK.test(raw) ? { kind: "link", href: raw, text: spec.linkLabel?.trim() || raw } : { kind: "text", text };
  if (spec.display === "image") return SAFE_IMAGE.test(raw) ? { kind: "image", src: raw, alt: raw.startsWith("data:") ? "image" : (raw.split(/[?#]/)[0].split("/").pop() || "image") } : { kind: "text", text };
  const checked = parseBooleanLike(value);
  return checked === null ? { kind: "text", text } : { kind: "checkbox", checked, text: spec.booleanLabels ? spec.booleanLabels[checked ? 0 : 1] : checked ? "true" : "false" };
}

/** "locale" is the viewer's own short date. */
export const DATE_FORMAT_OPTIONS = ["MM/DD/YYYY", "DD/MM/YYYY", "YYYY-MM-DD", "MMM D, YYYY", "D MMM YYYY", "MMMM D, YYYY", "locale"];
export const TIME_FORMAT_OPTIONS = ["HH:mm", "HH:mm:ss", "hh:mm A", "hh:mm:ss A"];

export const CURRENCY_SYMBOLS: { symbol: string; label: string }[] = [
  { symbol: "$", label: "US dollar" },
  { symbol: "€", label: "Euro" },
  { symbol: "£", label: "British pound" },
  { symbol: "¥", label: "Japanese yen / Chinese yuan" },
  { symbol: "₹", label: "Indian rupee" },
  { symbol: "₨", label: "Pakistani rupee" },
  { symbol: "د.إ", label: "UAE dirham" },
  { symbol: "﷼", label: "Saudi riyal" },
  { symbol: "₩", label: "South Korean won" },
  { symbol: "₺", label: "Turkish lira" },
  { symbol: "R$", label: "Brazilian real" },
  { symbol: "CHF", label: "Swiss franc" },
  { symbol: "C$", label: "Canadian dollar" },
  { symbol: "A$", label: "Australian dollar" },
  { symbol: "₦", label: "Nigerian naira" },
  { symbol: "₱", label: "Philippine peso" },
  { symbol: "₫", label: "Vietnamese dong" },
  { symbol: "฿", label: "Thai baht" },
  { symbol: "zł", label: "Polish zloty" },
  { symbol: "kr", label: "Krone / krona" },
  { symbol: "R", label: "South African rand" },
];

function pad(n: number, width = 2): string {
  return String(Math.trunc(n)).padStart(width, "0");
}

function withThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The digits of |n| to `decimals` places, with thousands separators if asked. neg is false for a value that rounds to zero ("-0.00" is never shown). */
function digitsOf(n: number, decimals: number, thousands: boolean, locale?: string): { neg: boolean; text: string } {
  const fixed = Math.abs(n).toFixed(decimals);
  const [intPart, decPart] = fixed.split(".");
  let text = (thousands ? withThousands(intPart) : intPart) + (decPart ? `.${decPart}` : "");
  if (locale) {
    try {
      text = new Intl.NumberFormat(locale === "auto" ? undefined : locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: thousands }).format(Math.abs(n));
    } catch {
      // an unknown language tag keeps the plain form
    }
  }
  return { neg: n < 0 && /[1-9]/.test(fixed), text };
}

function scaleByUnits(n: number, units: ColumnFormatSpec["units"]): { value: number; suffix: string } {
  const pick = units === "auto" ? (Math.abs(n) >= 1e9 ? "B" : Math.abs(n) >= 1e6 ? "M" : Math.abs(n) >= 1e3 ? "K" : "none") : (units ?? "none");
  switch (pick) {
    case "K":
      return { value: n / 1e3, suffix: "K" };
    case "M":
      return { value: n / 1e6, suffix: "M" };
    case "B":
      return { value: n / 1e9, suffix: "B" };
    default:
      return { value: n, suffix: "" };
  }
}

function signed(neg: boolean, body: string, style: ColumnFormatSpec["negativeStyle"]): string {
  if (!neg) return body;
  return style === "parentheses" ? `(${body})` : `-${body}`;
}

export { parseBooleanLike };

/** A date-only string ("2024-01-05") is a calendar day, not a moment: reading it as midnight UTC and printing in local
 *  time shows the day before for anyone west of Greenwich. So it is built from its parts, in local time. */
function parseDateLike(value: unknown): Date | null {
  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const d = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// One pass over the pattern: replacing token after token let a replacement be replaced again ("Dec" contains a "D").
function formatTime(d: Date, timeFormat: string): string {
  const h24 = d.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const tokens: Record<string, string> = { HH: pad(h24), hh: pad(h12), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()), A: h24 < 12 ? "AM" : "PM" };
  return timeFormat.replace(/HH|hh|mm|ss|A/g, (t) => tokens[t]);
}

function formatDate(d: Date, dateFormat: string, locale?: string): string {
  // "locale" is how the viewer's own browser writes a date
  if (dateFormat === "locale") {
    try {
      return d.toLocaleDateString(locale && locale !== "auto" ? locale : undefined);
    } catch {
      return d.toLocaleDateString();
    }
  }
  const tokens: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    YY: pad(d.getFullYear() % 100),
    MMMM: MONTHS[d.getMonth()],
    MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: pad(d.getMonth() + 1),
    M: String(d.getMonth() + 1),
    DD: pad(d.getDate()),
    D: String(d.getDate()),
    dddd: DAYS[d.getDay()],
    ddd: DAYS[d.getDay()].slice(0, 3),
  };
  return dateFormat.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd/g, (t) => tokens[t]);
}

/** Decides what a spec leaves open from the column's own values. Today that is a percentage's "stored as 0.42 or as 42":
 *  values that all lie between -1 and 1 are fractions, anything bigger means the column already holds percentages. */
export function resolveFormatSpec(spec: ColumnFormatSpec, values: readonly unknown[]): ColumnFormatSpec {
  if (spec.kind !== "percentage") return spec;
  const stored = spec.percentageStored;
  if (stored === "fraction") return { ...spec, percentageAlreadyScaled: false };
  if (stored === "percent") return { ...spec, percentageAlreadyScaled: true };
  if (stored !== "auto") return spec; // an older spec: percentageAlreadyScaled already says it
  let largest = 0;
  for (const v of values) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") continue;
    const n = Number(v);
    if (Number.isFinite(n) && Math.abs(n) > largest) largest = Math.abs(n);
  }
  return { ...spec, percentageAlreadyScaled: largest > 1 };
}

/** Renders a raw cell value per its column's format spec. Never mutates the value — purely a
 *  display transform, called from the grids. Falls back to String(value) for
 *  anything that doesn't parse (e.g. a non-numeric string formatted as currency). */
/** A value written with the format, and the colour the format gives it ([Red] in a custom pattern); the colour is only there when the pattern names one. */
export function formatCellStyled(value: CellValue, spec: ColumnFormatSpec): { text: string; color?: string } {
  if (spec.pattern && value != null && !(typeof value === "string" && value.trim() === "") && typeof value !== "boolean") return formatWithPattern(value as number | string, spec.pattern);
  return { text: formatCellValue(value, spec) };
}

export function formatCellValue(value: CellValue, spec: ColumnFormatSpec): string {
  // An empty cell stays empty: Number("") is 0, which would show a blank as "0" in a number, currency or percentage column.
  if (value == null || (typeof value === "string" && value.trim() === "")) return "";
  // A custom pattern, written the spreadsheet way (sections, [Red], [>1000]), overrides the kind.
  if (spec.pattern && typeof value !== "boolean") return formatWithPattern(value as number | string, spec.pattern).text;
  const affix = (body: string) => `${spec.prefix ?? ""}${body}${spec.suffix ?? ""}`;
  switch (spec.kind) {
    case "currency": {
      const n = Number(value);
      if (typeof value === "boolean" || Number.isNaN(n)) return String(value);
      const { value: scaled, suffix } = scaleByUnits(n, spec.units);
      const { neg, text } = digitsOf(scaled, spec.decimalPlaces ?? 2, spec.thousandsSeparator !== false, spec.locale);
      const symbol = spec.currencySymbol ?? "$";
      const body = spec.currencyPosition === "after" ? `${text}${suffix} ${symbol}` : `${symbol}${text}${suffix}`;
      return signed(neg, affix(body), spec.negativeStyle);
    }
    case "percentage": {
      const n = Number(value);
      if (typeof value === "boolean" || Number.isNaN(n)) return String(value);
      // An "auto" spec that was never resolved against the data (resolveFormatSpec) reads as a fraction, the way it always did.
      const stored = spec.percentageStored === "percent" || (spec.percentageStored !== "fraction" && !!spec.percentageAlreadyScaled);
      const pct = stored ? n : n * 100;
      const { neg, text } = digitsOf(pct, spec.decimalPlaces ?? 1, spec.thousandsSeparator !== false, spec.locale);
      return signed(neg, affix(`${text}%`), spec.negativeStyle);
    }
    case "number": {
      const n = Number(value);
      if (typeof value === "boolean" || Number.isNaN(n)) return String(value);
      const { value: scaled, suffix } = scaleByUnits(n, spec.units);
      const { neg, text } = digitsOf(scaled, spec.decimalPlaces ?? 0, spec.thousandsSeparator !== false, spec.locale);
      return signed(neg, affix(`${text}${suffix}`), spec.negativeStyle);
    }
    case "scientific": {
      const n = Number(value);
      if (typeof value === "boolean" || Number.isNaN(n)) return String(value);
      const [mantissa, exponent] = n.toExponential(spec.decimalPlaces ?? 2).split("e");
      const sign = exponent.startsWith("-") ? "-" : "+";
      return affix(`${mantissa}E${sign}${exponent.replace(/^[+-]/, "").padStart(2, "0")}`);
    }
    case "boolean": {
      const b = parseBooleanLike(value);
      if (b === null) return String(value);
      const [yes, no] = spec.booleanLabels ?? ["Yes", "No"];
      return b ? yes : no;
    }
    case "date": {
      const d = parseDateLike(value);
      return d ? formatDate(d, spec.dateFormat ?? "MM/DD/YYYY", spec.locale) : String(value);
    }
    case "datetime": {
      const d = parseDateLike(value);
      return d ? `${formatDate(d, spec.dateFormat ?? "MM/DD/YYYY", spec.locale)} ${formatTime(d, spec.timeFormat ?? "HH:mm")}` : String(value);
    }
    case "time": {
      const d = parseDateLike(value);
      return d ? formatTime(d, spec.timeFormat ?? "HH:mm") : String(value);
    }
    case "binary": {
      // bytes held as hex text: shown as 0x…, long ones cut with their length
      const hex = String(value);
      return hex.length > 32 ? `0x${hex.slice(0, 32)}… (${Math.floor(hex.length / 2)} bytes)` : `0x${hex}`;
    }
    case "datetimezone":
      // the offset it was given stays visible: 2024-03-05 14:30:00 +02:00
      return String(value).replace("T", " ").replace(/([+-]\d{2}:\d{2})$/, " $1");
    case "text":
    default:
      return String(value);
  }
}
