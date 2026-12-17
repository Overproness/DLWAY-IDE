// The input columns of the rows an analysis kept, in the analysis's own order, typed as numbers or categories. Rows are found again from their key
// (their position in the dataset the evaluation read, or the value of its id column), so nothing about the rows is copied into the analysis itself.

import type { FeatureColumn } from "./types";

type Row = Record<string, unknown>;

const IDENTIFIER_NAME = /(^|[_\s-])(id|uuid|guid|index|key)$/i;

const isMissing = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export interface FeatureColumnOptions {
  /** Columns that are not inputs: the target, the "split" column, ids, a media reference. */
  exclude?: readonly string[];
  /** A text column with more distinct values than this share of its rows is an identifier or free text, not a category. Default 0.5. */
  maxDistinctShare?: number;
}

/** The records of the rows named by `keys`: by position in `records`, or by the value of `idColumn` (rows with no match are null). */
export function rowsForKeys(records: readonly Row[], keys: readonly (number | string)[], keyKind: "position" | "id", idColumn?: string): (Row | null)[] {
  if (keyKind === "position") return keys.map((key) => records[Number(key)] ?? null);
  if (!idColumn) return keys.map(() => null);
  const byId = new Map<string, Row>();
  for (const row of records) byId.set(String(row[idColumn]), row);
  return keys.map((key) => byId.get(String(key)) ?? null);
}

/** Typed columns for slicing. A column is numeric when nearly all its values are numbers; a text column that is nearly all distinct values (an id, a
 *  name, free text) is left out, since no slice of it could be tested. */
export function featureColumns(rows: readonly (Row | null)[], headers: readonly string[], options: FeatureColumnOptions = {}): FeatureColumn[] {
  const skip = new Set(options.exclude ?? []);
  const maxDistinct = options.maxDistinctShare ?? 0.5;
  const out: FeatureColumn[] = [];
  // Every column read in one pass over the rows: reading a wide table's records a column at a time is several times slower.
  const columns: unknown[][] = headers.map(() => new Array(rows.length));
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < headers.length; c++) columns[c][r] = row ? row[headers[c]] : null;
  }
  for (let c = 0; c < headers.length; c++) {
    const name = headers[c];
    if (skip.has(name)) continue;
    const raw = columns[c];
    const present = raw.filter((v) => !isMissing(v));
    if (present.length === 0) continue;
    // An identifier (a column named id, key, index… whose every value differs) says nothing about why a row was wrong, and cutting it into ranges only adds candidates.
    if (IDENTIFIER_NAME.test(name) && new Set(present.map(String)).size === present.length) continue;
    const numeric = present.filter((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))).length;
    if (numeric / present.length >= 0.95) {
      out.push({ name, kind: "numeric", values: raw.map((v) => (isMissing(v) || !Number.isFinite(Number(v)) ? null : Number(v))) });
      continue;
    }
    const distinct = new Set(present.map(String));
    if (distinct.size > Math.max(50, present.length * maxDistinct)) continue;
    out.push({ name, kind: "categorical", values: raw.map((v) => (isMissing(v) ? null : String(v))) });
  }
  return out;
}
