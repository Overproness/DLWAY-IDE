// In a failure slice, against overall (M22 §3.5): how much each feature moves the model's answer, on average, for the slice's rows and for rows in general (mean |SHAP|).
// A feature that matters far more inside the slice is where the model is leaning there.

import { meanAbsShap, type ShapExplanation } from "./types";

export interface SliceFeature {
  feature: string;
  slice: number;
  overall: number;
  /** slice / overall; null when the feature moves nothing overall. */
  ratio: number | null;
}

/** Features by how much they matter inside the slice, largest first. */
export function compareSlice(slice: ShapExplanation, overall: ShapExplanation): SliceFeature[] {
  const all = new Map(meanAbsShap(overall).map((f) => [f.feature, f.impact]));
  return meanAbsShap(slice)
    .filter((f) => all.has(f.feature))
    .map((f) => ({ feature: f.feature, slice: f.impact, overall: all.get(f.feature)!, ratio: all.get(f.feature)! > 0 ? f.impact / all.get(f.feature)! : null }))
    .sort((a, b) => b.slice - a.slice);
}

/** The sentence about the feature whose weight in the slice differs most from overall, among the ones that matter; null when none differs by half again. */
export function sliceSentence(features: readonly SliceFeature[]): string | null {
  const top = features.slice(0, 5).filter((f) => f.ratio !== null);
  const most = [...top].sort((a, b) => Math.abs(Math.log(b.ratio! || 1e-9)) - Math.abs(Math.log(a.ratio! || 1e-9)))[0];
  if (!most || most.ratio === null || (most.ratio < 1.5 && most.ratio > 1 / 1.5)) return null;
  return most.ratio >= 1
    ? `In this slice, ${most.feature} matters ${most.ratio.toFixed(1)}× more than overall.`
    : `In this slice, ${most.feature} matters ${(1 / (most.ratio || 1e-9)).toFixed(1)}× less than overall.`;
}

/** Up to `count` rows spread over the list, so a large slice is explained in reasonable time. */
export function spread<T>(rows: readonly T[], count: number): T[] {
  if (rows.length <= count) return [...rows];
  const step = rows.length / count;
  return Array.from({ length: count }, (_, i) => rows[Math.floor(i * step)]);
}
