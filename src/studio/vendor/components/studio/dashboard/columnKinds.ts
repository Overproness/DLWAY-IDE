// Which of a dataset's columns the Dashboard offers as measures (numbers to add up) and which as dimensions (categories), worked out
// once per dataset and kept. It used to be worked out on every render that needed it, with several passes over every record for every
// column: on 48,842 rows × 108 columns (a table after one-hot encoding) that froze the page for about six seconds whenever the Dashboard
// opened. Now one pass per column over the row arrays, stopping as soon as the answer is known, and never again for the same dataset.
//
// The rules are the ones the Dashboard always used:
//   - only cells that are not empty count;
//   - a true/false column (real booleans, or Yes/No words) is a category;
//   - a column whose every value reads as a number is numeric;
//   - a numeric column named like "year", or whose values are all whole numbers from 1000 to 2100, is a category (a year axis);
//   - a category made of true/false words keeps the words the data uses (booleanWordsOf).

import { booleanWordsOf, parseBooleanLike } from "@/lib/ml/preprocessing/booleanWords";
import { columnTypesOf, isNumericEngineType } from "@/lib/dataHub/columnTypes";

export interface ColumnKind {
  /** Every non-empty value is a number (and the column is not true/false). */
  numeric: boolean;
  /** A year axis: named "year", or every value a whole number from 1000 to 2100. */
  year: boolean;
  /** The true/false words of a true/false column; null for any other. */
  booleanWords: [string, string] | null;
}

interface TableLike {
  headers: readonly string[];
  rows?: readonly (readonly unknown[])[];
  records?: readonly Record<string, unknown>[];
}

const kept = new WeakMap<object, Map<string, ColumnKind>>();

/** The kind of one column, from its values. Exported for tests; the Dashboard uses `columnKindOf`. */
export function classifyColumn(header: string, values: readonly unknown[]): ColumnKind {
  const count = values.length;
  let any = false;
  let numeric = true;
  let years = true;
  let boolPossible = true;
  let boolSeen = 0;
  for (let i = 0; i < count; i++) {
    const value = values[i];
    if (value === "" || value === null || value === undefined) continue;
    any = true;
    if (numeric) {
      if (typeof value !== "number" && Number.isNaN(Number(value))) numeric = false;
      else if (years) {
        const n = Number(value);
        if (!(Number.isInteger(n) && n >= 1000 && n <= 2100)) years = false;
      }
    }
    if (boolPossible) {
      if (typeof value === "boolean") boolSeen++;
      else if (typeof value !== "string") boolPossible = false;
      else {
        const word = value.trim().toLowerCase();
        if (word !== "") {
          if (Number.isFinite(Number(word)) || parseBooleanLike(word) === null) boolPossible = false;
          else boolSeen++;
        }
      }
    }
    // Nothing left to learn: neither numeric nor true/false.
    if (!numeric && !boolPossible) break;
  }
  const isBoolean = any && boolPossible && boolSeen > 0;
  const isNumeric = any && !isBoolean && numeric;
  const year = /\byear\b/i.test(header) || (isNumeric && years);
  return { numeric: isNumeric, year, booleanWords: isBoolean ? booleanWordsOf(values) : null };
}

/** The kind of a column of a dataset, worked out once per dataset object (a new version of a dataset is a new object). */
export function columnKindOf(table: TableLike, header: string): ColumnKind {
  let byHeader = kept.get(table);
  if (!byHeader) kept.set(table, (byHeader = new Map()));
  let kind = byHeader.get(header);
  if (!kind) {
    // The row arrays when the dataset has them (a cell by position is quick to read), else the records.
    const index = table.headers.indexOf(header);
    const rows = table.rows;
    const records = table.records ?? [];
    const engineType = rows && index >= 0 ? columnTypesOf(rows)?.[index] : undefined;
    if (rows && rows.length && index >= 0 && isNumericEngineType(engineType)) {
      kind = numericColumnKind(header, rows, index);
      byHeader.set(header, kind);
      return kind;
    }
    // Copied out with a plain loop, then scanned with one: a call per cell (a getter) made this several times slower.
    const count = rows && rows.length && index >= 0 ? rows.length : records.length;
    const values = new Array<unknown>(count);
    if (rows && rows.length && index >= 0) for (let i = 0; i < count; i++) values[i] = rows[i][index];
    else for (let i = 0; i < count; i++) values[i] = records[i][header];
    kind = classifyColumn(header, values);
    byHeader.set(header, kind);
  }
  return kind;
}

/** A column the engine says holds numbers: numeric when any cell has a value, a year when named so or every value is a whole number
 *  from 1000 to 2100. The same answer `classifyColumn` gives for such a column, read only as far as needed. */
function numericColumnKind(header: string, rows: readonly (readonly unknown[])[], index: number): ColumnKind {
  let any = false;
  let years = true;
  for (let i = 0; i < rows.length; i++) {
    const value = rows[i][index];
    if (value === "" || value === null || value === undefined) continue;
    any = true;
    const n = Number(value);
    if (!(Number.isInteger(n) && n >= 1000 && n <= 2100)) {
      years = false;
      break;
    }
  }
  return { numeric: any, year: /\byear\b/i.test(header) || (any && years), booleanWords: null };
}
