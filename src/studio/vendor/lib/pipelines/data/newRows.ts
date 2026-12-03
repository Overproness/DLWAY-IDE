// Which rows of a dataset are new since the version a step read last time. Pure: two tables in, row positions out.
//
// Rows are compared on the columns both versions have, so a column added later does not make every row look changed. With no
// key columns a row is new when the newest data holds more copies of it than the older data did (a multiset difference, so
// duplicate rows are counted, not collapsed). With key columns a row is new when its key was not in the older data; with
// "include changed", a row whose key was there but whose other values differ counts as well. Rows that disappeared are not
// reported — an incremental read passes on what arrived, it does not replay deletions.

import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";

export interface NewRowsOptions {
  /** Empty: compare whole rows. */
  keyColumns: string[];
  /** With key columns: also pass on rows whose key is known but whose other values changed. */
  includeChanged: boolean;
}

export type NewRowsResult =
  | {
      ok: true;
      /** Positions in the newest data, in their original order. */
      indexes: number[];
      newCount: number;
      changedCount: number;
      /** Columns only the newest data has / only the older data had. */
      added: string[];
      removed: string[];
    }
  | { ok: false; message: string };

const MISSING = "\u0000";
const SEP = "\u0001";

/** Values compare by how they read, so 1 and 1.0 (or "1" after a column's type changed) are the same and an empty cell,
 *  a null and NaN are all "missing". */
function cellKey(value: CellValue | undefined): string {
  if (value === null || value === undefined) return MISSING;
  if (typeof value === "number" && Number.isNaN(value)) return MISSING;
  return String(value);
}

function rowKeys(df: DataFrame, columns: string[]): string[] {
  const values = columns.map((name) => df.columns.find((c) => c.name === name)!.values);
  return Array.from({ length: df.rowCount }, (_, i) => values.map((v) => cellKey(v[i])).join(SEP));
}

export function findNewRows(current: DataFrame, previous: DataFrame, options: NewRowsOptions): NewRowsResult {
  const has = (df: DataFrame, name: string) => df.columns.some((c) => c.name === name);
  for (const key of options.keyColumns) {
    if (!has(current, key)) return { ok: false, message: `The key column "${key}" isn't in the newest data.` };
    if (!has(previous, key)) return { ok: false, message: `The key column "${key}" wasn't in the data read last time, so the two can't be matched up.` };
  }
  const shared = current.columns.filter((c) => has(previous, c.name)).map((c) => c.name);
  const added = current.columns.filter((c) => !has(previous, c.name)).map((c) => c.name);
  const removed = previous.columns.filter((c) => !has(current, c.name)).map((c) => c.name);

  // Nothing to compare on: every row counts as new.
  if (shared.length === 0) {
    return { ok: true, indexes: Array.from({ length: current.rowCount }, (_, i) => i), newCount: current.rowCount, changedCount: 0, added, removed };
  }

  const currentRows = rowKeys(current, shared);
  const previousRows = rowKeys(previous, shared);
  const indexes: number[] = [];
  let changedCount = 0;

  if (options.keyColumns.length === 0) {
    const remaining = new Map<string, number>();
    for (const sig of previousRows) remaining.set(sig, (remaining.get(sig) ?? 0) + 1);
    currentRows.forEach((sig, i) => {
      const left = remaining.get(sig) ?? 0;
      if (left > 0) remaining.set(sig, left - 1);
      else indexes.push(i);
    });
    return { ok: true, indexes, newCount: indexes.length, changedCount: 0, added, removed };
  }

  const currentKeys = rowKeys(current, options.keyColumns);
  const previousKeys = rowKeys(previous, options.keyColumns);
  const known = new Map<string, Set<string>>();
  previousKeys.forEach((key, i) => {
    const seen = known.get(key) ?? new Set<string>();
    seen.add(previousRows[i]);
    known.set(key, seen);
  });
  let newCount = 0;
  currentKeys.forEach((key, i) => {
    const before = known.get(key);
    if (!before) {
      indexes.push(i);
      newCount++;
    } else if (options.includeChanged && !before.has(currentRows[i])) {
      indexes.push(i);
      changedCount++;
    }
  });
  return { ok: true, indexes, newCount, changedCount, added, removed };
}

/** A copy of the frame holding only the rows at `indexes`. */
export function selectRows(df: DataFrame, indexes: number[]): DataFrame {
  return { rowCount: indexes.length, columns: df.columns.map((c) => ({ ...c, values: indexes.map((i) => c.values[i]) })) };
}
