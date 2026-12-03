// Runs that repeat one experiment with other seeds (M5, §4.3): their group, the mean of a metric over them with its 95% t-interval, and the mean curve with a band. A group of one has a value and
// no interval, and says so; a group of two has an interval, and says it is very wide.

import { mean, stdev } from "@/lib/stats/descriptive";
import { tInverse } from "@/lib/stats/distributions";
import type { RunRow } from "./index";

export interface GroupStat {
  n: number;
  mean: number;
  std: number | null;
  low: number | null;
  high: number | null;
  min: number;
  max: number;
  /** What to say beside it when it is small. */
  caution: string | null;
}

/** A figure that cannot go below 0 or above 1 (an accuracy, an AUC, an F1, a precision, a recall): its interval is cut at those, since a mean of 0.99 "plus or minus" 0.15 is not a claim about 1.14. */
export const isUnitMetric = (metric: string): boolean => /accuracy|auc|f1|precision|recall|score/i.test(metric) && !/loss/i.test(metric);

/** The mean of the values and the 95% interval of it: mean ± t(0.975, n - 1) · s / √n. With `unit`, cut at 0 and 1. */
export function groupStat(values: readonly number[], options: { unit?: boolean } = {}): GroupStat | null {
  const v = values.filter(Number.isFinite);
  const n = v.length;
  if (n === 0) return null;
  if (n === 1) return { n, mean: v[0], std: null, low: null, high: null, min: v[0], max: v[0], caution: "1 run: no interval" };
  const m = mean(v);
  const s = stdev(v);
  const half = -tInverse(0.025, n - 1) * (s / Math.sqrt(n));
  const low = options.unit ? Math.max(0, m - half) : m - half;
  const high = options.unit ? Math.min(1, m + half) : m + half;
  return { n, mean: m, std: s, low, high, min: Math.min(...v), max: Math.max(...v), caution: n === 2 ? "2 runs: very wide" : null };
}

export interface RunGroup {
  id: string;
  rows: RunRow[];
  /** The rows' shared name, design and data: what the group repeats. */
  name: string;
  seeds: (number | null)[];
}

/** The groups among some rows: runs with the same group id. A row with no group is not in one. */
export function groupsOf(rows: readonly RunRow[]): RunGroup[] {
  const byId = new Map<string, RunRow[]>();
  for (const row of rows) {
    if (!row.group || row.verifies) continue;
    const list = byId.get(row.group) ?? [];
    list.push(row);
    byId.set(row.group, list);
  }
  return [...byId].map(([id, members]) => ({ id, rows: members.sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0)), name: members[0].name, seeds: members.map((m) => m.seed).sort((a, b) => (a ?? 0) - (b ?? 0)) }));
}

/** A metric's value on each run of a group, with the seed of each, for the comparison. */
export function metricOfGroup(group: RunGroup, metric: string): { values: number[]; seeds: (number | null)[] } {
  const values: number[] = [];
  const seeds: (number | null)[] = [];
  for (const row of group.rows) {
    const value = row.metrics[metric];
    if (value === undefined) continue;
    values.push(value);
    seeds.push(row.seed);
  }
  return { values, seeds };
}

export interface CurvePoint {
  epoch: number;
  mean: number;
  low: number | null;
  high: number | null;
  n: number;
}

/** The mean curve of a group for a metric, with the 95% t-interval of the mean at each epoch (where at least two runs reached it). */
export function meanCurve(group: RunGroup, metric: string): CurvePoint[] {
  const byEpoch = new Map<number, number[]>();
  for (const row of group.rows) for (const point of row.history) if (typeof point[metric] === "number") byEpoch.set(point.epoch, [...(byEpoch.get(point.epoch) ?? []), point[metric]]);
  return [...byEpoch].sort((a, b) => a[0] - b[0]).map(([epoch, values]) => {
    const stat = groupStat(values, { unit: isUnitMetric(metric) })!;
    return { epoch, mean: stat.mean, low: stat.low, high: stat.high, n: stat.n };
  });
}

/** A fresh id for a group of repeats. */
export const newGroupId = () => `group-${Date.now().toString(36)}-${Math.floor(Math.random() * 1679616).toString(36)}`;

/** The seeds of a group of `count` runs that begins at `first`: consecutive, so the group can be paired with another that began at the same seed. */
export const seedsFor = (first: number, count: number): number[] => Array.from({ length: Math.max(1, Math.floor(count)) }, (_, i) => (first + i) % 0x7fffffff || 1);
