// Whether a cell reads as what its column is meant to hold: a number, a date, a true/false. Shared by the Remove errors / Replace errors tools and by the Transform window's column
// quality bar, so a cell the bar calls "does not fit" is one the tools call an error. An empty cell is neither: it holds nothing that could be wrong.

import type { CellValue, ColumnType } from "./types";
import { isBlank, toPlainNumber } from "../../formula/values";
import { parseBooleanLike } from "./booleanWords";
import { readDate } from "./transforms/datetime/extractDateParts";

export type ErrorKind = "number" | "date" | "boolean";

/** Whether a cell reads as `kind`. */
export function readsAs(value: CellValue | undefined, kind: ErrorKind, columnIsDateTime = false): boolean {
  if (isBlank(value)) return true;
  if (kind === "number") return toPlainNumber(value) !== null;
  if (kind === "boolean") return parseBooleanLike(value) !== null;
  return readDate(value, columnIsDateTime) !== null;
}

/** The kind a column of this type is meant to hold, or null for text (and anything else), which has nothing to be wrong against. */
export function kindForColumnType(type: ColumnType | undefined): ErrorKind | null {
  if (type === "float64" || type === "int64") return "number";
  if (type === "boolean") return "boolean";
  if (type === "datetime") return "date";
  return null;
}
