// Milestone 4, ERD canvas — "✨ Auto-detect relations" (design artboard 10a's own dashed-edge
// suggestions), the one piece the ERD canvas's own header comment named as deliberately deferred
// when the canvas core (adding tables, hand-drawn relationships, referential integrity) first
// shipped. The persistence-layer half of this was already built then and sat unused:
// Relationship.suggested and semanticModel.ts's acceptSuggestedRelationship() — this module is
// what actually produces a suggestion worth accepting.
//
// Two-stage design, cheapest check first: (1) a free, in-memory NAME match (no query at all) over
// every column pair across every table pair on the canvas, narrowing a potentially large column×
// column space down to a small set of plausible candidates; (2) exactly one real DuckDB query per
// surviving candidate (capped), confirming genuine value overlap before ever suggesting it — a
// name match alone (two unrelated tables that both happen to have a "customer_id"-ish column with
// disjoint values) isn't enough to avoid a false positive, the same "content-verified, not just a
// path/name heuristic" discipline this session already applied to COCO detection confidence.

import { quoteIdent } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import type { Relationship } from "./semanticModel";
import { newRelationshipId } from "./semanticModel";

/** A column name that reads as an id/key/uuid/guid by suffix — the same heuristic ERDCanvas.tsx's
 *  own TableNode key-icon uses, exported from here (detection's own module) so the two can't
 *  silently drift apart; ERDCanvas.tsx imports this instead of keeping its own copy. Deliberately
 *  excludes a bare "id" from the exact-name-match rule below (see findNameMatchCandidates) —
 *  matching on "id" alone across every table pair would fire constantly and mean almost nothing. */
export function looksLikeKeyName(name: string): boolean {
  return /(^|_)(id|key|uuid|guid)$/i.test(name);
}

/** A deliberately simple, disclosed-as-simple pluralization guess (strip a trailing "s") — good
 *  enough for the common "customers" -> "customer_id" convention this heuristic targets; not a
 *  real NLP pluralizer, and not meant to be one. */
function singularize(name: string): string {
  return /s$/i.test(name) && name.length > 1 ? name.slice(0, -1) : name;
}

export interface TableColumns {
  datasetId: string;
  datasetName: string;
  columns: string[];
}

export interface RelationCandidate {
  datasetIdA: string;
  colA: string;
  datasetIdB: string;
  colB: string;
}

/** Stage 1 — pure, in-memory, no I/O. Two rules, both requiring at least one side to look like a
 *  real key (never matching two arbitrary non-key-shaped columns that happen to share a name):
 *   - exact name match on a key-shaped column that isn't the bare word "id" (e.g. "customer_id"
 *     appearing in both tables — a real, common single-PK-name-everywhere convention)
 *   - the "<table>_id" convention: a column in one table named after the OTHER table's singular
 *     name + "_id", matched against a same-named or bare "id" column on that other table
 *  Every table pair is checked at most once (order doesn't matter — a pair is symmetric), and a
 *  table is never matched against itself. */
export function findNameMatchCandidates(tables: TableColumns[]): RelationCandidate[] {
  const candidates: RelationCandidate[] = [];
  const seen = new Set<string>();
  const addCandidate = (a: TableColumns, colA: string, b: TableColumns, colB: string) => {
    const key = [a.datasetId, colA, b.datasetId, colB].sort().join("|");
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ datasetIdA: a.datasetId, colA, datasetIdB: b.datasetId, colB });
  };

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const a = tables[i];
      const b = tables[j];
      const aSingular = singularize(a.datasetName).toLowerCase();
      const bSingular = singularize(b.datasetName).toLowerCase();
      for (const colA of a.columns) {
        for (const colB of b.columns) {
          const lowerA = colA.toLowerCase();
          const lowerB = colB.toLowerCase();
          // Rule 1: exact key-shaped name match, excluding the too-generic bare "id".
          if (lowerA === lowerB && looksLikeKeyName(colA) && lowerA !== "id") {
            addCandidate(a, colA, b, colB);
            continue;
          }
          // Rule 2: colA references b's singular name + "_id"; colB is that same name or bare "id".
          if (lowerA === `${bSingular}_id` && (lowerB === "id" || lowerB === lowerA)) {
            addCandidate(a, colA, b, colB);
            continue;
          }
          // Rule 2, symmetric: colB references a's singular name + "_id".
          if (lowerB === `${aSingular}_id` && (lowerA === "id" || lowerA === lowerB)) {
            addCandidate(a, colA, b, colB);
          }
        }
      }
    }
  }
  return candidates;
}

const MAX_SUGGESTION_CANDIDATES = 30;
/** The "many" side's distinct values must cover at least this fraction of the "one" side's
 *  distinct values before a candidate is suggested — real value containment, not just a name
 *  coincidence. Checked in the many->one direction (the direction referential integrity itself
 *  cares about — see referentialIntegrity.ts), since a real FK relationship is normally NOT
 *  symmetric (not every customer has placed an order, but every order's customer_id should be a
 *  real customer). */
const CONTAINMENT_THRESHOLD = 0.8;

interface SideCounts {
  rowsA: number;
  distinctA: number;
  rowsB: number;
  distinctB: number;
  aInB: number;
  bInA: number;
}

