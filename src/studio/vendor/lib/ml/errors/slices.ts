// Failure slices: subgroups of the rows where the model's error is much higher than elsewhere ("tenure < 6 and contract = monthly: 41% wrong against 12%").
// Looking at many subgroups finds chance differences, so a slice only counts when it passes a test corrected for every subgroup looked at:
//
//   candidates  each value of a categorical column (the 50 most common), each numeric column cut at its quintiles, then pairs built from the 15 most
//               error-associated single slices (two different columns)
//   measure     the error rate in the slice (classification), or the mean absolute residual (regression), against the rows outside it
//   keep        support of at least max(30, 1% of the rows); a one-sided test that the slice errs more (Fisher's exact test, since a normal approximation
//               is far too generous in the tail a corrected test works in; Welch's t-test for residuals); Holm's correction over the whole candidate
//               space; adjusted p below 0.05
//
// Which pairs are tested depends on the data (the 15 singles that err most), and a pair built from two slices that already err by chance errs by chance
// too. So Holm's family is not "the pairs tested" but every pair that COULD have been built (any two single slices of different columns, which depends
// only on the features), the ones not tested counting as p = 1. That keeps the chance of any false slice at 5% or less on data where the errors have
// nothing to do with the columns (checked by a test that repeats it 100 times), at the price of needing stronger evidence on tables with many columns.
//   rank        lift × √support
//   de-duplicate a pair stays only when its error is higher than both of its single-column parents'
//
// A slice says WHERE the model errs, not why.

import { wilsonInterval } from "@/lib/stats/nonparametric";
import { hypergeometricPmf, tCdf } from "@/lib/stats/distributions";
import type { FeatureColumn } from "./types";

export interface SliceCondition {
  column: string;
  /** "equals": the column's value is `value` (compared as text). "range": low ≤ value < high, either end open (null). */
  kind: "equals" | "range";
  value?: string;
  low?: number | null;
  high?: number | null;
}

export interface FailureSlice {
  conditions: SliceCondition[];
  label: string;
  /** Rows in the slice. */
  support: number;
  /** Wrong rows in the slice (classification); null for regression. */
  errors: number | null;
  /** Error rate (classification) or mean absolute residual (regression) inside the slice. */
  rate: number;
  /** The same outside the slice. */
  restRate: number;
  /** The same over all rows. */
  overall: number;
  /** rate / overall. */
  lift: number;
  /** 95% interval of `rate`. */
  interval: [number, number];
  /** One-sided p that the slice errs more than the rest, before and after Holm's correction. */
  p: number;
  pAdjusted: number;
  /** lift × √support, the ranking. */
  score: number;
}

export interface SliceSearch {
  measure: "error-rate" | "mean-absolute-residual";
  rows: number;
  overall: number;
  /** How many subgroups were tested. */
  candidatesTested: number;
  /** The size of the family Holm's correction covers: every single slice and every pair of single slices that could have been tested. */
  familySize: number;
  slices: FailureSlice[];
  /** Set when the search ran on a sample: how many rows the evaluation had. */
  sampledFrom?: number;
}

export interface SliceOptions {
  /** Smallest slice, in rows; also at least `minShare` of all rows. Default 30. */
  minSupport?: number;
  minShare?: number;
  alpha?: number;
  /** Values of a categorical column considered. Default 50. */
  maxCategories?: number;
  /** Pieces a numeric column is cut into. Default 5. */
  bins?: number;
  /** Single slices combined into pairs. Default 15. */
  pairSeeds?: number;
  /** Slices returned. Default 10. */
  limit?: number;
}

export function formatNumber(x: number): string {
  return String(Number(x.toPrecision(3)));
}

export function describeCondition(c: SliceCondition): string {
  if (c.kind === "equals") return `${c.column} = ${c.value}`;
  const { low, high } = c;
  if (low == null && high != null) return `${c.column} < ${formatNumber(high)}`;
  if (low != null && high == null) return `${c.column} ≥ ${formatNumber(low)}`;
  return `${formatNumber(low as number)} ≤ ${c.column} < ${formatNumber(high as number)}`;
}

