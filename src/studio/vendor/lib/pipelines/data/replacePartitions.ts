// Replacing whole partitions of a table: the incoming rows say which partitions they cover (by the value in one column — a month, a
// day, a region), and every existing row of those partitions is replaced by the incoming rows of the same partition. Rows of
// partitions the incoming data doesn't mention stay as they are. Running a period again therefore gives the same table instead
// of duplicating it, and a row that is gone from the source disappears from its partition — which an upsert by key cannot do.
// Pure: two tables in, one table out.
//
// A replaced partition's new rows sit where its first old row was (so re-running an unchanged period reproduces the table exactly),
// and partitions that are new follow in the order they arrived. Columns are the existing ones plus any the incoming rows add
// (older rows get empty cells); a column whose kind differs between the two is kept as text. Values compare by how they read.

import type { CellValue, ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";

export type ReplacePartitionsResult =
  | {
      ok: true;
      df: DataFrame;
      /** Partitions that were already in the table and now hold the incoming rows. */
      replaced: number;
      /** Partitions the table didn't have. */
      added: number;
      rowsRemoved: number;
      rowsAdded: number;
      addedColumns: string[];
      /** The result is the table as it already was. */
      unchanged: boolean;
    }
  | { ok: false; message: string };

const MISSING = "\u0000";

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

export function replacePartitions(existing: DataFrame | null, incoming: DataFrame, partitionColumn: string): ReplacePartitionsResult {
  if (!partitionColumn.trim()) return { ok: false, message: "Pick the column that says which partition a row belongs to." };
  const has = (df: DataFrame, name: string) => df.columns.some((c) => c.name === name);
  if (!has(incoming, partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the rows coming in.` };
  if (existing && !has(existing, partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the table being updated.` };

  const names = [...(existing?.columns.map((c) => c.name) ?? []), ...incoming.columns.filter((c) => !existing || !has(existing, c.name)).map((c) => c.name)];
  const addedColumns = existing ? incoming.columns.filter((c) => !has(existing, c.name)).map((c) => c.name) : [];
  const column = (df: DataFrame | null, name: string) => df?.columns.find((c) => c.name === name);
  const rowOf = (df: DataFrame | null, i: number): CellValue[] => names.map((name) => column(df, name)?.values[i] ?? null);
  const partitionAt = names.indexOf(partitionColumn);

  // The incoming rows by partition, in the order the partitions first appear.
  const incomingRows = Array.from({ length: incoming.rowCount }, (_, i) => rowOf(incoming, i));
  const groups = new Map<string, CellValue[][]>();
  let unassigned = 0;
  for (const row of incomingRows) {
    const key = cellKey(row[partitionAt]);
    if (key === MISSING) {
      unassigned++;
      continue;
    }
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  if (unassigned > 0) return { ok: false, message: `${unassigned.toLocaleString()} of the incoming rows ${unassigned === 1 ? "has" : "have"} no value in "${partitionColumn}", so ${unassigned === 1 ? "it" : "they"} can't say which partition to replace.` };
  if (groups.size === 0) return { ok: false, message: "There are no incoming rows, so no partition to replace." };

  const result: CellValue[][] = [];
  const placed = new Set<string>();
  let rowsRemoved = 0;
  const existingCount = existing?.rowCount ?? 0;
  for (let i = 0; i < existingCount; i++) {
    const row = rowOf(existing, i);
    const key = cellKey(row[partitionAt]);
    const group = key === MISSING ? undefined : groups.get(key);
    if (!group) {
      result.push(row);
      continue;
    }
    rowsRemoved++;
    if (!placed.has(key)) {
      placed.add(key);
      result.push(...group);
    }
  }
  let added = 0;
  for (const [key, group] of groups) {
    if (placed.has(key)) continue;
    result.push(...group);
    added++;
  }
  const rowsAdded = incomingRows.length;

  const unchanged =
    !!existing && addedColumns.length === 0 && result.length === existingCount && result.every((row, i) => row.every((v, c) => cellKey(v) === cellKey(column(existing, names[c])?.values[i])));

  const columns = names.map((name, ci) => {
    const a = column(existing, name);
    const b = column(incoming, name);
    const type: ColumnType = a && b ? mergedType(a.type, b.type) : (a ?? b)!.type;
    return { name, type, values: result.map((row) => row[ci]) };
  });
  return { ok: true, df: { rowCount: result.length, columns }, replaced: placed.size, added, rowsRemoved, rowsAdded, addedColumns, unchanged };
}
