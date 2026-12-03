// Lightweight, dependency-free exploratory data analysis over a headers/rows
// table preview. Runs on the same in-memory sample already loaded for the
// table preview — no re-parsing, no worker round-trip.

import type { DataHubCell } from "./types";
import { sampleKurtosis, sampleSkewness } from "./profile/shape";

export type ColumnKind = "numeric" | "categorical" | "boolean" | "empty";

export interface NumericSummary {
  min: number;
  max: number;
  mean: number;
  median: number;
  std: number;
  /** How many values the figures above were worked out from (the profile's std is divided by this; a sample standard deviation divides by one less). */
  n?: number;
  /** How lopsided the values are (0 is symmetric, positive has a long tail of large values); null for fewer than 3 values or no spread. */
  skewness?: number | null;
  /** How heavy the tails are against a normal curve (0 is as heavy; positive is heavier); null for fewer than 4 values or no spread. */
  kurtosis?: number | null;
  histogram: { bucket: string; count: number }[];
}

export interface CategoricalSummary {
  topValues: { value: string; count: number }[];
  otherCount: number;
}

export interface ColumnProfile {
  header: string;
  kind: ColumnKind;
  count: number;
  missing: number;
  distinct: number;
  numeric?: NumericSummary;
  categorical?: CategoricalSummary;
}

const MISSING_VALUES = new Set(["", "null", "nan", "n/a", "na", "undefined", "-"]);

function isMissing(v: DataHubCell): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "number") return Number.isNaN(v);
  // A real boolean is a present value, not missing — falls through to MISSING_VALUES (a plain
  // string lookup) otherwise, which would throw calling .trim() on a non-string.
  if (typeof v === "boolean") return false;
  return MISSING_VALUES.has(v.trim().toLowerCase());
}

function toNumber(v: DataHubCell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // A real boolean isn't a number to average/histogram — same treatment as the "true"/"false"
  // *string* case already got below (falls through to the categorical/boolean-kind branch).
  if (v === null || typeof v === "boolean") return null;
  const trimmed = v.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function buildHistogram(values: number[], bins = 8): { bucket: string; count: number }[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ bucket: formatNum(min), count: values.length }];
  const width = (max - min) / bins;
  const counts = new Array(bins).fill(0);
  for (const v of values) {
    const idx = Math.min(bins - 1, Math.floor((v - min) / width));
    counts[idx]++;
  }
  return counts.map((count, i) => {
    const lo = min + i * width;
    const hi = min + (i + 1) * width;
    return { bucket: `${formatNum(lo)}-${formatNum(hi)}`, count };
  });
}

function formatNum(n: number): string {
  if (Math.abs(n) >= 1000) return n.toFixed(0);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

/** Profiles a single column. Samples at most `sampleSize` rows for speed on large previews. */
export function profileColumn(
  header: string,
  values: DataHubCell[],
  sampleSize = 2000,
): ColumnProfile {
  const sample = values.length > sampleSize ? values.slice(0, sampleSize) : values;
  const present = sample.filter((v) => !isMissing(v));
  const missing = sample.length - present.length;

  if (present.length === 0) {
    return { header, kind: "empty", count: sample.length, missing, distinct: 0 };
  }

  const numericValues = present.map(toNumber).filter((n): n is number => n !== null);
  const isNumeric = numericValues.length / present.length > 0.9;

  const distinctSet = new Set(present.map((v) => String(v).trim().toLowerCase()));

  if (isNumeric) {
    const sorted = [...numericValues].sort((a, b) => a - b);
    const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / sorted.length;
    return {
      header,
      kind: "numeric",
      count: sample.length,
      missing,
      distinct: distinctSet.size,
      numeric: {
        min: sorted[0],
        max: sorted[sorted.length - 1],
        mean,
        median: quantile(sorted, 0.5),
        std: Math.sqrt(variance),
        n: sorted.length,
        skewness: sampleSkewness(sorted),
        kurtosis: sampleKurtosis(sorted),
        histogram: buildHistogram(sorted),
      },
    };
  }

  const isBoolean = distinctSet.size <= 2 &&
    [...distinctSet].every((v) => ["true", "false", "yes", "no", "0", "1"].includes(v));

  const freq = new Map<string, number>();
  for (const v of present) {
    const key = String(v).trim() || "(empty)";
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  const sortedFreq = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  const topValues = sortedFreq.slice(0, 6).map(([value, count]) => ({ value, count }));
  const otherCount = sortedFreq.slice(6).reduce((a, [, c]) => a + c, 0);

  return {
    header,
    kind: isBoolean ? "boolean" : "categorical",
    count: sample.length,
    missing,
    distinct: distinctSet.size,
    categorical: { topValues, otherCount },
  };
}

export function profileTable(headers: string[], rows: DataHubCell[][], sampleSize = 2000): ColumnProfile[] {
  return headers.map((header, colIdx) => {
    // A ragged row (shorter than headers) yields undefined here — normalized to an explicit null
    // so isMissing/toNumber (which both understand null directly now) see a real missing value
    // instead of relying on the string "" coincidentally already being in MISSING_VALUES.
    const values = rows.map((row) => row[colIdx] ?? null);
    return profileColumn(header, values, sampleSize);
  });
}
