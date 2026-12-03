import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { DAYS, MONTHS, isoWeek, toMs } from "../../../../formula/textDate";

type DateComponent = "year" | "month" | "day" | "hour" | "minute" | "second" | "weekday" | "quarter" | "unix_ms" | "is_weekend" | "month_name" | "week" | "weekday_name";

/** The parts that come out as words rather than numbers. */
const NAME_PARTS: ReadonlySet<DateComponent> = new Set(["month_name", "weekday_name"]);

interface Params {
  columns?: string[];
  components: DateComponent[];
  removeOriginal: boolean;
}
interface State { columns: string[]; components: DateComponent[]; removeOriginal: boolean; }

/** The date a cell holds, as the calendar clock reads it (no time zone): "2021-03-05 10:11:12" is 10 o'clock wherever the viewer is. The usual written forms are
 *  read by the formula language's own reader; other text a browser can read ("March 5, 2021", an RFC date) is read as it, with its own zone when it names one. */
const MONTH_WORD = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

export function readDate(value: unknown, numbersAreMs: boolean): number | null {
  // A date or timestamp read from the data engine is a count of milliseconds since 1970 (UTC); a number in any other column is just a number.
  if (typeof value === "number") return numbersAreMs && Number.isFinite(value) ? value : null;
  const calendar = toMs(value);
  if (calendar !== null) return calendar;
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();
  // Written like a date the calendar reader knows but not a real one (30 February): empty, not the next month as a browser would read it, which also depends on the time zone.
  if (/^\d{4}-\d{1,2}-\d{1,2}(?:[T\s]|$)/.test(text) || /^\d{1,2}\/\d{1,2}\/\d{4}(?:\s|$)/.test(text)) return null;
  // A browser reads almost any text with a number in it as a date ("12" is 1 December 2001, "Room 5" is 1 May 2001), so only text that names a month (with a day or a year) or
  // is written year/month/day goes to it.
  if (!(MONTH_WORD.test(text) && /\d/.test(text)) && !/^\d{4}\/\d{1,2}\/\d{1,2}(?:\s|$)/.test(text)) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  const named = /(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})$/i.test(text);
  return named
    ? Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate(), parsed.getUTCHours(), parsed.getUTCMinutes(), parsed.getUTCSeconds())
    : Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), parsed.getHours(), parsed.getMinutes(), parsed.getSeconds());
}

function extractComponent(ms: number, comp: DateComponent): number | string {
  const date = new Date(ms);
  switch (comp) {
    case "year": return date.getUTCFullYear();
    case "month": return date.getUTCMonth() + 1;
    case "day": return date.getUTCDate();
    case "hour": return date.getUTCHours();
    case "minute": return date.getUTCMinutes();
    case "second": return date.getUTCSeconds();
    case "weekday": return date.getUTCDay();
    case "quarter": return Math.ceil((date.getUTCMonth() + 1) / 3);
    case "unix_ms": return ms;
    case "is_weekend": return date.getUTCDay() === 0 || date.getUTCDay() === 6 ? 1 : 0;
    case "month_name": return MONTHS[date.getUTCMonth()];
    case "week": return isoWeek(ms);
    case "weekday_name": return DAYS[date.getUTCDay()];
  }
}

const extractDateParts: Transform<Params, State> = {
  id: "extract-date-parts",
  name: "Date/Time Component Extraction",
  category: "datetime",
  priority: 10,
  description: "Extract year, month, day, hour, weekday (0 = Sunday), quarter, etc. from date columns, read as written (no time zone shift).",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all datetime)", default: [], columnRole: "input", acceptedColumnTypes: ["datetime", "string"] },
      components: {
        type: "multiselect",
        label: "Components to extract",
        enum: ["year", "month", "day", "hour", "minute", "second", "weekday", "quarter", "unix_ms", "is_weekend", "month_name", "week", "weekday_name"],
        options: [
          { value: "year", label: "Year" },
          { value: "month", label: "Month" },
          { value: "day", label: "Day" },
          { value: "hour", label: "Hour" },
          { value: "minute", label: "Minute" },
          { value: "second", label: "Second" },
          { value: "weekday", label: "Weekday number", hint: "0 is Sunday" },
          { value: "quarter", label: "Quarter" },
          { value: "unix_ms", label: "Milliseconds since 1970" },
          { value: "is_weekend", label: "Weekend (1 or 0)" },
          { value: "month_name", label: "Month name" },
          { value: "week", label: "Week of the year" },
          { value: "weekday_name", label: "Weekday name" },
        ],
        default: ["year", "month", "day"],
      },
      removeOriginal: { type: "boolean", label: "Remove source columns", default: false },
    },
    required: ["components"],
  },

  validateParams(params: Params): string | null {
    if (!params.components || params.components.length === 0) return "Pick at least one part of the date to extract.";
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "datetime").map(c => c.name);
    return { columns: targets, components: params.components ?? ["year", "month", "day"], removeOriginal: params.removeOriginal ?? false };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    if (state.columns.length === 0) {
      return { df, diagnostics: ["No date columns to read: none of the columns has the date type. Pick the columns that hold dates, or set their type to Date first."] };
    }
    let columns = [...df.columns];
    const dropSet = new Set(state.removeOriginal ? state.columns : []);
    const unreadable: string[] = [];

    for (const colName of state.columns) {
      const col = df.columns.find(c => c.name === colName);
      if (!col) { diagnostics.push(`Column "${colName}" not found`); continue; }
      // Each cell is read once, however many parts are taken from it.
      const read = col.values.map((v) => readDate(v, col.type === "datetime"));
      const bad = col.values.filter((v, i) => read[i] === null && v !== null && v !== undefined && v !== "").length;
      if (bad > 0) unreadable.push(`${bad} in "${colName}"`);
      for (const comp of state.components) {
        const name = `${colName}_${comp}`;
        const values = read.map((ms) => (ms === null ? null : extractComponent(ms, comp)));
        const made = { name, type: (NAME_PARTS.has(comp) ? "string" : "int64") as "string" | "int64", values };
        // A column of that name already there (from an earlier run of this step) is replaced, not doubled.
        columns = columns.some((c) => c.name === name) ? columns.map((c) => (c.name === name ? made : c)) : [...columns, made];
      }
    }

    columns = columns.filter(c => !dropSet.has(c.name));
    if (unreadable.length > 0) diagnostics.push(`Could not read ${unreadable.join(", ")} as dates: left empty.`);
    diagnostics.push(`Extracted ${state.components.join(", ")} from ${state.columns.length} column(s)`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(extractDateParts);
export { extractDateParts };