async function checkOverlap(
  engine: EngineHandle,
  tableSqlA: string,
  colA: string,
  tableSqlB: string,
  colB: string,
): Promise<SideCounts> {
  const identA = quoteIdent(colA);
  const identB = quoteIdent(colB);
  // tableSqlA/tableSqlB are bare FROM-clause references (loadDatasetSource's own contract), so
  // each needs an explicit SELECT * FROM wrapper before it can sit inside a parenthesized
  // subquery — the same DuckDB "FROM (...) needs a SELECT, not a bare table function" trap
  // referentialIntegrity.ts already hit and fixed once this session; applied here from the start.
  const sql = `
    WITH a AS (SELECT ${identA} AS v FROM (SELECT * FROM ${tableSqlA}) WHERE ${identA} IS NOT NULL),
         b AS (SELECT ${identB} AS v FROM (SELECT * FROM ${tableSqlB}) WHERE ${identB} IS NOT NULL)
    SELECT
      (SELECT COUNT(*) FROM a) AS rows_a,
      (SELECT COUNT(DISTINCT v) FROM a) AS distinct_a,
      (SELECT COUNT(*) FROM b) AS rows_b,
      (SELECT COUNT(DISTINCT v) FROM b) AS distinct_b,
      (SELECT COUNT(DISTINCT a.v) FROM a WHERE a.v IN (SELECT DISTINCT v FROM b)) AS a_in_b,
      (SELECT COUNT(DISTINCT b.v) FROM b WHERE b.v IN (SELECT DISTINCT v FROM a)) AS b_in_a
  `;
  const result = await engine.query(sql);
  const row = result.rows[0] ?? [0, 0, 0, 0, 0, 0];
  const toNum = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    rowsA: toNum(row[0]),
    distinctA: toNum(row[1]),
    rowsB: toNum(row[2]),
    distinctB: toNum(row[3]),
    aInB: toNum(row[4]),
    bInA: toNum(row[5]),
  };
}

/** Stage 2 — exactly one real query per candidate (capped at MAX_SUGGESTION_CANDIDATES). Value
 *  containment alone can't reliably tell "one" from "many" — both sides can fully reference each
 *  other in a small or genuinely 1:1 fixture. Direction is instead decided the way a real primary
 *  key actually looks: the "one" side is whichever column has the higher uniqueness ratio
 *  (distinct values ÷ non-null rows — close to 1.0 means "each row has its own value," a real key
 *  trait); the "many" side is the other (its values repeat because many rows share one key). A
 *  tie (equal ratios, including the genuinely-1:1 case) is dropped rather than guessed — the user
 *  can always add that relationship by hand and pick "one-to-one" themselves. Once a direction is
 *  chosen it's confirmed, not assumed: the many side's distinct values must still cover
 *  CONTAINMENT_THRESHOLD of the one side's distinct values, or the candidate is dropped as a name
 *  coincidence with no real data relationship behind it. Every returned Relationship has
 *  suggested:true and is skipped if an equivalent relationship (either direction, suggested or
 *  already accepted) already exists in `existing`. */
export async function detectRelationshipSuggestions(
  engine: EngineHandle,
  tables: TableColumns[],
  tableSqlByDatasetId: Record<string, string>,
  existing: Relationship[],
): Promise<Relationship[]> {
  const candidates = findNameMatchCandidates(tables).slice(0, MAX_SUGGESTION_CANDIDATES);
  const existingPairs = new Set(
    existing.map((r) => [r.left.datasetId, r.left.column, r.right.datasetId, r.right.column].sort().join("|")),
  );

  const suggestions: Relationship[] = [];
  for (const c of candidates) {
    const pairKey = [c.datasetIdA, c.colA, c.datasetIdB, c.colB].sort().join("|");
    if (existingPairs.has(pairKey)) continue;
    const tableSqlA = tableSqlByDatasetId[c.datasetIdA];
    const tableSqlB = tableSqlByDatasetId[c.datasetIdB];
    if (!tableSqlA || !tableSqlB) continue;
    const counts = await checkOverlap(engine, tableSqlA, c.colA, tableSqlB, c.colB).catch(() => null);
    if (!counts || counts.rowsA === 0 || counts.rowsB === 0) continue;
    const uniqueRatioA = counts.distinctA / counts.rowsA;
    const uniqueRatioB = counts.distinctB / counts.rowsB;
    if (uniqueRatioA === uniqueRatioB) continue; // ambiguous — including the genuine 1:1 case
    const aIsOne = uniqueRatioA > uniqueRatioB;
    // "many" side's distinct values covered by the "one" side's distinct values.
    const manyDistinct = aIsOne ? counts.distinctB : counts.distinctA;
    const manyInOne = aIsOne ? counts.bInA : counts.aInB;
    if (manyDistinct === 0 || manyInOne / manyDistinct < CONTAINMENT_THRESHOLD) continue;
    suggestions.push({
      id: newRelationshipId(),
      left: aIsOne ? { datasetId: c.datasetIdA, column: c.colA } : { datasetId: c.datasetIdB, column: c.colB },
      right: aIsOne ? { datasetId: c.datasetIdB, column: c.colB } : { datasetId: c.datasetIdA, column: c.colA },
      cardinality: "one-to-many",
      suggested: true,
    });
  }
  return suggestions;
}