export function matchesCondition(c: SliceCondition, value: string | number | null): boolean {
  if (value === null || value === undefined) return false;
  if (c.kind === "equals") return String(value) === c.value;
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  return (c.low == null || value >= c.low) && (c.high == null || value < c.high);
}

/** The rows (indexes into the columns) a slice covers. */
export function rowsOfSlice(slice: Pick<FailureSlice, "conditions">, columns: readonly FeatureColumn[]): number[] {
  const byName = new Map(columns.map((c) => [c.name, c]));
  const parts = slice.conditions.map((cond) => ({ cond, column: byName.get(cond.column) }));
  if (parts.some((p) => !p.column)) return [];
  const n = parts[0].column?.values.length ?? 0;
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (parts.every((p) => matchesCondition(p.cond, (p.column as FeatureColumn).values[i]))) out.push(i);
  return out;
}

// ---- grouping ----------------------------------------------------------------------------------------------------------------------------

interface Grouping {
  column: string;
  conditions: SliceCondition[];
  /** Per row, the index of its group, or -1. */
  assign: Int32Array;
}

function quantileEdges(values: number[], bins: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const edges: number[] = [];
  for (let k = 1; k < bins; k++) {
    const at = (sorted.length - 1) * (k / bins);
    const lo = Math.floor(at);
    const edge = sorted[lo] + (sorted[Math.min(sorted.length - 1, lo + 1)] - sorted[lo]) * (at - lo);
    if (edges.length === 0 || edge > edges[edges.length - 1]) edges.push(edge);
  }
  return edges;
}

function groupColumn(column: FeatureColumn, rows: number, maxCategories: number, bins: number, floor: number): Grouping | null {
  const assign = new Int32Array(rows).fill(-1);
  const conditions: SliceCondition[] = [];
  const present = column.values.filter((v): v is string | number => v !== null && v !== undefined && !(typeof v === "number" && !Number.isFinite(v)));
  if (present.length === 0) return null;
  const distinct = new Set(present.map(String));
  const asCategories = column.kind === "categorical" || distinct.size <= 8;
  if (asCategories) {
    const counts = new Map<string, number>();
    for (const v of present) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
    const top = [...counts.entries()].filter(([, n]) => n >= floor).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, maxCategories);
    // No value common enough to test, or a single value (the slice would be every row): nothing to compare.
    if (top.length === 0 || counts.size === 1) return null;
    const index = new Map(top.map(([value], g) => [value, g]));
    top.forEach(([value]) => conditions.push({ column: column.name, kind: "equals", value }));
    column.values.forEach((v, i) => {
      if (v === null || v === undefined) return;
      assign[i] = index.get(String(v)) ?? -1;
    });
    return { column: column.name, conditions, assign };
  }
  const numbers = present.filter((v): v is number => typeof v === "number");
  if (numbers.length < floor * 2) return null;
  const edges = quantileEdges(numbers, bins);
  if (edges.length === 0) return null;
  for (let g = 0; g <= edges.length; g++) conditions.push({ column: column.name, kind: "range", low: g === 0 ? null : edges[g - 1], high: g === edges.length ? null : edges[g] });
  column.values.forEach((v, i) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return;
    let g = 0;
    while (g < edges.length && v >= edges[g]) g++;
    assign[i] = g;
  });
  return { column: column.name, conditions, assign };
}

// ---- statistics --------------------------------------------------------------------------------------------------------------------------

interface Tally {
  n: number;
  sum: number;
  sumSquares: number;
}

/** P(X ≥ k): the chance that a slice of n rows holds k or more of the K errors among N rows if the errors fell on rows at random (Fisher's exact test, one-sided). */
export function hypergeometricUpperTail(k: number, n: number, K: number, N: number): number {
  const high = Math.min(n, K);
  let total = 0;
  for (let i = Math.max(k, 0); i <= high; i++) {
    const term = hypergeometricPmf(i, n, K, N);
    total += term;
    // The terms past the mode only shrink; stop when they can no longer change the sum.
    if (i > (n * K) / N && term < total * 1e-16) break;
  }
  return Math.min(1, total);
}

