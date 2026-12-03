// How good a table is, as a number people can watch: a score from 0 to 100 for each column and for the table, made of the shares of cells that are filled in, that keep the rules,
// and (for a column that must be unique) that are not repeats; how that score moves from run to run; and which runs or numbers stand out from the others (a dip in the row count).
// Pure functions, no engine: the same answers for a preview and for the whole table.

import type { ColumnProfile } from "../eda";
import type { CheckResult, ValidationOutcome } from "../../pipelines/data/validateRules";

export interface ColumnScore {
  column: string;
  /** 0–100. */
  score: number;
  completeness: number;
  /** The share of cells that keep the rules about this column (1 when there are none). */
  validity: number;
  /** For a column with a unique rule: the share that are not repeats (1 when there is no such rule). */
  uniqueness: number;
  /** The rules about this column that failed. */
  failed: string[];
}

export interface QualityScore {
  /** 0–100. */
  overall: number;
  columns: ColumnScore[];
  /** The failed rules about the whole table (a missing column, too few rows, old data, a row count out of line): each takes 10 points off the table's score. */
  tableChecksFailed: string[];
  rows: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const TABLE_KINDS = new Set<CheckResult["kind"]>(["min-rows", "volume", "freshness"]);

/** The table's score and each column's. An error costs as it breaks cells; a warning costs half; information costs nothing. */
export function qualityScore(profiles: readonly ColumnProfile[], outcome: ValidationOutcome | null = null): QualityScore {
  const rows = profiles[0]?.count ?? outcome?.rows ?? 0;
  const weight = { error: 1, warn: 0.5, info: 0 } as const;
  const columns: ColumnScore[] = profiles.map((p) => {
    const completeness = p.count === 0 ? 1 : clamp01(1 - p.missing / p.count);
    const about = (outcome?.checks ?? []).filter((c) => c.column === p.header && !c.passed && !TABLE_KINDS.has(c.kind) && c.kind !== "required-column");
    const unique = about.filter((c) => c.kind === "unique");
    const others = about.filter((c) => c.kind !== "unique");
    const broken = (list: CheckResult[]) => clamp01(list.reduce((s, c) => s + Math.min(c.violations, rows) * weight[c.severity], 0) / Math.max(1, rows));
    const validity = 1 - broken(others);
    const uniqueness = 1 - broken(unique);
    const score = Math.round(100 * ((completeness + validity + uniqueness) / 3) * 10) / 10;
    return { column: p.header, score, completeness, validity, uniqueness, failed: about.map((c) => c.name) };
  });
  const tableFailed = (outcome?.checks ?? []).filter((c) => !c.passed && c.severity !== "info" && (TABLE_KINDS.has(c.kind) || c.kind === "required-column"));
  const mean = columns.length === 0 ? 100 : columns.reduce((s, c) => s + c.score, 0) / columns.length;
  const penalty = tableFailed.reduce((s, c) => s + (c.severity === "error" ? 10 : 5), 0);
  return { overall: Math.round(Math.max(0, mean - penalty) * 10) / 10, columns, tableChecksFailed: tableFailed.map((c) => c.name), rows };
}

export interface ScorePoint {
  /** When the run ended (ms), or any increasing label. */
  at: number;
  score: number;
}

export interface QualityTrend {
  direction: "improving" | "steady" | "declining";
  /** Points gained (or lost) per run, by a straight line through the recent scores. */
  slope: number;
  latest: number;
  /** The latest score against the one before it. */
  change: number | null;
  best: number;
  worst: number;
  runs: number;
}

/** Where the score is heading over the last `window` runs: steady unless the line through them moves by at least `threshold` points a run. */
export function qualityTrend(history: readonly ScorePoint[], options: { window?: number; threshold?: number } = {}): QualityTrend | null {
  if (history.length === 0) return null;
  const sorted = [...history].sort((a, b) => a.at - b.at);
  const recent = sorted.slice(-(options.window ?? 10));
  const n = recent.length;
  let slope = 0;
  if (n >= 2) {
    const xs = recent.map((_, i) => i);
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = recent.reduce((a, p) => a + p.score, 0) / n;
    let sxy = 0;
    let sxx = 0;
    recent.forEach((p, i) => {
      sxy += (i - mx) * (p.score - my);
      sxx += (i - mx) ** 2;
    });
    slope = sxx === 0 ? 0 : sxy / sxx;
  }
  const threshold = options.threshold ?? 0.5;
  const scores = recent.map((p) => p.score);
  return {
    direction: slope >= threshold ? "improving" : slope <= -threshold ? "declining" : "steady",
    slope: Math.round(slope * 1000) / 1000,
    latest: recent[n - 1].score,
    change: n >= 2 ? Math.round((recent[n - 1].score - recent[n - 2].score) * 1000) / 1000 : null,
    best: Math.max(...scores),
    worst: Math.min(...scores),
    runs: n,
  };
}

export interface MetricAnomaly {
  index: number;
  value: number;
  /** The median of the runs before it (what was expected). */
  expected: number;
  kind: "dip" | "spike";
  /** How many robust standard deviations (1.4826 × the median absolute deviation) from the expected value. */
  score: number;
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The points of a series that stand out from the runs just before them: a row count that falls to half, a sudden spike. Each point is compared with the median of the previous `window`
 *  points, in units of their median absolute deviation (or, when they are all equal, 5% of the median). The first `minHistory` points are never flagged. */
export function detectMetricAnomalies(series: readonly number[], options: { window?: number; threshold?: number; minHistory?: number } = {}): MetricAnomaly[] {
  const window = options.window ?? 7;
  const threshold = options.threshold ?? 3.5;
  const minHistory = options.minHistory ?? 3;
  const out: MetricAnomaly[] = [];
  for (let i = minHistory; i < series.length; i++) {
    const before = series.slice(Math.max(0, i - window), i);
    const expected = median(before);
    const mad = median(before.map((v) => Math.abs(v - expected)));
    const spread = mad > 0 ? 1.4826 * mad : Math.max(Math.abs(expected) * 0.05, 1e-9);
    const score = (series[i] - expected) / spread;
    if (Math.abs(score) >= threshold) out.push({ index: i, value: series[i], expected, kind: score < 0 ? "dip" : "spike", score: Math.round(score * 100) / 100 });
  }
  return out;
}
