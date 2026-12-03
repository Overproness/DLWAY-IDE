// The prep program: what turns the values a visitor types (the columns of the raw table, as the person had them) into the numbers a model reads. DLWAY's preprocessing has
// seventy transforms; a deployed page cannot carry them. What it carries is this: about a dozen primitive steps, each a plain statement of what one fitted step does to one
// row, written out with the numbers it learned (a mean, a vocabulary, the categories of a column). The Studio writes it from a fitted pipeline (lib/deploy/prep/lower.ts) and
// names any step it cannot express, and two short interpreters run it: this one, in the runtime every page carries, and one in dlway_runtime.py.
//
// It is held to the real transforms by tests that fit each one, run it on rows, and run the program on the same rows (__tests__/deploy/prep.test.ts). Part of the runtime that
// ships in a bundle, so it imports nothing.

/** What a cell of a row holds. `null` is a missing value, which some steps fill and some pass on. */
export type Cell = number | string | boolean | null;
export type Row = Record<string, Cell>;

export type DatePart = "year" | "month" | "day" | "hour" | "minute" | "second" | "weekday" | "quarter" | "unix_ms" | "is_weekend" | "month_name" | "week" | "weekday_name";

export type PrepStep =
  /** A missing value becomes `value`. */
  | { op: "fill"; column: string; value: number | string | boolean }
  /** A number becomes ((x - sub) / div) * mul + add, or just `add` when `div` is 0 (a column that was the same everywhere). Standardising and min-max scaling are this. */
  | { op: "affine"; column: string; sub: number; div: number; mul: number; add: number }
  /** A number below `lower` becomes `lower`, one above `upper` becomes `upper`. */
  | { op: "clip"; column: string; lower: number; upper: number }
  /** A new true/false column, `out`, saying whether the number lies outside [lower, upper]. */
  | { op: "flag"; column: string; out: string; lower: number; upper: number }
  /** A column of categories becomes one 0/1 column for each (from `skip`) of `categories`, named `names`; the column itself goes. */
  | { op: "onehot"; column: string; categories: string[]; skip: number; unknown: "zeros" | "error"; names: string[] }
  /** A column of categories becomes the whole number each is given in `mapping`, or `unknown`. */
  | { op: "ordinal"; column: string; mapping: Record<string, number>; unknown: number }
  /** A category is replaced by what `table` says. A category the table lacks becomes `fallback`, or stays as it was when `fallback` is "keep". Frequency encoding and grouping rare categories are this. */
  | { op: "lookup"; column: string; table: Record<string, number | string>; fallback: number | string | "keep" }
  | { op: "case"; column: string; to: "lowercase" | "uppercase" | "titlecase" }
  | { op: "trim"; column: string; mode: "both" | "left" | "right" }
  /** A date written 2021-03-05, or 2021-03-05 10:11:12, becomes its parts, named `names`; the column stays when `keep` is true. */
  | { op: "dateParts"; column: string; parts: DatePart[]; names: string[]; keep: boolean }
  /** A text becomes its TF-IDF weights over a fitted vocabulary, named `names`; the column goes. */
  | { op: "tfidf"; column: string; vocab: Record<string, number>; idf: number[]; sublinear: boolean; sublinearForm?: "log1p" | "sklearn"; l2: boolean; names: string[] }
  | { op: "rename"; from: string; to: string };

export interface PrepProgram {
  version: 1;
  steps: PrepStep[];
  /** The columns the model reads, in the order it reads them. */
  output: string[];
}

/** What JavaScript's String() makes of a cell: 5 for 5, "true" for true. Categories are matched by it. */
export const text = (value: Exclude<Cell, null>): string => String(value);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const YEAR_FIRST = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/;
const MONTH_FIRST = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** A calendar date that really exists (no 31 February), as milliseconds since 1970 read as if the clock were UTC, or null. */
function build(y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  return check.getUTCMonth() === mo - 1 && check.getUTCDate() === d ? ms : null;
}

/**
 * A date as the calendar clock reads it: "2021-03-05", "2021-03-05 10:11:12" or "2021-03-05T10:11:12Z" (the zone, if written, is not applied) and "3/5/2021" (month first).
 * It is lib/formula/textDate.ts's reader, so a date means the same here as in the Studio. Anything else is null.
 */
