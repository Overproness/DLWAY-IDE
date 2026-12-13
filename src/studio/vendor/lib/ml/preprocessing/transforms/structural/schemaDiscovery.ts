import type { Transform, DataFrame, TransformResult, ColumnType } from "../../types";
import { inferColumnType } from "../../../../database/rows";
import { registerTransform } from "../../registry";

import { castType, type ColumnCastSpec } from "./castType";
import { momentOf } from "../datetime/moment";

interface Params { overrideTypes?: Record<string, ColumnType>; }
interface State {
  /** The type each column has after the step: what was discovered (or given), or the type the column already had when its values could not be turned into the discovered one without changing what they say. */
  discoveredSchema: Record<string, ColumnType>;
  /** The columns that were left as they were for that reason. */
  kept?: string[];
}

/** The types the step makes values of (as Data type casting does, which the SQL fold writes). A date is made too, by `readAsDates` below. */
const CONVERTED: ReadonlySet<ColumnType> = new Set<ColumnType>(["float64", "int64", "boolean", "string"]);

/** The types a person can give a column, which the settings offer. A type that is not one of them is not given: there is nothing to say about a column with nothing in it, so the step never calls a column `unknown` (the data engine has no such type: it holds a column of nothing as the type it was made with). */
const OFFERED: ReadonlySet<ColumnType> = new Set<ColumnType>(["string", "int64", "float64", "boolean", "datetime"]);

/**
 * A column called a date holds dates (D-66): an empty cell (an empty or blank text too) stays empty, a cell that is a moment (`momentOf`: milliseconds from the engine, or the text of a date a step wrote, in
 * the years 1 to 9999) stays as it is, and a cell that is not (a word, a number written as text, 30 February) is empty, as a value that fails any other cast is, and counted. How many is the second answer.
 */
function readAsDates(values: readonly unknown[]): { values: unknown[]; failed: number } {
  let failed = 0;
  const read = values.map((v) => {
    const moment = momentOf(v);
    if (moment === null) return null;
    if (moment === undefined) {
      failed += 1;
      return null;
    }
    return v;
  });
  return { values: read, failed };
}

/** A number written the plain way: no sign but a minus, no leading zero, no exponent, no thousands separator, no spaces. Turning such a text into a number says the same thing (3.50 is 3.5). */
const PLAIN_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const empty = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/**
 * Whether a column's values can be the discovered type without changing what any of them says: a number as a number, a text that is a plain number as that number, a truth value as one. A text
 * with a leading zero (a code: 007, a postcode), an exponent, a thousands separator or a currency sign is not (it is read as a number by `inferColumnType`, but a number would not be what it says),
 * and neither are true/false (which the inference calls numbers because Number(true) is 1). Such a column is left as it is, and the note says so.
 */
function unchangedByConversion(values: readonly unknown[], to: ColumnType): boolean {
  const filled = values.filter((v) => !empty(v));
  if (to === "float64") return filled.every((v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && PLAIN_NUMBER.test(v)));
  if (to === "boolean") return filled.every((v) => typeof v === "boolean");
  return false;
}

const schemaDiscovery: Transform<Params, State> = {
  id: "schema-discovery",
  name: "Automated Schema Discovery",
  category: "structural",
  priority: 8,
  description: "Auto-infer column types from data values and give each column that type: numbers written as text become numbers (a code like 007 stays text).",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      overrideTypes: {
        type: "columnPairs",
        label: "Type of each column",
        description: "Columns the type is not to be guessed for: pick the column and the type it should have.",
        options: [
          { value: "string", label: "Text" },
          { value: "int64", label: "Whole number" },
          { value: "float64", label: "Decimal number" },
          { value: "boolean", label: "True / False" },
          { value: "datetime", label: "Date and time" },
        ],
        default: {},
      },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const discoveredSchema: Record<string, ColumnType> = {};
    const kept: string[] = [];
    for (const col of df.columns) {
      // a type the person gave is theirs: the values are cast to it, and a value that cannot be is empty (and counted in the note)
      const given = params.overrideTypes?.[col.name];
      if (typeof given === "string" && OFFERED.has(given)) {
        discoveredSchema[col.name] = given;
        continue;
      }
      // a column the engine says holds dates is one: its cells are counts of milliseconds, which the inference alone would call decimal numbers
      const found = col.type === "datetime" ? col.type : (inferColumnType(col.values) as ColumnType);
      // a column with nothing in it has nothing to discover: it keeps the type it has
      if (found === col.type || found === "unknown") discoveredSchema[col.name] = col.type;
      else if (found === "datetime" ? col.values.every((v) => momentOf(v) !== undefined) : !CONVERTED.has(found) || unchangedByConversion(col.values, found)) discoveredSchema[col.name] = found;
      else {
        // the values would not say the same as the type found, or a browser reads them as dates and the date steps do not (a word with a number in it, 30 February)
        discoveredSchema[col.name] = col.type;
        kept.push(col.name);
      }
    }
    return { discoveredSchema, ...(kept.length > 0 ? { kept } : {}) };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    // The columns whose type changes: a whole number, decimal, truth value or text is cast as the Data type casting step casts it (a value that does not fit is empty); a date is read as dates (see
    // `readAsDates`); any other type (a state a past version learned) is only the label on the column.
    const casts: Record<string, ColumnCastSpec> = {};
    const dated = new Set<string>();
    const labels = new Map<string, ColumnType>();
    for (const col of df.columns) {
      const target = state.discoveredSchema[col.name];
      if (target === undefined || target === col.type) continue;
      if (CONVERTED.has(target)) casts[col.name] = { targetType: target as ColumnCastSpec["targetType"], onFailure: "null" };
      else if (target === "datetime") dated.add(col.name);
      else labels.set(col.name, target);
    }
    let cast: TransformResult = { df, diagnostics: [] };
    if (Object.keys(casts).length > 0) cast = castType.transform(df, { columns: casts }, castType.fit(df, { columns: casts }));
    const notes: string[] = [];
    const columns = cast.df.columns.map((col) => {
      if (dated.has(col.name)) {
        const { values, failed } = readAsDates(col.values);
        if (failed > 0) notes.push(`"${col.name}": ${failed} values failed cast to datetime (→ null)`);
        return { ...col, type: "datetime" as ColumnType, values: values as typeof col.values };
      }
      return labels.has(col.name) ? { ...col, type: labels.get(col.name)! } : col;
    });
    const changes = Object.keys(casts).length + dated.size + labels.size;
    const kept = (state.kept ?? []).filter((name) => df.columns.some((c) => c.name === name));
    return {
      df: { ...cast.df, columns },
      diagnostics: [
        `Updated types for ${changes} column${changes !== 1 ? "s" : ""}`,
        ...cast.diagnostics,
        ...notes,
        ...(kept.length > 0 ? [`Left as they were, because turning their values into the type found would change what they say: ${kept.join(", ")}`] : []),
      ],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return Object.entries(state.discoveredSchema).map(([k, v]) => `${k}:${v}`).join(", ");
  },
};

registerTransform(schemaDiscovery);
export { schemaDiscovery };