function testExcess(measure: SliceSearch["measure"], slice: Tally, all: Tally): { p: number; rate: number; rest: number; interval: [number, number] } | null {
  const n1 = slice.n;
  const n2 = all.n - n1;
  if (n1 < 2 || n2 < 2) return null;
  const rate = slice.sum / n1;
  const rest = (all.sum - slice.sum) / n2;
  if (measure === "error-rate") return { p: hypergeometricUpperTail(slice.sum, n1, all.sum, all.n), rate, rest, interval: wilsonInterval(slice.sum, n1) };
  const v1 = (slice.sumSquares - (slice.sum * slice.sum) / n1) / (n1 - 1);
  const v2 = (all.sumSquares - slice.sumSquares - ((all.sum - slice.sum) ** 2) / n2) / (n2 - 1);
  const se = Math.sqrt(Math.max(0, v1) / n1 + Math.max(0, v2) / n2);
  if (!(se > 0)) return { p: rate > rest ? 0 : 1, rate, rest, interval: [rate, rate] };
  const t = (rate - rest) / se;
  const df = se ** 4 / ((Math.max(0, v1) / n1) ** 2 / (n1 - 1) + (Math.max(0, v2) / n2) ** 2 / (n2 - 1));
  const p = t > 0 ? tCdf(-t, df) : 1 - tCdf(t, df);
  const half = 1.96 * Math.sqrt(Math.max(0, v1) / n1);
  return { p, rate, rest, interval: [rate - half, rate + half] };
}

/** Holm's adjusted p-values for the `p` tested, in the family of `familySize` hypotheses of which the rest are taken as p = 1 (they come last in order, so
 *  they only widen the multiplier). */
export function holmAdjusted(p: readonly number[], familySize: number): number[] {
  const order = p.map((_, i) => i).sort((a, b) => p[a] - p[b]);
  const out = new Array<number>(p.length);
  let running = 0;
  order.forEach((index, rank) => {
    running = Math.max(running, (familySize - rank) * p[index]);
    out[index] = Math.min(1, running);
  });
  return out;
}

interface Candidate {
  conditions: SliceCondition[];
  tally: Tally;
  /** For a pair: the two single-column parents' rates. */
  parentRates?: [number, number];
  result: NonNullable<ReturnType<typeof testExcess>>;
}

/** Looks for subgroups that err significantly more than the rest. `errors` is 0/1 per row (classification) or the absolute residual (regression),
 *  parallel to the columns' values. */
