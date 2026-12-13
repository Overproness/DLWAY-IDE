// Where the columns a step wrote go among the columns of the table it was run on, when the step was run on only some of them (the columns it reads). One rule, for both users of it: the data engine's fold
// (lib/dataHub/transform/foldReport.ts), which joins the columns the step wrote to the table in a query, and the held runs (heldRuns.ts), which put the same columns into the table in memory when the
// step runs there after a fold that ran it and refused. A step that does what this says (the rows it was given, each column it read still there in its place unless it may take them out, the columns it adds
// right after the column before them or last) is a step whose run on the columns it reads is its run on the whole table; any other result is not placed, and the step is run on the table it is given.
import type { Column } from "./types";

/** "after": a column the step adds goes right after the column before it in the step's result (beside its source), and a column of the table it writes over again stays where it is; "end": the added columns are the last ones of the table. */
export type Placement = "after" | "end";

/** The same column: the same type and, cell for cell, the same value (a NaN as a NaN, -0 apart from 0). */
export const sameColumn = (a: Column, b: Column): boolean => a.type === b.type && a.values.length === b.values.length && a.values.every((v, i) => Object.is(v, b.values[i]));

export interface Placed {
  /** The names of the columns of the whole table after the step, in order. */
  order: string[];
  /** The columns the step added or changed (the ones that are not as they were read). */
  changed: Column[];
}

/**
 * The table's columns after a step that was run on `read` (some of the table's columns, in the table's own order) and gave `columns`. Null when that is not a table the step's own columns can be put into: a column
 * it read is gone or moved (unless `mayDrop`), a column it added has the name of one the table has, the columns it adds are not where `placement` says, or (for "end") it wrote over a column it read.
 */
export function placeColumns(columns: readonly Column[], read: readonly Column[], tableNames: readonly string[], placement: Placement, mayDrop: boolean): Placed | null {
  const readNames = new Set(read.map((c) => c.name));
  // every column the step read is still there (unless it may take them out), in the order it was read (the table's own)
  const kept = columns.filter((c) => readNames.has(c.name));
  const readOrder = read.map((c) => c.name);
  const dropped = new Set(readOrder.filter((n) => !kept.some((c) => c.name === n)));
  if ((!mayDrop && dropped.size > 0) || kept.some((c, i) => c.name !== readOrder.filter((n) => !dropped.has(n))[i])) return null;
  const known = new Set(tableNames);
  const added = columns.filter((c) => !readNames.has(c.name));
  // a new column of the name of one the table has (it was not read: the step in memory would have called it something else, or written it over)
  if (added.some((c) => known.has(c.name))) return null;
  const changed = columns.filter((c) => {
    const before = read.find((r) => r.name === c.name);
    return !before || !sameColumn(c, before);
  });
  const order = tableNames.filter((n) => !dropped.has(n));
  if (placement === "end") {
    if (columns.slice(columns.length - added.length).some((c) => readNames.has(c.name))) return null;
    // a read column that was written over: the step in memory may have taken it out of its place and written it last (a record written into a column of the table), which a run on the columns it read cannot say
    if (changed.some((c) => readNames.has(c.name))) return null;
    order.push(...added.map((c) => c.name));
  } else {
    let ok = true;
    columns.forEach((c, i) => {
      if (readNames.has(c.name)) return;
      const before = i === 0 ? -1 : order.indexOf(columns[i - 1].name);
      if (i > 0 && before < 0) ok = false;
      order.splice(before + 1, 0, c.name);
    });
    if (!ok) return null;
  }
  return { order, changed };
}
