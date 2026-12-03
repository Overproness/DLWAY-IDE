// The rows' numeric input columns as a table of numbers, for grouping them by what they look like (failure clusters). A model's own internal view of a row (its penultimate
// layer) needs a probe that is not built; for a table of numbers the inputs themselves are what the model sees, so they stand in. Text columns are left out here (a
// category has no distance), and a missing value is replaced by its column's mean so that one gap does not drop a row.

import type { FeatureColumn } from "./types";

export interface FeatureMatrix {
  /** One row per evaluated row, one number per usable column. */
  matrix: number[][];
  /** The columns used, in order. */
  names: string[];
  /** Columns left out and why, for the line that says what was grouped on. */
  skipped: { name: string; reason: string }[];
}

/** Null when there is no numeric column to group on. A column that is constant, or all missing, carries nothing and is skipped. */
export function featureMatrix(features: readonly FeatureColumn[]): FeatureMatrix | null {
  const used: { name: string; values: number[] }[] = [];
  const skipped: FeatureMatrix["skipped"] = [];
  for (const f of features) {
    if (f.kind !== "numeric") {
      skipped.push({ name: f.name, reason: "not a number" });
      continue;
    }
    const finite = f.values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (finite.length === 0) {
      skipped.push({ name: f.name, reason: "no values" });
      continue;
    }
    const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
    if (finite.every((v) => v === finite[0])) {
      skipped.push({ name: f.name, reason: "the same value in every row" });
      continue;
    }
    used.push({ name: f.name, values: f.values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : mean)) });
  }
  if (used.length === 0) return null;
  const rows = used[0].values.length;
  return { matrix: Array.from({ length: rows }, (_, i) => used.map((u) => u.values[i])), names: used.map((u) => u.name), skipped };
}
