import type { Transform, DataFrame, TransformResult, ColumnType, CellValue } from "../../types";
import { registerTransform } from "../../registry";
import { parseBooleanLike } from "../../booleanWords";
import { castSpecsOf } from "../../castSpecs";
import { castRulesOf, columnsOfRule } from "../../castRules";
import { parseNumber } from "../../parseValues";
import type { ColumnFormatSpec } from "../../columnFormat";
import { toBinaryHex, toDateTimeZone } from "../../binaryAndZone";

/** The types a column can be changed to. The last five are written the way people write them: a date without a time, a time of day, a length of time, an amount of money, a share. */
export type CastTargetType = "float64" | "int64" | "string" | "boolean" | "datetime" | "date" | "time" | "duration" | "currency" | "percentage" | "binary" | "datetimezone";

/** A date without its time: the day at midnight, which is how a date column holds a day. null when the text is not a date. */
export function toDateOnly(v: unknown): string | null {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

/** The time of day as HH:MM:SS, from a clock time (3:45 PM, 15:30) or from a date and time. null when it is neither. */
export function toTimeOfDay(v: unknown): string | null {
  const text = String(v).trim();
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(text);
  if (clock) {
    let hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    const seconds = Number(clock[3] ?? 0);
    const meridiem = clock[4]?.toLowerCase();
    if (meridiem === "pm" && hours < 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
    if (hours > 23 || minutes > 59 || seconds > 59) return null;
    return [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
  }
  if (!/\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2}[/.]\d{2,4}/.test(text)) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(11, 19);
}

/** A length of time in seconds: "1d 02:03:04", "02:30" (hours and minutes), "1.5h", "90 min", "2h 30m", ISO "PT1H30M", or a plain number of seconds. null when it is none of these. */
export function toDurationSeconds(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const text = String(v).trim();
  if (text === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(text);
  if (iso && text.length > 1) return Number(iso[1] ?? 0) * 86400 + Number(iso[2] ?? 0) * 3600 + Number(iso[3] ?? 0) * 60 + Number(iso[4] ?? 0);
  const clock = /^(?:(\d+)\s*d(?:ays?)?\s*)?(\d+):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/i.exec(text);
  if (clock) return Number(clock[1] ?? 0) * 86400 + Number(clock[2]) * 3600 + Number(clock[3]) * 60 + Number(clock[4] ?? 0);
  const units = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)];
  if (units.length > 0 && units.map((m) => m[0]).join("").replace(/\s+/g, "") === text.replace(/[\s,]+/g, "").replace(/and/gi, "")) {
    return units.reduce((sum, m) => {
      const unit = m[2].toLowerCase();
      const factor = unit.startsWith("d") ? 86400 : unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : 1;
      return sum + Number(m[1]) * factor;
    }, 0);
  }
  return null;
}

/** The symbol in front of (or after) an amount of money, if it has one: the format the column is then shown in. */
export function currencySymbolOf(values: readonly unknown[]): string | null {
  for (const v of values) {
    const m = typeof v === "string" ? /[$€£¥₹]/.exec(v) : null;
    if (m) return m[0];
  }
  return null;
}
export type CastOnFailure = "null" | "error" | "keep_original";

export interface ColumnCastSpec {
  targetType: CastTargetType;
  /** null: failed values become null (default, previous behavior). error: the whole cast run
   *  is flagged via assertionPassed=false and diagnostics, values still null out (there's no
   *  row-level abort concept in this engine — "error" surfaces the problem instead of silently
   *  proceeding, matching PLAN 3.6's per-column on_failure options). keep_original: failed
   *  values keep their pre-cast value instead of being nulled. */
  onFailure: CastOnFailure;
}

interface Params {
  columns: Record<string, ColumnCastSpec>;
  /** Changes made by a rule: every column whose name matches a pattern, or that is of a kind. A column named in `columns` is changed as that says. */
  rules?: unknown;
}
interface State {
  columns: Params["columns"];
  rules?: unknown;
}

/** The column type each target is held in. */
export const COLUMN_TYPE_OF_TARGET: Record<CastTargetType, ColumnType> = { float64: "float64", int64: "int64", string: "string", boolean: "boolean", datetime: "datetime", date: "datetime", time: "string", duration: "float64", currency: "float64", percentage: "float64", binary: "string", datetimezone: "string" };

const castType: Transform<Params, State> = {
  id: "cast-type",
  name: "Data Type Casting",
  category: "structural",
  priority: 10,
  description: "Cast columns to specified data types, with a per-column on-failure behavior.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      // Edited through the Data type form (components/studio/PrepFlowPanel/canvas/nodeForms/TypeCastNodeForm.tsx) — a table of every
      // column with its new type and what to do with a value that doesn't fit. That doesn't map onto any generic field type.
      columns: {
        type: "string",
        label: "Columns to change",
        description: "Which columns change type, and what to do with a value that can't be converted.",
        default: {},
      },
      rules: {
        type: "string",
        label: "Rules",
        description: "Change every column whose name matches a pattern, or that is of a kind, to a type. A column named in the list above is changed as that says.",
        default: [],
      },
    },
    required: ["columns"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { columns: castSpecsOf(params.columns), ...(castRulesOf(params.rules).length ? { rules: castRulesOf(params.rules) } : {}) };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    let assertionPassed = true;
    let currentDf = df;
    const specs = castSpecsOf(state.columns);
    // The rules add the columns they pick that are not named in the list.
    for (const rule of castRulesOf(state.rules)) {
      for (const name of columnsOfRule(df, rule)) if (!(name in specs)) specs[name] = { targetType: rule.targetType, onFailure: rule.onFailure ?? "null" };
    }
    const formats: Record<string, ColumnFormatSpec> = {};
    if (Object.keys(specs).length === 0) return { df, diagnostics: ["No column chosen, nothing to change"], assertionPassed };
    for (const [colName, spec] of Object.entries(specs)) {
      const colIdx = currentDf.columns.findIndex(c => c.name === colName);
      if (colIdx < 0) { diagnostics.push(`Column "${colName}" not found`); continue; }
      const col = currentDf.columns[colIdx];
      const targetType = spec.targetType;
      let failCount = 0;
      const newValues = col.values.map(v => {
        if (v == null) return null;
        try {
          if (targetType === "float64" || targetType === "int64") {
            // Strip thousands separators ("1,234" -> "1234") before parsing — Number() doesn't
            // do this itself and would otherwise fail every comma-grouped numeric string.
            const cleaned = typeof v === "string" ? v.trim().replace(/,/g, "") : v;
            // An empty (or spaces-only) text cell is a missing value, not the number 0 that Number("") would make of it. The SQL twin
            // gives NULL here too.
            if (cleaned === "") return null;
            const n = Number(cleaned);
            if (Number.isNaN(n)) { failCount++; return spec.onFailure === "keep_original" ? v : null; }
            return targetType === "int64" ? Math.trunc(n) : n;
          }
          if (targetType === "boolean") {
            // Yes/No, Y/N, T/F, 1/0 and on/off as well as true/false: only a value that is none of those can't be converted. The
            // SQL twin (lib/dataHub/transform/castSql.ts) reads exactly the same words.
            const b = parseBooleanLike(v);
            if (b === null) { failCount++; return spec.onFailure === "keep_original" ? v : null; }
            return b;
          }
          if (targetType === "datetime") {
            const d = new Date(String(v));
            if (Number.isNaN(d.getTime())) { failCount++; return spec.onFailure === "keep_original" ? v : null; }
            return d.toISOString();
          }
          if (targetType === "binary" || targetType === "datetimezone") {
            if (typeof v === "string" && v.trim() === "") return null;
            const converted = targetType === "binary" ? toBinaryHex(v) : toDateTimeZone(v);
            if (converted === null) { failCount++; return spec.onFailure === "keep_original" ? v : null; }
            return converted;
          }
          if (targetType === "date" || targetType === "time" || targetType === "duration" || targetType === "currency" || targetType === "percentage") {
            if (typeof v === "string" && v.trim() === "") return null;
            const converted: CellValue | null =
              targetType === "date" ? toDateOnly(v)
              : targetType === "time" ? toTimeOfDay(v)
              : targetType === "duration" ? toDurationSeconds(v)
              : targetType === "currency" ? parseNumber(v, { decimal: "auto", currency: true, percentAs: "number" }).value
              : parseNumber(v, { decimal: "auto", currency: true, percentAs: "fraction" }).value;
            if (converted === null) { failCount++; return spec.onFailure === "keep_original" ? v : null; }
            return converted;
          }
          return String(v);
        } catch {
          failCount++;
          return spec.onFailure === "keep_original" ? v : null;
        }
      });
      if (failCount > 0) {
        const outcome = spec.onFailure === "keep_original" ? "kept original value" : "→ null";
        diagnostics.push(`"${colName}": ${failCount} values failed cast to ${targetType} (${outcome})`);
        if (spec.onFailure === "error") assertionPassed = false;
      }
      const newColumns = [...currentDf.columns];
      // Values may be a mix of the target type and pass-through originals (keep_original), so
      // the column's declared type only updates to targetType when nothing was kept as-is.
      const columnType: ColumnType = failCount > 0 && spec.onFailure === "keep_original" ? col.type : COLUMN_TYPE_OF_TARGET[targetType];
      newColumns[colIdx] = { name: colName, type: columnType, values: newValues };
      // What the column is shown as: a date as a date, an amount with its symbol, a share as a percentage.
      if (columnType === COLUMN_TYPE_OF_TARGET[targetType]) {
        if (targetType === "date") formats[colName] = { kind: "date" };
        else if (targetType === "currency") formats[colName] = { kind: "currency", currencySymbol: currencySymbolOf(col.values) ?? "$", decimalPlaces: 2, thousandsSeparator: true };
        else if (targetType === "percentage") formats[colName] = { kind: "percentage", percentageStored: "fraction", decimalPlaces: 1 };
        else if (targetType === "binary") formats[colName] = { kind: "binary" };
        else if (targetType === "datetimezone") formats[colName] = { kind: "datetimezone" };
      }
      currentDf = { ...currentDf, columns: newColumns };
    }
    if (Object.keys(formats).length > 0) currentDf = { ...currentDf, metadata: { ...currentDf.metadata, columnFormats: { ...formats, ...(currentDf.metadata?.columnFormats as Record<string, ColumnFormatSpec> | undefined) } } };
    return { df: currentDf, diagnostics, assertionPassed };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const n = Object.keys(castSpecsOf(state.columns)).length;
    return `Casts ${n} column${n !== 1 ? "s" : ""}`;
  },
};

registerTransform(castType);
export { castType };
