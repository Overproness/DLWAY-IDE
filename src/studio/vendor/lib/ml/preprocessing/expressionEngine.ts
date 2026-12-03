// Thin wrapper around the Dashboard's calculated-field expression engine
// (components/studio/dashboard/calculatedFields.ts) so derive_column doesn't need a second
// parser. That engine already supports arithmetic, comparisons, boolean logic,
// IF/THEN/ELSEIF/ELSE/END, [Field Name] / bare-identifier field refs, and a small function
// library (see lib/formula/catalog.ts) and whole-column aggregates (SUM/AVG/COUNT/...) — reused as-is.
// Only a `col("name")` call-syntax variant is intentionally NOT added (bracket/bare-identifier
// syntax already covers the same need).
import { parseExpression, evalNode, aggregateContextFor, readsOwnResult, rememberResult } from "@/lib/formula/engine";
import { msToText } from "@/lib/formula/textDate";
import type { CellValue, DataFrame } from "./types";

export interface FormulaEvalResult {
  values: CellValue[];
  error: string | null;
  /** How many rows gave an empty cell: a value was empty, text stood where a number was needed, or a divisor was 0. */
  empty: number;
}

/** Evaluates `expression` once per row of `df`, synthesizing a plain record per row from the
 *  columnar storage (cheap — done once at transform time, not per preview keystroke). */
export function evaluateFormulaColumn(df: DataFrame, expression: string): FormulaEvalResult {
  let ast: ReturnType<typeof parseExpression>;
  try {
    ast = parseExpression(expression);
  } catch (e) {
    return { values: [], error: e instanceof Error ? e.message : String(e), empty: 0 };
  }

  // A date column read from the database holds each date as a number of milliseconds (every table step reads it so); the formula language reads a date from text, and
  // takes a bare number for a number, so the dates are handed over as the text the SQL path would see ("2024-01-05", or with the time when it has one).
  const dateColumns = new Set(df.columns.filter((c) => c.type === "datetime").map((c) => c.name));
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < df.rowCount; i++) {
    const row: Record<string, unknown> = {};
    for (const col of df.columns) {
      const value = col.values[i];
      row[col.name] = dateColumns.has(col.name) && typeof value === "number" && Number.isFinite(value) ? msToText(value) : value;
    }
    rows.push(row);
  }
  const aggregates = aggregateContextFor(rows);
  // a formula that reads its own result for the row before (PREVIOUS_VALUE) is worked out down the rows in order
  if (readsOwnResult(ast)) aggregates.recurrence = new Map();

  const values: CellValue[] = [];
  let firstError: string | null = null;
  let failed = 0;
  let empty = 0;
  for (const row of rows) {
    try {
      const v = evalNode(ast, row, aggregates);
      rememberResult(ast, v, aggregates);
      // A number that is not one (Infinity from a product that overflowed) is an empty cell, as it is when the database works the formula out.
      if (v == null || (typeof v === "number" && !Number.isFinite(v))) {
        values.push(null);
        empty++;
      } else if (typeof v === "number" || typeof v === "boolean") values.push(v);
      else values.push(String(v));
    } catch (e) {
      failed++;
      firstError ??= e instanceof Error ? e.message : String(e);
      values.push(null);
      empty++;
    }
  }
  // A row or two that cannot be worked out become empty cells, as before. When every row fails the
  // formula itself is wrong (an unknown function, say), and silently filling the column with
  // empties hides that, so report it.
  if (rows.length > 0 && failed === rows.length) return { values: [], error: firstError, empty: 0 };
  return { values, error: null, empty };
}
