// Parse Values: text read as numbers or dates in the convention it was written in. "1.234,56" with a comma for a decimal mark, "(1,234.50)" for a loss, "€ 12", "12%", "05.01.2024" day first, "5 janvier 2024" in French,
// "20240105", an Excel serial such as 45296, a Unix time, a clock reading in New York put into UTC. Power Query's "Using Locale", KNIME's String to Number / String to Date&Time, Tableau's data type menu.

import type { CellValue, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { parseDate, parseNumber, writeDate, type DateLocale, type DateParseOptions } from "../../parseValues";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));

const SLASHED = /^\s*(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})(?!\d)/;

/** What a column of 05/01/2024-style dates says about the order: values that only read one way settle it, and values that read both ways are counted. */
function dayOrderOf(values: CellValue[]): { dayEvidence: boolean; monthEvidence: boolean; ambiguous: number } {
  let dayEvidence = false;
  let monthEvidence = false;
  let ambiguous = 0;
  for (const v of values) {
    if (typeof v !== "string") continue;
    const m = SLASHED.exec(v);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[3]);
    if (a > 12 && b <= 12) dayEvidence = true;
    else if (b > 12 && a <= 12) monthEvidence = true;
    else if (a <= 12 && b <= 12 && a !== b) ambiguous++;
  }
  return { dayEvidence, monthEvidence, ambiguous };
}

