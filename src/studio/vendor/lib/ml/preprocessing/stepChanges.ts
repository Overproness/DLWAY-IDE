// What a step did to a table, in words a person can check: rows in and out, columns added, dropped or retyped, and for each column that changed how many cells changed, how many
// are empty before and after, and its mean before and after. A step's live preview is a grid of the first rows; this is the whole table's before and after.
//
// Cheap on purpose (one pass per changed column, no sorting): it runs on every refresh of a step's preview. A column whose cells are the very same array before and after is
// skipped without being read (a step that leaves a column alone hands it back as it was).

import type { Column, DataFrame } from "./types";
import { isNumberType } from "./columnStats";

export interface ColumnChange {
  name: string;
  /** Cells whose value is different, when the rows line up (the row count did not change). */
  cellsChanged: number | null;
  emptyBefore: number;
  emptyAfter: number;
  meanBefore?: number;
  meanAfter?: number;
  typeBefore: Column["type"];
  typeAfter: Column["type"];
}

export interface StepChanges {
  rowsBefore: number;
  rowsAfter: number;
  columnsBefore: number;
  columnsAfter: number;
  added: string[];
  removed: string[];
  changed: ColumnChange[];
}

function emptyAndMean(column: Column): { empty: number; mean?: number } {
  let empty = 0;
  let sum = 0;
  let n = 0;
  const numeric = isNumberType(column.type);
  for (const v of column.values) {
    if (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v))) {
      empty++;
      continue;
    }
    if (numeric && typeof v === "number" && Number.isFinite(v)) {
      sum += v;
      n++;
    }
  }
  return { empty, mean: numeric && n > 0 ? sum / n : undefined };
}

const sameCell = (a: unknown, b: unknown) => a === b || (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) || (a == null && b == null);

export function stepChanges(before: DataFrame, after: DataFrame): StepChanges {
  const beforeByName = new Map(before.columns.map((c) => [c.name, c]));
  const afterByName = new Map(after.columns.map((c) => [c.name, c]));
  const added = after.columns.filter((c) => !beforeByName.has(c.name)).map((c) => c.name);
  const removed = before.columns.filter((c) => !afterByName.has(c.name)).map((c) => c.name);
  const aligned = before.rowCount === after.rowCount;
  const changed: ColumnChange[] = [];
  for (const column of after.columns) {
    const was = beforeByName.get(column.name);
    if (!was || was.values === column.values) continue;
    let cellsChanged: number | null = null;
    if (aligned) {
      cellsChanged = 0;
      for (let i = 0; i < column.values.length; i++) if (!sameCell(was.values[i], column.values[i])) cellsChanged++;
    }
    const b = emptyAndMean(was);
    const a = emptyAndMean(column);
    const meanMoved = b.mean !== undefined && a.mean !== undefined && Math.abs(a.mean - b.mean) > 1e-9 * Math.max(1, Math.abs(b.mean));
    if (cellsChanged === 0 && b.empty === a.empty && was.type === column.type) continue;
    if (cellsChanged === null && b.empty === a.empty && !meanMoved && was.type === column.type) continue;
    changed.push({ name: column.name, cellsChanged, emptyBefore: b.empty, emptyAfter: a.empty, meanBefore: b.mean, meanAfter: a.mean, typeBefore: was.type, typeAfter: column.type });
  }
  return { rowsBefore: before.rowCount, rowsAfter: after.rowCount, columnsBefore: before.columns.length, columnsAfter: after.columns.length, added, removed, changed };
}

export function nothingChanged(c: StepChanges): boolean {
  return c.rowsBefore === c.rowsAfter && c.added.length === 0 && c.removed.length === 0 && c.changed.length === 0;
}