export function readDate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (s === "") return null;
  let m = YEAR_FIRST.exec(s);
  if (m) return build(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  m = MONTH_FIRST.exec(s);
  if (m) return build(+m[3], +m[1], +m[2], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return null;
}

function isoWeek(ms: number): number {
  const date = new Date(ms);
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((date.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

function datePart(ms: number, part: DatePart): number | string {
  const date = new Date(ms);
  switch (part) {
    case "year":
      return date.getUTCFullYear();
    case "month":
      return date.getUTCMonth() + 1;
    case "day":
      return date.getUTCDate();
    case "hour":
      return date.getUTCHours();
    case "minute":
      return date.getUTCMinutes();
    case "second":
      return date.getUTCSeconds();
    case "weekday":
      return date.getUTCDay();
    case "quarter":
      return Math.ceil((date.getUTCMonth() + 1) / 3);
    case "unix_ms":
      return ms;
    case "is_weekend":
      return date.getUTCDay() === 0 || date.getUTCDay() === 6 ? 1 : 0;
    case "month_name":
      return MONTHS[date.getUTCMonth()];
    case "week":
      return isoWeek(ms);
    case "weekday_name":
      return DAYS[date.getUTCDay()];
  }
}

/** The words of a text, as the TF-IDF step reads them: lower case, split at anything that is not a letter, digit or underscore. */
export const words = (value: string): string[] => value.toLowerCase().split(/\W+/).filter(Boolean);

const TRIM_LEFT = /^[\s ]+/;
const TRIM_RIGHT = /[\s ]+$/;

/** Runs one step on a row, in place. */
function runStep(row: Row, step: PrepStep): void {
  switch (step.op) {
    case "fill":
      if (row[step.column] === null || row[step.column] === undefined) row[step.column] = step.value;
      return;
    case "affine": {
      const v = row[step.column];
      if (typeof v === "number") row[step.column] = step.div === 0 ? step.add : ((v - step.sub) / step.div) * step.mul + step.add;
      return;
    }
    case "clip": {
      const v = row[step.column];
      if (typeof v === "number") row[step.column] = v < step.lower ? step.lower : v > step.upper ? step.upper : v;
      return;
    }
    case "flag": {
      const v = row[step.column];
      row[step.out] = typeof v === "number" && (v < step.lower || v > step.upper);
      return;
    }
    case "onehot": {
      const v = row[step.column];
      delete row[step.column];
      if (v === null || v === undefined) {
        for (let i = step.skip; i < step.categories.length; i++) row[step.names[i - step.skip]] = null;
        return;
      }
      const s = text(v);
      const known = step.categories.includes(s);
      if (!known && step.unknown === "error") throw new Error(`Unknown category "${s}" in column "${step.column}"`);
      for (let i = step.skip; i < step.categories.length; i++) row[step.names[i - step.skip]] = known && s === step.categories[i] ? 1 : 0;
      return;
    }
    case "ordinal": {
      const v = row[step.column];
      if (v === null || v === undefined) {
        row[step.column] = null;
        return;
      }
      const s = text(v);
      row[step.column] = Object.prototype.hasOwnProperty.call(step.mapping, s) ? step.mapping[s] : step.unknown;
      return;
    }
    case "lookup": {
      const v = row[step.column];
      if (v === null || v === undefined) return;
      const s = text(v);
      if (Object.prototype.hasOwnProperty.call(step.table, s)) row[step.column] = step.table[s];
      else if (step.fallback !== "keep") row[step.column] = step.fallback;
      return;
    }
    case "case": {
      const v = row[step.column];
      if (typeof v !== "string") return;
      row[step.column] = step.to === "lowercase" ? v.toLowerCase() : step.to === "uppercase" ? v.toUpperCase() : v.toLowerCase().replace(/(?:^|\s|-)\S/g, (c) => c.toUpperCase());
      return;
    }
    case "trim": {
      const v = row[step.column];
      if (typeof v !== "string") return;
      let out = v.replace(/ /g, " ");
      if (step.mode === "both") out = out.trim();
      else if (step.mode === "left") out = out.replace(TRIM_LEFT, "");
      else out = out.replace(TRIM_RIGHT, "");
      row[step.column] = out;
      return;
    }
    case "dateParts": {
      const ms = readDate(row[step.column]);
      if (!step.keep) delete row[step.column];
      step.parts.forEach((part, i) => {
        row[step.names[i]] = ms === null ? null : datePart(ms, part);
      });
      return;
    }
    case "tfidf": {
      const v = row[step.column];
      delete row[step.column];
      const weights = new Array<number>(step.idf.length).fill(0);
      if (typeof v === "string") {
        const counts = new Map<number, number>();
        for (const word of words(v)) {
          if (!Object.prototype.hasOwnProperty.call(step.vocab, word)) continue;
          const at = step.vocab[word];
          counts.set(at, (counts.get(at) ?? 0) + 1);
        }
        for (const [at, raw] of counts) weights[at] = (step.sublinear ? (step.sublinearForm === "sklearn" ? 1 + Math.log(raw) : Math.log(1 + raw)) : raw) * step.idf[at];
        if (step.l2) {
          let sum = 0;
          for (const w of weights) sum += w ** 2;
          const length = Math.sqrt(sum);
          if (length > 0) for (let i = 0; i < weights.length; i++) weights[i] = weights[i] / length;
        }
      }
      weights.forEach((w, i) => {
        row[step.names[i]] = w;
      });
      return;
    }
    case "rename": {
      if (step.from in row) {
        row[step.to] = row[step.from];
        delete row[step.from];
      }
      return;
    }
  }
}

/** Runs the program's steps on a row of raw values and returns the numbers the model reads, in its order. A column the model needs that the steps did not leave a number in is an error that names it. */
export function runProgram(program: PrepProgram, raw: Row): number[] {
  const row: Row = { ...raw };
  for (const step of program.steps) runStep(row, step);
  return program.output.map((name) => {
    const v = row[name];
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "number" && Number.isFinite(v)) return v;
    throw new Error(`"${name}" is missing or is not a number after preparing the values, and the model needs a number for it.`);
  });
}
