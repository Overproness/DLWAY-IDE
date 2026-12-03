import type { DataFrame } from "./types";

export interface DistinctValueEntry {
  value: string;
  count: number;
}

export interface DistinctValuesResult {
  entries: DistinctValueEntry[];
  /** true when the column has more distinct values than `limit` — only the top `limit` (by
   *  frequency) are returned. Mirrors PLAN 3.12's "Limit of N values reached" warning. */
  limitHit: boolean;
  totalDistinct: number;
  nullCount: number;
  validCount: number;
}

/** Distinct values (+ counts), frequency-sorted, for a column in the CURRENT step's output
 *  DataFrame — i.e. it respects all upstream steps already applied, matching PLAN 3.12's
 *  requirement. Same intent as Dashboard's filterEngine.ts::getDistinctValues, adapted to the
 *  columnar Column/DataFrame shape (with per-value counts and a cap+limitHit flag). */
export function getDistinctValuesForColumn(
  df: DataFrame,
  columnName: string,
  options: { search?: string; limit?: number } = {},
): DistinctValuesResult {
  const { search = "", limit = 1000 } = options;
  const column = df.columns.find((c) => c.name === columnName);
  if (!column) return { entries: [], limitHit: false, totalDistinct: 0, nullCount: 0, validCount: 0 };

  const counts = new Map<string, number>();
  let nullCount = 0;
  for (const raw of column.values) {
    if (raw == null || raw === "") { nullCount++; continue; }
    const key = String(raw);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const searchLower = search.trim().toLowerCase();
  const filtered = searchLower
    ? [...counts.entries()].filter(([value]) => value.toLowerCase().includes(searchLower))
    : [...counts.entries()];

  const sorted = filtered.sort((a, b) => b[1] - a[1]);
  const entries = sorted.slice(0, limit).map(([value, count]) => ({ value, count }));

  return {
    entries,
    limitHit: sorted.length > limit,
    totalDistinct: counts.size,
    nullCount,
    validCount: column.values.length - nullCount,
  };
}