const parseValues: Transform<Params, State> = {
  id: "parse-values",
  name: "Parse Values",
  category: "structural",
  priority: 9,
  description: "Read text as numbers or dates in the way it was written: a comma for the decimal mark, currency signs, brackets for a loss, a percent sign, day-first or month-first dates, month names in another language, an Excel serial, a Unix time, a time zone.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "columns", label: "Columns", columnRole: "input", minColumns: 1 },
      kind: { type: "select", label: "Read as", enum: ["number", "date"], default: "number", options: [{ value: "number", label: "Number" }, { value: "date", label: "Date or date-time" }] },
      decimal: { type: "select", label: "Decimal mark", enum: ["auto", ".", ","], default: "auto", options: [{ value: "auto", label: "Work it out", hint: "The last of . and , when both are there" }, { value: ".", label: "Point (1,234.56)" }, { value: ",", label: "Comma (1.234,56)" }], visibleWhen: { field: "kind", in: ["number"] } },
      thousands: { type: "string", label: "Digit groups are marked with (any of; empty = whatever is not the decimal mark)", default: "", visibleWhen: { field: "kind", in: ["number"] } },
      currency: { type: "boolean", label: "Ignore currency signs and codes", default: true, visibleWhen: { field: "kind", in: ["number"] } },
      percentAs: { type: "select", label: "12% is", enum: ["fraction", "number"], default: "fraction", options: [{ value: "fraction", label: "0.12" }, { value: "number", label: "12" }], visibleWhen: { field: "kind", in: ["number"] } },
      formats: { type: "string", label: "Date formats, in order (yyyy MM dd HH mm ss MMM MMMM; separate with ;). Empty: the common ones", default: "", visibleWhen: { field: "kind", in: ["date"] } },
      locale: { type: "select", label: "Month names in", enum: ["en", "de", "fr", "es", "it", "pt", "nl"], default: "en", options: [{ value: "en", label: "English" }, { value: "de", label: "Deutsch" }, { value: "fr", label: "Français" }, { value: "es", label: "Español" }, { value: "it", label: "Italiano" }, { value: "pt", label: "Português" }, { value: "nl", label: "Nederlands" }], visibleWhen: { field: "kind", in: ["date"] } },
      dayFirst: { type: "boolean", label: "05/01/2024 is 5 January (day first)", default: false, visibleWhen: { field: "kind", in: ["date"] } },
      inferDayOrder: { type: "boolean", label: "Work the order out from the column (a 25/01/2024 settles it for every 05/01/2024)", default: true, visibleWhen: { field: "kind", in: ["date"] } },
      numberAs: { type: "select", label: "A number in the column is", enum: ["none", "excel-1900", "excel-1904", "unix-s", "unix-ms", "unix-us", "unix-ns"], default: "none", options: [{ value: "none", label: "Not a date" }, { value: "excel-1900", label: "An Excel serial (1900 system)" }, { value: "excel-1904", label: "An Excel serial (1904 system)" }, { value: "unix-s", label: "Unix seconds" }, { value: "unix-ms", label: "Unix milliseconds" }, { value: "unix-us", label: "Unix microseconds" }, { value: "unix-ns", label: "Unix nanoseconds" }], visibleWhen: { field: "kind", in: ["date"] } },
      fromTimeZone: { type: "string", label: "The clock is in this time zone (e.g. America/New_York; empty = as written)", default: "", visibleWhen: { field: "kind", in: ["date"] } },
      toTimeZone: { type: "string", label: "Show it in this time zone (e.g. UTC, Europe/Paris; empty = UTC when a source zone is given)", default: "", visibleWhen: { field: "kind", in: ["date"] } },
      onFailure: { type: "select", label: "A value that cannot be read", enum: ["null", "keep", "error"], default: "null", options: [{ value: "null", label: "Becomes empty" }, { value: "keep", label: "Stays as it was" }, { value: "error", label: "Stops the run" }] },
      suffix: { type: "string", label: "Write to new columns with this ending (empty = replace the column)", default: "", allowNewColumn: true },
    },
    required: ["columns"],
  },
  validateParams: (p) => (names(p.columns).length ? null : "Pick the columns to read."),
  fit: () => ({}) as State,
  transform(df: DataFrame, p: Params): TransformResult {
    const kind = text(p.kind, "number");
    const columns = names(p.columns);
    const suffix = text(p.suffix);
    const onFailure = text(p.onFailure, "null");
    const diagnostics: string[] = [];
    let assertionPassed = true;
    const dateOptions: DateParseOptions = {
      formats: text(p.formats).split(/[;\n]+/).map((f) => f.trim()).filter(Boolean),
      locale: text(p.locale, "en") as DateLocale,
      dayFirst: p.dayFirst === true,
      numberAs: text(p.numberAs, "none") as DateParseOptions["numberAs"],
      fromTimeZone: text(p.fromTimeZone).trim() || undefined,
      toTimeZone: text(p.toTimeZone).trim() || undefined,
    };
    const out = [...df.columns];
    for (const name of columns) {
      const at = out.findIndex((c) => c.name === name);
      if (at < 0) {
        diagnostics.push(`There is no column "${name}"`);
        continue;
      }
      const col = out[at];
      let dayFirst = dateOptions.dayFirst;
      if (kind === "date" && dateOptions.formats?.length === 0) {
        const order = dayOrderOf(col.values);
        if (p.inferDayOrder !== false && order.dayEvidence !== order.monthEvidence) dayFirst = order.dayEvidence;
        if (order.dayEvidence && order.monthEvidence) diagnostics.push(`"${name}": some dates only read day first and others only month first; ${order.ambiguous} like 01/05/2024 are read ${dateOptions.dayFirst ? "day" : "month"} first. Give the date formats to settle it.`);
        else if (order.ambiguous > 0) {
          const settled = p.inferDayOrder !== false && (order.dayEvidence || order.monthEvidence);
          diagnostics.push(settled
            ? `"${name}": ${order.ambiguous} date${order.ambiguous === 1 ? "" : "s"} like 01/05/2024 could be either order; read ${dayFirst ? "day" : "month"} first because the other dates in the column are`
            : `"${name}": ${order.ambiguous} date${order.ambiguous === 1 ? "" : "s"} like 01/05/2024 could be day first or month first; read ${dayFirst ? "day" : "month"} first. Set "day first" to settle it.`);
        }
      }
      const readOptions: DateParseOptions = { ...dateOptions, dayFirst };
      let failures = 0;
      let ambiguous = 0;
      let allInteger = true;
      const values: CellValue[] = col.values.map((v) => {
        if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
        if (kind === "number") {
          const r = parseNumber(v, { decimal: text(p.decimal, "auto") as "." | "," | "auto", thousands: text(p.thousands), currency: p.currency !== false, percentAs: text(p.percentAs, "fraction") as "fraction" | "number" });
          if (r.value === null) {
            failures++;
            return onFailure === "keep" ? v : null;
          }
          if (r.ambiguous) ambiguous++;
          if (!Number.isInteger(r.value)) allInteger = false;
          return r.value;
        }
        const d = writeDate(parseDate(v, readOptions));
        if (d === null) {
          failures++;
          return onFailure === "keep" ? v : null;
        }
        return d;
      });
      // Left as they were, the values that could not be read make the column text, so the ones that could are written as text too.
      if (failures > 0 && onFailure === "keep") for (let i = 0; i < values.length; i++) if (typeof values[i] === "number") values[i] = String(values[i]);
      if (failures > 0) {
        diagnostics.push(`"${name}": ${failures} value${failures === 1 ? "" : "s"} could not be read as ${kind === "number" ? "a number" : "a date"}${onFailure === "keep" ? " (kept as they were)" : onFailure === "error" ? "" : " (left empty)"}`);
        if (onFailure === "error") assertionPassed = false;
      }
      if (ambiguous > 0) diagnostics.push(`"${name}": ${ambiguous} value${ambiguous === 1 ? "" : "s"} like 1,234 could be a thousand or a decimal; read as digit groups. Set the decimal mark to settle it.`);
      const type: ColumnType = kind === "number" ? (allInteger ? "int64" : "float64") : "datetime";
      const target = suffix ? { name: `${name}${suffix}`, type: failures > 0 && onFailure === "keep" ? ("string" as ColumnType) : type, values } : { name, type: failures > 0 && onFailure === "keep" ? ("string" as ColumnType) : type, values };
      if (suffix) out.splice(at + 1, 0, target);
      else out[at] = target;
    }
    return { df: { ...df, columns: out }, diagnostics, assertionPassed };
  },
  fitTransform(df, params) {
    return { result: this.transform(df, params, {} as State), state: {} as State };
  },
  describeFit: () => "Reads numbers and dates in the convention they were written in",
};

registerTransform(parseValues);
export { parseValues };
