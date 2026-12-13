// The moment a cell of a column of dates is: one rule for the steps (Automated Schema Discovery decides by it which cells are dates) and for the data engine's folds (foldStore.ts writes by it), so what
// the step calls a date is what the engine can hold as one. A cell is read as the steps read dates (`readDate`: milliseconds from the engine, or the text a step wrote, as one calendar-clock moment
// with no time zone), and must be a whole number of milliseconds in the years 1 to 9999 (what a TIMESTAMP of the engine holds with four digits for the year).
import { readDate } from "./extractDateParts";

/** The first and the last millisecond a TIMESTAMP literal of four digits for the year can say: 0001-01-01 and 9999-12-31 23:59:59.999. */
export const FIRST_MOMENT = -62_135_596_800_000;
export const LAST_MOMENT = 253_402_300_799_999;
export const DAY_MS = 86_400_000;

/** The moment a cell of a column of dates is, in milliseconds: null for an empty cell (an empty or blank text counts), undefined when it is not a moment that can be written. */
export function momentOf(value: unknown): number | null | undefined {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const ms = readDate(value, true);
  if (ms === null || !Number.isInteger(ms) || ms < FIRST_MOMENT || ms > LAST_MOMENT) return undefined;
  return ms === 0 ? 0 : ms;
}