export function findFailureSlices(errors: readonly number[], columns: readonly FeatureColumn[], measure: SliceSearch["measure"], options: SliceOptions = {}): SliceSearch {
  const rows = errors.length;
  const alpha = options.alpha ?? 0.05;
  const floor = Math.max(options.minSupport ?? 30, Math.ceil((options.minShare ?? 0.01) * rows));
  const limit = options.limit ?? 10;
  const all: Tally = { n: rows, sum: 0, sumSquares: 0 };
  for (const e of errors) {
    all.sum += e;
    all.sumSquares += e * e;
  }
  const overall = rows === 0 ? 0 : all.sum / rows;
  const empty: SliceSearch = { measure, rows, overall, candidatesTested: 0, familySize: 0, slices: [] };
  if (rows < floor * 2 || !(overall > 0)) return empty;

  const groupings: Grouping[] = [];
  for (const column of columns) {
    if (column.values.length !== rows) continue;
    const g = groupColumn(column, rows, options.maxCategories ?? 50, options.bins ?? 5, floor);
    if (g) groupings.push(g);
  }

  // One pass per column: how many rows, and how much error, in each of its groups.
  const singles: (Candidate & { grouping: number; group: number })[] = [];
  groupings.forEach((g, gi) => {
    const tallies = g.conditions.map((): Tally => ({ n: 0, sum: 0, sumSquares: 0 }));
    for (let i = 0; i < rows; i++) {
      const at = g.assign[i];
      if (at < 0) continue;
      const t = tallies[at];
      t.n++;
      t.sum += errors[i];
      t.sumSquares += errors[i] * errors[i];
    }
    tallies.forEach((tally, group) => {
      if (tally.n < floor || tally.n >= rows) return;
      const result = testExcess(measure, tally, all);
      if (result) singles.push({ conditions: [g.conditions[group]], tally, result, grouping: gi, group });
    });
  });

  // Pairs: from the single slices that err most (smallest p, among those that err more than the rest).
  const seeds = singles
    .filter((s) => s.result.rate > s.result.rest)
    .sort((a, b) => a.result.p - b.result.p || b.tally.n - a.tally.n)
    .slice(0, options.pairSeeds ?? 15);
  const members = seeds.map((s) => {
    const list: number[] = [];
    const assign = groupings[s.grouping].assign;
    for (let i = 0; i < rows; i++) if (assign[i] === s.group) list.push(i);
    return list;
  });
  const pairs: Candidate[] = [];
  for (let a = 0; a < seeds.length; a++) {
    for (let b = a + 1; b < seeds.length; b++) {
      if (seeds[a].grouping === seeds[b].grouping) continue;
      const other = groupings[seeds[b].grouping].assign;
      const tally: Tally = { n: 0, sum: 0, sumSquares: 0 };
      for (const i of members[a]) {
        if (other[i] !== seeds[b].group) continue;
        tally.n++;
        tally.sum += errors[i];
        tally.sumSquares += errors[i] * errors[i];
      }
      if (tally.n < floor || tally.n >= rows) continue;
      const result = testExcess(measure, tally, all);
      if (result) pairs.push({ conditions: [...seeds[a].conditions, ...seeds[b].conditions], tally, result, parentRates: [seeds[a].result.rate, seeds[b].result.rate] });
    }
  }

  // Holm's correction over the whole family: every single slice, and every pair of single slices from different columns (see the header).
  const tested: Candidate[] = [...singles, ...pairs];
  const perColumn = new Map<number, number>();
  for (const s of singles) perColumn.set(s.grouping, (perColumn.get(s.grouping) ?? 0) + 1);
  // Unordered pairs from different columns: (S² − Σ s_c²) / 2, S the singles and s_c those of column c.
  let sameColumn = 0;
  for (const count of perColumn.values()) sameColumn += count * count;
  const possiblePairs = (singles.length * singles.length - sameColumn) / 2;
  const familySize = Math.max(tested.length, singles.length + possiblePairs);
  const adjusted = holmAdjusted(tested.map((c) => c.result.p), familySize);
  const kept: FailureSlice[] = [];
  tested.forEach((c, i) => {
    if (!(adjusted[i] < alpha) || !(c.result.rate > c.result.rest)) return;
    // A pair earns its place only by beating both of its parents.
    if (c.parentRates && !(c.result.rate > c.parentRates[0] && c.result.rate > c.parentRates[1])) return;
    const lift = c.result.rate / overall;
    kept.push({
      conditions: c.conditions,
      label: c.conditions.map(describeCondition).join(" and "),
      support: c.tally.n,
      errors: measure === "error-rate" ? c.tally.sum : null,
      rate: c.result.rate,
      restRate: c.result.rest,
      overall,
      lift,
      interval: c.result.interval,
      p: c.result.p,
      pAdjusted: adjusted[i],
      score: lift * Math.sqrt(c.tally.n),
    });
  });
  kept.sort((a, b) => b.score - a.score || a.pAdjusted - b.pAdjusted || (a.label < b.label ? -1 : 1));
  return { measure, rows, overall, candidatesTested: tested.length, familySize, slices: kept.slice(0, limit) };
}
