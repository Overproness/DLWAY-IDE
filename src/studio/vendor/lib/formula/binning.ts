// Grouping numbers into bins, the way Power BI's "New group → Bin" does: by size (0–5, 6–11, 12–17 for a size of 6), with labels a person can
// read and that sort in the right order. One definition, used by the BIN() formula function (dashboards and Custom column) and by the Bin tool in
// Transform, so a bin means the same thing everywhere. Dependency-free.

/** How a bin is named: "0–5" (whole numbers), "0 to <6" (any numbers), or just where it starts ("0"). */
export type BinLabelStyle = "auto" | "range" | "to" | "start";

/** Writes a number without floating point noise: 0.1 + 0.2 is 0.3, not 0.30000000000000004. */
export function cleanNumber(n: number): string {
  return String(Number(n.toFixed(10)));
}

const isWhole = (n: number): boolean => Number.isInteger(Number(n.toFixed(10)));

/** Where the bins begin when nobody said: 0 for a column with no negative values, otherwise the multiple of the size just below the smallest
 *  value, so every value falls inside a bin. */
export function defaultBinStart(min: number, size: number): number {
  if (!(size > 0)) return 0;
  return min >= 0 ? 0 : Math.floor(min / size) * size;
}

/** The first number of the bin a value falls in: bins are [start, start + size), [start + size, start + 2 size), and so on. */
export function binLowerBound(value: number, size: number, start = 0): number {
  const index = Math.floor(Number((value - start).toFixed(10)) / size);
  return Number((start + index * size).toFixed(10));
}

/** The label of the bin starting at `lower`. "auto" writes 0–5 when the size and start are whole numbers (the bin holds the whole numbers
 *  0 to 5), and 0 to <6 otherwise. A bin is never labelled with a value it could not hold. */
export function binLabel(lower: number, size: number, style: BinLabelStyle = "auto", start = 0): string {
  const upper = lower + size;
  const whole = isWhole(size) && isWhole(start) && isWhole(lower);
  const chosen = style === "auto" ? (whole ? "range" : "to") : style;
  if (chosen === "start") return cleanNumber(lower);
  if (chosen === "range" && whole) return `${cleanNumber(lower)}–${cleanNumber(upper - 1)}`;
  return `${cleanNumber(lower)} to <${cleanNumber(upper)}`;
}

/** The label of the bin a value falls in, or null when there is no value or no valid size. */
export function binLabelFor(value: number, size: number, start = 0, style: BinLabelStyle = "auto"): string | null {
  if (!Number.isFinite(value) || !(size > 0) || !Number.isFinite(start)) return null;
  return binLabel(binLowerBound(value, size, start), size, style, start);
}

// ---- reading the order back out of a label -----------------------------------------------------------------------------------------------

const RANGE_LABEL = /^\s*([-+]?\d+(?:\.\d+)?)\s*(?:[–—-]\s*[-+]?\d+(?:\.\d+)?|to\s*<?\s*[-+]?\d+(?:\.\d+)?)?\s*$/;
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const EXTRA_ABBREVIATIONS: Record<string, [string, number]> = { sept: ["month", 8], tues: ["weekday", 1], weds: ["weekday", 2], thur: ["weekday", 3], thurs: ["weekday", 3] };

/** The month or weekday a word names, in full or as the usual three-letter short form ("Mar", "Sept.", "Tues"), and nothing that merely starts with
 *  those letters: "Mayor" is not May and "Marketing" is not March. */
function calendarWord(text: string): { family: "month" | "weekday"; key: number } | null {
  const word = text.toLowerCase().replace(/\.$/, "");
  const extra = EXTRA_ABBREVIATIONS[word];
  if (extra) return { family: extra[0] as "month" | "weekday", key: extra[1] };
  const month = MONTH_NAMES.findIndex((name) => name === word || name.slice(0, 3) === word);
  if (month !== -1) return { family: "month", key: month };
  const weekday = WEEKDAY_NAMES.findIndex((name) => name === word || name.slice(0, 3) === word);
  return weekday === -1 ? null : { family: "weekday", key: weekday };
}

/** A position for a label that stands for a place in a sequence: a bin ("6–11", "0 to <6", "6") by where it starts, a month or a weekday name by
 *  the calendar (weekdays Monday first). Null for a label with no such place. The empty and "(Blank)" labels come last. */
export function categoryOrderKey(label: string): { family: "number" | "month" | "weekday" | "blank"; key: number } | null {
  const text = String(label).trim();
  if (text === "" || /^\(?(blank|missing|null|empty)\)?$/i.test(text)) return { family: "blank", key: Number.POSITIVE_INFINITY };
  const range = RANGE_LABEL.exec(text);
  if (range) return { family: "number", key: Number(range[1]) };
  return calendarWord(text);
}

/** The order keys of some labels when ALL of them stand for places in one sequence (all bins, all months, all weekdays), so they can be put in
 *  that order; null when any label does not, in which case the order is left to the caller. Blank labels are allowed and go last. */
export function sequenceKeys(labels: readonly string[]): number[] | null {
  const keys = labels.map(categoryOrderKey);
  let family: string | null = null;
  for (const key of keys) {
    if (!key) return null;
    if (key.family === "blank") continue;
    if (family && family !== key.family) return null;
    family = key.family;
  }
  return family ? keys.map((key) => key!.key) : null;
}

/** The label of a bin whose edges are not a neat multiple of one size (equal-count bins): 12–17 when the edges are whole numbers, 0.5 to <1.25
 *  otherwise. The last bin includes its upper edge, so it reads "to 72" rather than "to <72". */
export function edgeLabel(lower: number, upper: number, style: BinLabelStyle, last: boolean): string {
  if (style === "start") return cleanNumber(lower);
  const whole = isWhole(lower) && isWhole(upper);
  if ((style === "range" || style === "auto") && whole) return `${cleanNumber(lower)}–${cleanNumber(last ? upper : upper - 1)}`;
  return `${cleanNumber(lower)} to ${last ? "" : "<"}${cleanNumber(upper)}`;
}
