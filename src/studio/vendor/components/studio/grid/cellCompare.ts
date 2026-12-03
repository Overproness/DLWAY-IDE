import type { CellValue, GridPredicate } from "./types";

/** Nulls sort last regardless of direction; numbers compare numerically; everything else by
 *  string coercion. Mirrors the informal ordering users expect from a spreadsheet-style sort. */
export function compareCellValues(a: CellValue, b: CellValue): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  return String(a).localeCompare(String(b));
}

export function matchesPredicate(cell: CellValue, predicate: GridPredicate): boolean {
  const { op, value } = predicate;
  switch (op) {
    case "in":
      return cell === null || cell === "" ? !!predicate.includeBlank : (predicate.values ?? []).some((v) => String(v) === String(cell));
    case "isNull":
      return cell === null;
    case "notNull":
      return cell !== null;
    case "eq":
      return cell === value;
    case "neq":
      return cell !== value;
    case "contains":
      return cell !== null && String(cell).toLowerCase().includes(String(value ?? "").toLowerCase());
    case "gt":
      return cell !== null && value !== null && value !== undefined && compareCellValues(cell, value) > 0;
    case "gte":
      return cell !== null && value !== null && value !== undefined && compareCellValues(cell, value) >= 0;
    case "lt":
      return cell !== null && value !== null && value !== undefined && compareCellValues(cell, value) < 0;
    case "lte":
      return cell !== null && value !== null && value !== undefined && compareCellValues(cell, value) <= 0;
    default:
      return true;
  }
}
