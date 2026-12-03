// Milestone 4, ERD canvas — "✓ referential integrity — 0 orphan orders" (design artboard 10a).
// SQL-only, not the JS/SQL dual-path every single-table check in this arc has used: every table
// that can be ADDED to the canvas is already required to be DuckDB-readable (the same
// kind==="tabular" + resolvable gate ProfileView/SchemaEditor already apply, since the canvas
// needs a live schema for every table regardless of relationships), so there is no case where a
// relationship's two tables aren't both already registered with a real engine — a JS fallback
// would have no real caller to exercise it.
//
// Direction matters: by this arc's own Relationship.left/right convention (left = "one" side,
// right = "many" side, matching the design's own "customers ⟶ orders" arrow), the primary check
// is "does every non-null right.column value exist somewhere in left.column" — an orphaned FK on
// the many side. many-to-many has no natural FK direction, so it's skipped outright (a real,
// disclosed scope cut, not silently checked in an arbitrary direction).
//
// one-to-one gets a genuine SECOND, reverse-direction check too (reverseOrphanCount): does every
// non-null left.column value exist somewhere in right.column. A real 1:1 relationship implies
// coverage in both directions — a customer row with no matching profile row is just as much a
// broken link as a profile row with no matching customer. one-to-many deliberately does NOT get
// this reverse check: a "one" (left) row with nothing referencing it (a customer who's never
// placed an order) is completely normal for that cardinality, not a broken relationship — running
// the reverse check there would misreport a real, harmless asymmetry as an integrity failure.

import { quoteIdent } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import type { Relationship } from "./semanticModel";

export interface ReferentialIntegrityResult {
  relationshipId: string;
  /** null when the relationship is many-to-many (no FK direction to check). Otherwise: how many
   *  non-null right.column values have no match in left.column. */
  orphanCount: number | null;
  /** Only ever non-null for a one-to-one relationship — the reverse direction: how many non-null
   *  left.column values have no match in right.column. null for one-to-many (where the "one" side
   *  not being fully referenced is expected, not a defect) and many-to-many (no FK direction). */
  reverseOrphanCount: number | null;
}

function toNumberOrZero(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// manyTableSql/oneTableSql are bare FROM-clause references (loadDatasetSource's own contract —
// e.g. a raw read_csv_auto(...) table-function call, not a full SELECT), so a parenthesized
// `FROM (...)` needs an explicit `SELECT * FROM` wrapper first — DuckDB's parenthesized subquery
// syntax requires a SELECT, not a bare table-function call. The exact same trap compileSteps hit
// and fixed earlier (see compileSql.ts's own note on this), found here only by a live engine run
// — the unit tests only ever checked generated SQL text against a mocked EngineHandle, never
// executed it.
async function countOrphans(
  engine: EngineHandle,
  manyTableSql: string,
  manyColumn: string,
  oneTableSql: string,
  oneColumn: string,
): Promise<number> {
  const manyIdent = quoteIdent(manyColumn);
  const oneIdent = quoteIdent(oneColumn);
  const result = await engine.query(
    `SELECT COUNT(*) FROM (SELECT * FROM ${manyTableSql}) r WHERE r.${manyIdent} IS NOT NULL AND r.${manyIdent} NOT IN (SELECT ${oneIdent} FROM (SELECT * FROM ${oneTableSql}) WHERE ${oneIdent} IS NOT NULL)`,
  );
  return toNumberOrZero(result.rows[0]?.[0]);
}

export async function checkReferentialIntegrity(
  engine: EngineHandle,
  leftTableSql: string,
  rightTableSql: string,
  relationship: Relationship,
): Promise<ReferentialIntegrityResult> {
  if (relationship.cardinality === "many-to-many") {
    return { relationshipId: relationship.id, orphanCount: null, reverseOrphanCount: null };
  }
  const orphanCount = await countOrphans(engine, rightTableSql, relationship.right.column, leftTableSql, relationship.left.column);
  let reverseOrphanCount: number | null = null;
  if (relationship.cardinality === "one-to-one") {
    reverseOrphanCount = await countOrphans(engine, leftTableSql, relationship.left.column, rightTableSql, relationship.right.column);
  }
  return { relationshipId: relationship.id, orphanCount, reverseOrphanCount };
}
