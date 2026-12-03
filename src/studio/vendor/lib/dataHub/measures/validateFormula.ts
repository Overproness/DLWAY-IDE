// Milestone 4 — the measures formula language, stage 2 of 3 (parseFormula.ts -> HERE ->
// compileFormula.ts). Resolves every table.column reference a parsed formula makes against the
// ERD canvas's own real, live-resolved schemas (the same {name, type}[] per table ERDCanvas.tsx
// already builds via resolveTableSchema.ts for every table on the canvas — reused here as a
// plain, engine-free input rather than re-resolving anything), and checks that each aggregate
// function is used against a real, type-appropriate column. A single first-error-wins design
// (matching parseFormula.ts's own one-error-at-a-time report) — this is a short formula typed
// into one input box, not a multi-hundred-line program that benefits from batched diagnostics.

import type { ColumnType } from "@/lib/ml/preprocessing/types";
import type { FormulaNode, AggregateFn } from "./parseFormula";

export interface MeasureColumn {
  name: string;
  type: ColumnType;
}

export interface MeasureTable {
  name: string;
  columns: MeasureColumn[];
}

export type ValidateResult = { ok: true } | { ok: false; message: string };

const NUMERIC_TYPES = new Set<ColumnType>(["int64", "float64"]);
/** Types MIN/MAX can meaningfully order — deliberately excludes text/mediaRef/geometry/json/
 *  unknown, where "smallest"/"largest" doesn't mean anything real. */
const ORDERABLE_TYPES = new Set<ColumnType>(["int64", "float64", "string", "boolean", "datetime"]);

function findTable(tables: MeasureTable[], name: string): MeasureTable | undefined {
  const lower = name.toLowerCase();
  return tables.find((t) => t.name.toLowerCase() === lower);
}

function findColumn(table: MeasureTable, name: string): MeasureColumn | undefined {
  const lower = name.toLowerCase();
  return table.columns.find((c) => c.name.toLowerCase() === lower);
}

/** Resolves and type-checks one table.column reference used by an aggregate function. Returns an
 *  error string, or null when it's fine. */
function checkAggregateTarget(fn: AggregateFn, tableName: string, columnName: string | null, tables: MeasureTable[]): string | null {
  const table = findTable(tables, tableName);
  if (!table) return `"${tableName}" isn't a table on this canvas`;
  if (columnName === null) {
    // Only COUNT(table) reaches here (the parser refuses a bare table for SUM/AVG/MIN/MAX).
    return null;
  }
  const column = findColumn(table, columnName);
  if (!column) return `"${tableName}" has no column named "${columnName}"`;
  if ((fn === "SUM" || fn === "AVG") && !NUMERIC_TYPES.has(column.type)) {
    return `${fn}(${tableName}.${columnName}) needs a numeric column, "${columnName}" is ${column.type}`;
  }
  if ((fn === "MIN" || fn === "MAX") && !ORDERABLE_TYPES.has(column.type)) {
    return `${fn}(${tableName}.${columnName}) needs an orderable column (number/string/boolean/datetime), "${columnName}" is ${column.type}`;
  }
  return null;
}

function checkNode(node: FormulaNode, tables: MeasureTable[]): string | null {
  switch (node.kind) {
    case "number":
    case "string":
      return null;
    case "unaryMinus":
      return checkNode(node.operand, tables);
    case "binary": {
      const leftErr = checkNode(node.left, tables);
      if (leftErr) return leftErr;
      const rightErr = checkNode(node.right, tables);
      if (rightErr) return rightErr;
      if (node.op === "/" && node.right.kind === "number" && node.right.value === 0) {
        return "Division by a literal 0. This formula can never produce a real value";
      }
      return null;
    }
    case "aggregate":
      return checkAggregateTarget(node.fn, node.table, node.column, tables);
    case "calculate": {
      const exprErr = checkNode(node.expr, tables);
      if (exprErr) return exprErr;
      for (const f of node.filters) {
        const table = findTable(tables, f.table);
        if (!table) return `CALCULATE filter: "${f.table}" isn't a table on this canvas`;
        const column = findColumn(table, f.column);
        if (!column) return `CALCULATE filter: "${f.table}" has no column named "${f.column}"`;
        // A narrow, deliberately-not-exhaustive type sanity check: a string literal against a
        // real numeric column is almost always a typo (e.g. amount = "5" meant amount = 5) —
        // flagged directly. The reverse (a numeric literal against a text column) is left alone;
        // DuckDB's own comparison semantics decide that case, not a guess made here.
        if (NUMERIC_TYPES.has(column.type) && typeof f.value === "string") {
          return `CALCULATE filter: ${f.table}.${f.column} is ${column.type}, but "${f.value}" is a text value, did you mean a number?`;
        }
      }
      return null;
    }
  }
}

/** Validates an already-parsed formula against the real tables/columns present on the canvas.
 *  Table/column lookups are case-insensitive (matching how a user is likely to type a table name
 *  they read off a card header, not necessarily byte-for-byte). */
export function validateFormula(node: FormulaNode, tables: MeasureTable[]): ValidateResult {
  const err = checkNode(node, tables);
  return err ? { ok: false, message: err } : { ok: true };
}
