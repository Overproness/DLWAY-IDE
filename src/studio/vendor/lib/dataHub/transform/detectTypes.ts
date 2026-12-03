// "Detect data types": which text columns hold something that is not text. A column that arrived as text but holds nothing except numbers, dates or yes/no words is almost always
// meant to be one of those, and a chart, a sum or a sort treats it very differently as text. Every filled cell has to agree, so a single stray word keeps the column as text; and a
// code that only looks like a number (a zip code 02134, a 16-digit id) is left alone, because making it a number would change it.

import type { DataFrame } from "../../ml/preprocessing/types";
import type { CastTargetType, ColumnCastSpec } from "../../ml/preprocessing/transforms/structural/castType";
import { isBlank, toPlainNumber } from "../../formula/values";
import { parseBooleanLike } from "../../ml/preprocessing/booleanWords";
import { toMs } from "../../formula/textDate";

export interface DetectedType {
  column: string;
  to: CastTargetType;
  /** The reason in a few words, for the list shown to the person. */
  because: string;
}

const LEADING_ZERO = /^[-+]?0\d/;
const LONG_DIGITS = /^[-+]?\d{16,}$/;

/** The kind of value every filled cell of a text column reads as, or null when they do not all agree (or there is nothing to go on). */
function kindOf(values: readonly unknown[]): { to: CastTargetType; because: string } | null {
  const filled = values.filter((v) => !isBlank(v)).map((v) => String(v).trim());
  if (filled.length === 0) return null;

  if (filled.every((v) => toPlainNumber(v) !== null)) {
    // An identifier that looks like a number stays text: 02134 would lose its zero, a 16-digit id would be rounded.
    if (filled.some((v) => LEADING_ZERO.test(v) || LONG_DIGITS.test(v))) return null;
    return filled.every((v) => Number.isInteger(toPlainNumber(v))) ? { to: "int64", because: "every filled cell is a whole number" } : { to: "float64", because: "every filled cell is a number" };
  }
  // True/false words that are not plain 0 and 1 (those are numbers a person adds up).
  if (filled.every((v) => parseBooleanLike(v) !== null) && filled.some((v) => !/^[01](?:\.0+)?$/.test(v))) return { to: "boolean", because: "every filled cell is a yes/no word" };
  if (filled.every((v) => toMs(v) !== null)) return { to: "datetime", because: "every filled cell is a date" };
  return null;
}

/** The columns of the table that are text but hold numbers, dates or true/false, and what each should become. */
export function detectColumnTypes(df: DataFrame): DetectedType[] {
  const found: DetectedType[] = [];
  for (const column of df.columns) {
    if (column.type !== "string") continue;
    const kind = kindOf(column.values);
    if (kind) found.push({ column: column.name, ...kind });
  }
  return found;
}

/** The Data type step's settings for what was found: a failed conversion becomes empty, which cannot happen here since every cell was checked. */
export function castSpecsFor(found: readonly DetectedType[]): Record<string, ColumnCastSpec> {
  return Object.fromEntries(found.map((d) => [d.column, { targetType: d.to, onFailure: "null" } satisfies ColumnCastSpec]));
}
