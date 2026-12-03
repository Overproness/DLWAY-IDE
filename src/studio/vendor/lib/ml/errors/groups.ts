// Comparing how a model does for each group of one column: the opt-in fairness report of module plan M13 §3.4 (decision D6). Made only when the person picks a column; it says how
// the model's answers differ between the groups on these rows, with the rows behind each rate and its 95% interval, and it is not a verdict on whether the model is fair.
//
// For a two-class model it is `fairnessReport` (lib/ml/evaluation.ts: selection rate, true and false positive rates, precision, and the gaps between groups); for more classes, the
// accuracy of each group; for a regression, the mean absolute error of each group. A number column is cut into four groups of about the same size.

import { wilsonInterval } from "@/lib/stats/nonparametric";
import { fairnessReport, type FairnessReport } from "@/lib/ml/evaluation";
import { formatNumber } from "./slices";
import type { FeatureColumn, RowPredictions } from "./types";

export interface GroupRow {
  group: string;
  rows: number;
  /** Classification: share right, with its interval. */
  accuracy: number | null;
  accuracyInterval: [number, number] | null;
  /** Regression: mean absolute error. */
  meanAbsoluteError: number | null;
  /** A group of fewer rows than `minRows`: its rates are shown, but not used for the gaps. */
  small: boolean;
}

export interface GroupComparison {
  column: string;
  task: RowPredictions["task"];
  groups: GroupRow[];
  /** Two classes only: the report about `positiveClass`. Small groups are left out of it. */
  binary: (FairnessReport & { positiveClass: string }) | null;
  /** Largest difference in accuracy (classification) or mean absolute error (regression) between two groups that are not small. */
  gap: number | null;
  /** Rows with no value in the column. */
  missing: number;
}

const OTHER = "(other values)";

/** The group each row is in: the column's value, the top `maxGroups` values and "(other values)" for the rest, or a quarter of a number column. */
export function groupsOf(column: FeatureColumn, maxGroups = 12): (string | null)[] {
  if (column.kind === "numeric") {
    const present = (column.values as (number | null)[]).filter((v): v is number => v !== null).sort((a, b) => a - b);
    if (present.length === 0) return column.values.map(() => null);
    const cut = [0.25, 0.5, 0.75].map((q) => present[Math.min(present.length - 1, Math.floor(q * present.length))]);
    const edges = [...new Set(cut)];
    const label = (i: number) => {
      const low = i === 0 ? null : edges[i - 1];
      const high = i === edges.length ? null : edges[i];
      return low === null ? `< ${formatNumber(high!)}` : high === null ? `≥ ${formatNumber(low)}` : `${formatNumber(low)} to < ${formatNumber(high)}`;
    };
    return (column.values as (number | null)[]).map((v) => {
      if (v === null) return null;
      let i = 0;
      while (i < edges.length && v >= edges[i]) i++;
      return label(i);
    });
  }
  const counts = new Map<string, number>();
  for (const v of column.values) if (v !== null) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  const kept = new Set([...counts].sort((a, b) => b[1] - a[1]).slice(0, maxGroups).map(([value]) => value));
  return column.values.map((v) => (v === null ? null : kept.has(String(v)) ? String(v) : OTHER));
}

export function compareGroups(p: RowPredictions, column: FeatureColumn, options: { positiveIndex?: number; minRows?: number; maxGroups?: number } = {}): GroupComparison | null {
  if (column.values.length !== p.actual.length) return null;
  const minRows = options.minRows ?? 30;
  const group = groupsOf(column, options.maxGroups);
  const missing = group.filter((g) => g === null).length;
  const at = new Map<string, number[]>();
  group.forEach((g, i) => {
    if (g === null) return;
    const list = at.get(g) ?? [];
    list.push(i);
    at.set(g, list);
  });
  if (at.size < 2) return null;
  const classification = p.task === "classification";
  const rows: GroupRow[] = [...at].map(([name, indices]) => {
    if (classification) {
      const right = indices.filter((i) => p.actual[i] === p.predicted[i]).length;
      return { group: name, rows: indices.length, accuracy: right / indices.length, accuracyInterval: wilsonInterval(right, indices.length), meanAbsoluteError: null, small: indices.length < minRows };
    }
    const mae = indices.reduce((sum, i) => sum + Math.abs(p.predicted[i] - p.actual[i]), 0) / indices.length;
    return { group: name, rows: indices.length, accuracy: null, accuracyInterval: null, meanAbsoluteError: mae, small: indices.length < minRows };
  });
  rows.sort((a, b) => b.rows - a.rows);
  const big = rows.filter((r) => !r.small);
  const values = big.map((r) => (classification ? r.accuracy! : r.meanAbsoluteError!));
  const gap = values.length >= 2 ? Math.max(...values) - Math.min(...values) : null;

  let binary: GroupComparison["binary"] = null;
  if (classification && p.classes.length === 2) {
    const positive = options.positiveIndex ?? 1;
    const keep = group.map((g, i) => (g !== null && big.some((r) => r.group === g) ? i : -1)).filter((i) => i >= 0);
    if (new Set(keep.map((i) => group[i])).size >= 2) {
      const report = fairnessReport(
        keep.map((i) => group[i]!),
        keep.map((i) => p.actual[i] === positive),
        keep.map((i) => p.predicted[i] === positive),
      );
      binary = { ...report, positiveClass: p.classes[positive] };
    }
  }
  return { column: column.name, task: p.task, groups: rows, binary, gap, missing };
}
