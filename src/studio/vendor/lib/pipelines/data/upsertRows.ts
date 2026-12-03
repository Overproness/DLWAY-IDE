// Merging incoming rows into a table by key: a row whose key is already there replaces it, a row with a new key is added.
// Pure: two tables in, one table out. Deleting is OFF unless asked for, and then in one of two ways: an incoming row that is marked as a delete
// (a column holding a chosen value, such as is_deleted = true) removes the row with its key; or the incoming rows are the whole table, and a row
// whose key isn't among them is gone.
//
// The existing rows keep their order (a replaced row stays where it was; a key that appears more than once in the existing
// table collapses into the one incoming row), and new keys follow in the order they arrived. If the incoming data repeats a
// key, the last such row wins. Columns are the existing ones plus any the incoming rows add (older rows get empty cells);
// a column whose kind differs between the two is kept as text. Values compare by how they read, as in newRows.ts.

import type { CellValue, ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";
import { scdMerge } from "@/lib/ml/preprocessing/transforms/combine/scdMerge";

export type UpsertResult =
  | {
      ok: true;
      df: DataFrame;
      added: number;
      /** Matched a key and the row's values differ. */
      updated: number;
      /** Existing rows left as they were (key not in the incoming data, or the same row again). */
      unchanged: number;
      /** Incoming rows dropped because a later incoming row had the same key. */
      duplicatesInIncoming: number;
      addedColumns: string[];
      /** Rows removed from the table (only when deleting was asked for). */
      deleted: number;
      /** Incoming rows marked as a delete whose key wasn't in the table: nothing to remove. */
      deletesNotFound: number;
    }
  | { ok: false; message: string };

const MISSING = "\u0000";
const SEP = "\u0001";

function cellKey(value: CellValue | undefined): string {
  if (value === null || value === undefined) return MISSING;
  if (typeof value === "number" && Number.isNaN(value)) return MISSING;
  return String(value);
}

const isNumeric = (t: ColumnType) => t === "float64" || t === "int64";

function mergedType(a: ColumnType, b: ColumnType): ColumnType {
  if (a === b) return a;
  if (isNumeric(a) && isNumeric(b)) return "float64";
  return "string";
}

export interface UpsertDeletes {
  /** An incoming row whose `column` reads as `value` (compared as text, ignoring case and spaces) is a delete, not a row to keep. */
  flag?: { column: string; value: string };
  /** The incoming rows are the whole table: existing rows whose key isn't among them are removed. */
  missing?: boolean;
}

export function upsertRows(existing: DataFrame | null, incoming: DataFrame, keyColumns: string[], deletes: UpsertDeletes = {}): UpsertResult {
  if (keyColumns.length === 0) return { ok: false, message: "Pick at least one key column. It says which rows are the same row." };
  if (deletes.flag && !incoming.columns.some((c) => c.name === deletes.flag!.column)) return { ok: false, message: `The column "${deletes.flag.column}" that marks a delete isn't in the rows being merged in.` };
  const has = (df: DataFrame, name: string) => df.columns.some((c) => c.name === name);
  for (const key of keyColumns) {
    if (!has(incoming, key)) return { ok: false, message: `The key column "${key}" isn't in the rows being merged in.` };
    if (existing && !has(existing, key)) return { ok: false, message: `The key column "${key}" isn't in the table being updated.` };
  }

  const names = [...(existing?.columns.map((c) => c.name) ?? []), ...incoming.columns.filter((c) => !existing || !has(existing, c.name)).map((c) => c.name)];
  const addedColumns = existing ? incoming.columns.filter((c) => !has(existing, c.name)).map((c) => c.name) : [];
  const column = (df: DataFrame | null, name: string) => df?.columns.find((c) => c.name === name);
  const at = (df: DataFrame | null, name: string, row: number): CellValue => {
    const c = column(df, name);
    return c ? (c.values[row] ?? null) : null;
  };
  const rowOf = (df: DataFrame | null, i: number): CellValue[] => names.map((name) => at(df, name, i));
  const keyOf = (row: CellValue[]): string | null => {
    const parts = keyColumns.map((k) => cellKey(row[names.indexOf(k)]));
    return parts.some((p) => p === MISSING) ? null : parts.join(SEP);
  };
  const sameRow = (a: CellValue[], b: CellValue[]) => a.every((v, i) => cellKey(v) === cellKey(b[i]));

  const flagIndex = deletes.flag ? names.indexOf(deletes.flag.column) : -1;
  const flagValue = deletes.flag?.value.trim().toLowerCase();
  const isDelete = (row: CellValue[]): boolean => flagIndex >= 0 && flagValue !== undefined && cellKey(row[flagIndex]) !== MISSING && cellKey(row[flagIndex]).trim().toLowerCase() === flagValue;

  // Incoming rows by key; the last one for a key wins.
  const incomingRows: CellValue[][] = Array.from({ length: incoming.rowCount }, (_, i) => rowOf(incoming, i));
  const latest = new Map<string, number>();
  let keyless = 0;
  incomingRows.forEach((row, i) => {
    const key = keyOf(row);
    if (key === null) keyless++;
    else latest.set(key, i);
  });
  if (keyless > 0) return { ok: false, message: `${keyless.toLocaleString()} of the rows being merged in ${keyless === 1 ? "has" : "have"} no value in a key column, so it can't be matched to a row.` };
  const duplicatesInIncoming = incoming.rowCount - latest.size;

  const result: CellValue[][] = [];
  const placed = new Set<string>();
  let updated = 0;
  let unchanged = 0;
  let deleted = 0;
  const existingCount = existing?.rowCount ?? 0;
  const seenInTable = new Set<string>();
  for (let i = 0; i < existingCount; i++) {
    const row = rowOf(existing, i);
    const key = keyOf(row);
    // An existing row with no key can't be matched: it stays as it is.
    if (key === null) {
      result.push(row);
      unchanged++;
      continue;
    }
    seenInTable.add(key);
    if (!latest.has(key)) {
      // Not among the incoming rows: kept, unless the incoming rows are the whole table, in which case it has gone from the source.
      if (deletes.missing) {
        deleted++;
        continue;
      }
      result.push(row);
      unchanged++;
      continue;
    }
    const incomingRow = incomingRows[latest.get(key)!];
    if (isDelete(incomingRow)) {
      if (!placed.has(key)) deleted++; // every existing row with this key goes, but they are one deletion
      placed.add(key);
      continue;
    }
    if (placed.has(key)) continue; // a second existing row with a key that was already replaced: it collapses into that one
    placed.add(key);
    if (sameRow(row, incomingRow)) unchanged++;
    else updated++;
    result.push(incomingRow);
  }
  let added = 0;
  let deletesNotFound = 0;
  for (const [key, index] of latest) {
    if (placed.has(key)) continue;
    if (isDelete(incomingRows[index])) {
      // Marked as a delete and not in the table: nothing to remove, and nothing to add.
      if (!seenInTable.has(key)) deletesNotFound++;
      continue;
    }
    result.push(incomingRows[index]);
    added++;
  }

  const columns = names.map((name, ci) => {
    const a = column(existing, name);
    const b = column(incoming, name);
    const type: ColumnType = a && b ? mergedType(a.type, b.type) : (a ?? b)!.type;
    return { name, type, values: result.map((row) => row[ci]) };
  });
  return { ok: true, df: { rowCount: result.length, columns }, added, updated, unchanged, duplicatesInIncoming, addedColumns, deleted, deletesNotFound };
}

export interface HistoryOptions {
  trackColumns?: string[];
  validFromColumn?: string;
  validToColumn?: string;
  currentColumn?: string;
  asOf?: string;
  closeMissing?: boolean;
}

/**
 * The same merge by key, keeping history (a slowly changing dimension of type 2): a key that is not in the table is added as a current row that starts on the day of the change; a key whose tracked values
 * changed has its current row closed that day (valid_to, is_current false) and a new current row added; a key whose values are the same is left alone. If the incoming rows repeat a key, the last one is used.
 */
export function mergeWithHistory(existing: DataFrame | null, incoming: DataFrame, config: { keyColumns: string[]; history?: HistoryOptions }): UpsertResult {
  const keyColumns = config.keyColumns;
  if (keyColumns.length === 0) return { ok: false, message: "Pick at least one key column. It says which rows are the same row." };
  for (const key of keyColumns) {
    if (!incoming.columns.some((c) => c.name === key)) return { ok: false, message: `The key column "${key}" isn't in the rows being merged in.` };
    if (existing && !existing.columns.some((c) => c.name === key)) return { ok: false, message: `The key column "${key}" isn't in the table being updated.` };
  }
  const h = config.history ?? {};
  const currentName = h.currentColumn || "is_current";
  // a repeated key in the new rows: the last one is used
  const lastRow = new Map<string, number>();
  for (let r = 0; r < incoming.rowCount; r++) lastRow.set(JSON.stringify(keyColumns.map((k) => cellKey(incoming.columns.find((c) => c.name === k)!.values[r]))), r);
  const keep = [...lastRow.values()].sort((a, b) => a - b);
  const duplicates = incoming.rowCount - keep.length;
  const fresh: DataFrame = { ...incoming, rowCount: keep.length, columns: incoming.columns.map((c) => ({ ...c, values: keep.map((r) => c.values[r]) })) };
  // a table read back from storage may hold the flag as text; it is read as true or false before the merge
  const asFlag = (v: CellValue): boolean => v === true || (typeof v === "string" && v.trim().toLowerCase() === "true") || v === 1;
  const stored: DataFrame | null = existing ? { ...existing, columns: existing.columns.map((c) => (c.name === currentName ? { ...c, type: "boolean", values: c.values.map(asFlag) } : c)) } : null;
  const base: DataFrame = stored ?? { rowCount: 0, columns: fresh.columns.map((c) => ({ name: c.name, type: c.type, values: [] })) };
  const params = { keyColumns, scdType: "2", trackColumns: h.trackColumns ?? [], asOf: h.asOf ?? "", validFromColumn: h.validFromColumn || "valid_from", validToColumn: h.validToColumn || "valid_to", currentColumn: currentName, closeMissing: h.closeMissing === true };
  const state = scdMerge.fitMulti!([base, fresh], params);
  const out = scdMerge.transformMulti!([base, fresh], params, state);
  if (out.assertionPassed === false) return { ok: false, message: out.diagnostics[0] ?? "The history could not be kept." };
  const open = (df: DataFrame) => df.columns.find((c) => c.name === currentName)?.values.filter((v) => v === false).length ?? 0;
  const closed = open(out.df) - open(base);
  const addedColumns = existing ? fresh.columns.filter((c) => !existing.columns.some((x) => x.name === c.name)).map((c) => c.name) : [];
  return { ok: true, df: out.df, added: out.df.rowCount - base.rowCount, updated: closed, unchanged: Math.max(0, fresh.rowCount - closed - (out.df.rowCount - base.rowCount - closed)), duplicatesInIncoming: duplicates, addedColumns, deleted: 0, deletesNotFound: 0 };
}
