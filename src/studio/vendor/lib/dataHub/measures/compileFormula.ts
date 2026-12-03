// Milestone 4 — the measures formula language, stage 3 of 3 (parseFormula.ts -> validateFormula
// .ts -> HERE). Compiles an already-validated AST into a real DuckDB SQL scalar expression —
// every aggregate becomes its own `(SELECT fn(col) FROM (...) [WHERE ...])` scalar subquery, and
// arithmetic between aggregates (even ones from different tables) is plain SQL arithmetic between
// those subqueries. This is what "measures as context-filtered aggregates" concretely means here.
//
// CALCULATE's filter-context rewrite: a CALCULATE node's filters are threaded down through
// recursion as an accumulating list, and each aggregate leaf applies only the filters whose table
// matches its OWN table (folded into that aggregate's own WHERE clause). This is a real, but
// deliberately narrower, slice of DAX's actual filter-context propagation — true DAX also pushes
// a filter on a DIMENSION table across the model's relationships onto every FACT table that
// references it (e.g. filtering customers.country also filters orders through the FK). That
// cross-table propagation isn't built here — a CALCULATE filter only ever affects an aggregate
// over the exact same table the filter names, disclosed directly rather than silently assumed.
// Extending this to walk SemanticModel.relationships is real, well-scoped future work, not
// attempted in this pass.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { FormulaNode, FilterArg } from "./parseFormula";

/** One real, executable "FROM ..." reference per table name a formula can address — the exact
 *  same bare FROM-clause shape loadDatasetSource.ts/resolveTableSchema.ts already produce for
 *  every ERD canvas table, keyed by the same table (dataset) NAME a formula's own table.column
 *  syntax uses (not datasetId — a formula is typed by a human reading table names off cards, the
 *  same lookup validateFormula.ts's MeasureTable already keys by name, case-insensitively). */
export type MeasureTableSql = Record<string, string>;

function findTableSql(tablesByName: MeasureTableSql, name: string): string | undefined {
  const lowerTarget = name.toLowerCase();
  const key = Object.keys(tablesByName).find((k) => k.toLowerCase() === lowerTarget);
  return key ? tablesByName[key] : undefined;
}

function filterToSql(f: FilterArg): string {
  const ident = quoteIdent(f.column);
  const lit = typeof f.value === "number" ? String(f.value) : quoteLiteral(f.value);
  return `${ident} ${f.op} ${lit}`;
}

/** Compiles one AST node to a SQL text fragment. `filterContext` accumulates every CALCULATE
 *  filter still "in scope" for this subtree — an aggregate leaf applies only the ones matching
 *  its own table (see this file's own header for why that's a real, disclosed simplification of
 *  DAX's full cross-table filter propagation). Throws (caught by the exported entry point) if a
 *  table name can't be resolved — this should never actually happen for an already-validated
 *  formula, since validateFormula.ts already confirmed every reference resolves; the throw exists
 *  as a real safety net, not the primary error-reporting path. */
function compileNode(node: FormulaNode, tablesByName: MeasureTableSql, filterContext: FilterArg[]): string {
  switch (node.kind) {
    case "number":
      return String(node.value);
    case "string":
      return quoteLiteral(node.value);
    case "unaryMinus":
      return `(-${compileNode(node.operand, tablesByName, filterContext)})`;
    case "binary": {
      const left = compileNode(node.left, tablesByName, filterContext);
      const right = compileNode(node.right, tablesByName, filterContext);
      // A divisor that evaluates to exactly 0 at runtime (e.g. COUNT(...) over an empty filtered
      // set) becomes SQL NULL via NULLIF rather than DuckDB's own division-by-zero error — a
      // measure with no rows in scope should read as "no value," not crash the whole expression.
      if (node.op === "/") return `(${left} / NULLIF(${right}, 0))`;
      return `(${left} ${node.op} ${right})`;
    }
    case "aggregate": {
      const tableSql = findTableSql(tablesByName, node.table);
      if (!tableSql) throw new Error(`compileFormula: unresolved table "${node.table}" (formula should have failed validation first)`);
      const relevant = filterContext.filter((f) => f.table.toLowerCase() === node.table.toLowerCase());
      const where = relevant.length > 0 ? ` WHERE ${relevant.map(filterToSql).join(" AND ")}` : "";
      const aggExpr = node.fn === "COUNT" && node.column === null ? "COUNT(*)" : `${node.fn}(${quoteIdent(node.column!)})`;
      return `(SELECT ${aggExpr} FROM (SELECT * FROM ${tableSql})${where})`;
    }
    case "calculate":
      return compileNode(node.expr, tablesByName, [...filterContext, ...node.filters]);
  }
}

/** Compiles a formula AST into a single DuckDB scalar SQL expression, ready to be wrapped in a
 *  bare `SELECT <this>` by the caller. Returns `{ok:false}` instead of throwing on the (should be
 *  unreachable, given an already-validated formula) unresolved-table case, so a caller doesn't
 *  need a try/catch for what's meant to be a defensive fallback, not a real error path. */
export function compileFormula(node: FormulaNode, tablesByName: MeasureTableSql): { ok: true; sql: string } | { ok: false; message: string } {
  try {
    return { ok: true, sql: compileNode(node, tablesByName, []) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
