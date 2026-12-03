// Pairwise Pearson correlation between numeric columns — the "correlations" item the M3 sketch
// lists for the profile view (artboard 8a) and chunk 6's own text spec'd ("corr(a,b) for every
// numeric pair capped at ~40 columns, above which sample by variance"). Its own module, like
// qualityIssues.ts, consuming an already-computed ColumnProfile[] rather than folded into the
// profiler — profiling and correlation are separate concerns the plan separates by milestone.
//
// SQL path: one aggregate query with a corr(a,b) expression per distinct pair. JS path: Pearson
// over the in-memory sample, for the ~50 formats DuckDB can't read directly. A pair whose r is
// null/NaN (a constant column, or too few overlapping non-null rows) is dropped, not shown as 0.

import { quoteIdent } from "../engine/sql";
import type { ColumnProfile } from "../eda";
import type { DataHubCell } from "../types";
import type { EngineHandle } from "../engine/types";
import type { ProfileSource } from "./index";

export interface CorrelationPair {
  a: string;
  b: string;
  /** Pearson r, -1..1. */
  r: number;
}

/** N*(N-1)/2 pairs; 30 columns is 435 corr() expressions in one query — comfortably within reach,
 *  and past it the marginal value of yet more pairwise numbers drops off fast. When there are
 *  more numeric columns than this, the highest-variance ones are kept (chunk 6's "sample by
 *  variance"), so the most informative pairs still get computed. */
export const MAX_CORRELATION_COLUMNS = 30;

/** The numeric columns to correlate — capped, preferring the highest-variance ones. */
function candidateColumns(profiles: ColumnProfile[]): ColumnProfile[] {
  const numeric = profiles.filter((p) => p.numeric && p.numeric.std > 0);
  if (numeric.length <= MAX_CORRELATION_COLUMNS) return numeric;
  return [...numeric].sort((x, y) => (y.numeric!.std) - (x.numeric!.std)).slice(0, MAX_CORRELATION_COLUMNS);
}

function toFiniteOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function bySalienceDesc(a: CorrelationPair, b: CorrelationPair): number {
  return Math.abs(b.r) - Math.abs(a.r);
}

export async function computeCorrelationsSql(engine: EngineHandle, tableSql: string, profiles: ColumnProfile[]): Promise<CorrelationPair[]> {
  const cols = candidateColumns(profiles);
  if (cols.length < 2) return [];

  const pairs: { a: string; b: string }[] = [];
  for (let i = 0; i < cols.length; i++) {
    for (let j = i + 1; j < cols.length; j++) pairs.push({ a: cols[i].header, b: cols[j].header });
  }
  const exprs = pairs.map((p, k) => `corr(CAST(${quoteIdent(p.a)} AS DOUBLE), CAST(${quoteIdent(p.b)} AS DOUBLE)) AS "r${k}"`);
  const result = await engine.query(`SELECT ${exprs.join(", ")} FROM ${tableSql}`);
  const row = result.rows[0] ?? [];

  const out: CorrelationPair[] = [];
  pairs.forEach((p, k) => {
    const r = toFiniteOrNull(row[k]);
    if (r !== null) out.push({ a: p.a, b: p.b, r });
  });
  return out.sort(bySalienceDesc);
}

export function computeCorrelationsJs(headers: string[], rows: DataHubCell[][], profiles: ColumnProfile[]): CorrelationPair[] {
  const cols = candidateColumns(profiles);
  if (cols.length < 2) return [];

  const idx = new Map(cols.map((c) => [c.header, headers.indexOf(c.header)]));
  const out: CorrelationPair[] = [];

  for (let i = 0; i < cols.length; i++) {
    for (let j = i + 1; j < cols.length; j++) {
      const ai = idx.get(cols[i].header)!;
      const bi = idx.get(cols[j].header)!;
      if (ai < 0 || bi < 0) continue;

      let n = 0;
      let sa = 0;
      let sb = 0;
      let saa = 0;
      let sbb = 0;
      let sab = 0;
      for (const row of rows) {
        const a = toFiniteOrNull(row[ai]);
        const b = toFiniteOrNull(row[bi]);
        if (a === null || b === null) continue;
        n++;
        sa += a;
        sb += b;
        saa += a * a;
        sbb += b * b;
        sab += a * b;
      }
      if (n < 3) continue;
      const cov = sab / n - (sa / n) * (sb / n);
      const va = saa / n - (sa / n) ** 2;
      const vb = sbb / n - (sb / n) ** 2;
      const denom = Math.sqrt(va * vb);
      if (denom === 0 || !Number.isFinite(denom)) continue;
      const r = cov / denom;
      if (Number.isFinite(r)) out.push({ a: cols[i].header, b: cols[j].header, r: Math.max(-1, Math.min(1, r)) });
    }
  }
  return out.sort(bySalienceDesc);
}

export async function computeCorrelations(source: ProfileSource, profiles: ColumnProfile[]): Promise<CorrelationPair[]> {
  if (source.kind === "duckdb") return computeCorrelationsSql(source.engine, source.tableSql, profiles);
  return computeCorrelationsJs(source.headers, source.rows as DataHubCell[][], profiles);
}
