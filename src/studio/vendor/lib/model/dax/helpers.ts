// Small things the interpreter and its functions share.

import type { Cell, ColumnType } from "../types";

/** The key a column filter is stored under. */
export const colKey = (table: string, column: string): string => `${table.toLowerCase()}\u0000${column.toLowerCase()}`;

/** The type a computed column has, from what is in it. */
export function typeOfCells(cells: Cell[], hint?: ColumnType): ColumnType {
  for (const c of cells) {
    if (c === null) continue;
    return typeof c === "number" ? (hint === "date" ? "date" : "number") : typeof c === "boolean" ? "boolean" : "text";
  }
  return hint ?? "number";
}
