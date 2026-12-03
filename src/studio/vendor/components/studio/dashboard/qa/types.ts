// dashboard/qa/types.ts
// Asking in words. A question is read by rules (no language model: the same question always gives the same query) against a schema of the fields of one dataset or semantic model, and becomes a
// query — measures, what to group them by, filters, a Top N — that can be shown as SQL or DAX, run on the rows, or turned into a visual of the dashboard.
import type { AggFn, FilterCondition } from "../types";

export type QaFieldKind = "dimension" | "measure" | "date";

/** The grain of a field that holds time as text or numbers of its own: a month ("2024-03"), a year, a quarter. */
export type QaGrain = "year" | "quarter" | "month" | "week" | "day";

export interface QaField {
  id: string;
  name: string;
  kind: QaFieldKind;
  /** Other names a question can use for it ("revenue" for Sales). */
  synonyms: string[];
  /** The values of a dimension (what a question can name: "East", "Office Supplies"). */
  values?: string[];
  /** How a measure adds up by default. */
  agg?: AggFn;
  grain?: QaGrain;
  /** A date field: held as milliseconds since 1970 or as text. */
  dateAs?: "ms" | "text";
  /** The table of a semantic model the field is in. */
  table?: string;
}

/** A word taught to the question box: "big orders" means qty over 20. */
export interface QaTerm {
  phrase: string;
  conditions: { field: string; op: FilterCondition["op"]; numValue?: number; numValue2?: number; values?: (string | number)[] }[];
}

export interface QaSchema {
  datasetId: string | null;
  /** What the rows are called in SQL. */
  tableName: string;
  fields: QaField[];
  terms: QaTerm[];
}

export interface QaMeasure {
  /** The field it adds up; "*" counts rows. */
  field: string;
  agg: AggFn;
  label: string;
}

export interface QaTopN {
  n: number;
  direction: "top" | "bottom";
  /** The dimension ranked. */
  field: string;
  /** The measure it is ranked by. */
  measure: string;
}

/** How a word of the question was understood. */
export interface QaUnderstood {
  phrase: string;
  meaning: string;
}

export interface QaQuery {
  question: string;
  measures: QaMeasure[];
  groupBy: string[];
  /** Conditions, with ids made from the question; scope is "visual" and set again when a visual is made. */
  filters: FilterCondition[];
  topN?: QaTopN;
  /** A comparison of values of one dimension ("Express vs Standard"). */
  compare?: { field: string; values: string[] };
  understood: QaUnderstood[];
  /** The words that were not understood. */
  unresolved: string[];
  /** Fields (or words) the words that were not understood are close to. */
  didYouMean: string[];
}

export type QaParse = { ok: true; query: QaQuery } | { ok: false; reason: string; understood: QaUnderstood[]; unresolved: string[]; didYouMean: string[] };

export interface QaRow {
  /** The group labels, in the order of QaQuery.groupBy. */
  keys: string[];
  /** The measures, in the order of QaQuery.measures. */
  values: number[];
}

export interface QaResult {
  columns: string[];
  rows: QaRow[];
  /** How many rows of the data passed the conditions (0 means nothing matched). */
  matched?: number;
}
