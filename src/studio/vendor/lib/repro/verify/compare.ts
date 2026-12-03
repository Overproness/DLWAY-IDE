// Comparing a run with the run that repeated it (M4, §5.3): the weights, the final metrics, the curve epoch by epoch and, when both kept them, the answers on the held-out rows.
// Pure: two capsules and a tolerance in, numbers out.

import type { Capsule, CapsuleEpoch } from "../capsule/schema";
import type { Tolerance } from "./tolerance";

export interface MetricComparison {
  name: string;
  original: number;
  repeated: number;
  difference: number;
  /** The difference as a share of the original, for a loss. */
  relative: number | null;
  tolerance: string;
  ok: boolean;
}

export interface CurveComparison {
  /** Epochs in each run. */
  original: number;
  repeated: number;
  compared: number;
  /** The first epoch where a number was outside tolerance; null when none was. */
  firstDivergence: number | null;
  maxLossDifference: number | null;
  maxAccuracyDifference: number | null;
  ok: boolean;
}

export interface Comparison {
  weights: "equal" | "different" | "unknown";
  metrics: MetricComparison[];
  curves: CurveComparison;
  predictions: { rows: number; agreement: number | null; ok: boolean } | null;
  /** Everything compared was within tolerance. */
  withinTolerance: boolean;
}

const isAccuracy = (key: string) => /accuracy/i.test(key);

function within(key: string, original: number, repeated: number, tolerance: Tolerance): { ok: boolean; difference: number; relative: number | null; rule: string } {
  const difference = Math.abs(original - repeated);
  if (isAccuracy(key)) return { ok: difference <= tolerance.accuracyAbs, difference, relative: null, rule: `within ${tolerance.accuracyAbs}` };
  const relative = original !== 0 ? difference / Math.abs(original) : difference === 0 ? 0 : null;
  const ok = difference <= tolerance.lossAbs || (relative !== null && relative <= tolerance.lossRel);
  const parts = [tolerance.lossAbs > 0 ? `within ${tolerance.lossAbs}` : null, tolerance.lossRel > 0 ? `within ${Math.round(tolerance.lossRel * 1000) / 10}%` : null].filter(Boolean);
  return { ok: ok || (tolerance.lossAbs === 0 && tolerance.lossRel === 0 && difference === 0), difference, relative, rule: parts.length ? parts.join(" or ") : "equal" };
}

function compareCurves(original: CapsuleEpoch[], repeated: CapsuleEpoch[], tolerance: Tolerance): CurveComparison {
  const compared = Math.min(original.length, repeated.length);
  let firstDivergence: number | null = null;
  let maxLoss: number | null = null;
  let maxAccuracy: number | null = null;
  for (let i = 0; i < compared; i++) {
    for (const key of ["loss", "valLoss", "accuracy", "valAccuracy"] as const) {
      const a = original[i][key];
      const b = repeated[i][key];
      if (a === undefined || b === undefined) continue;
      const result = within(key, a, b, tolerance);
      if (isAccuracy(key)) maxAccuracy = Math.max(maxAccuracy ?? 0, result.difference);
      else maxLoss = Math.max(maxLoss ?? 0, result.difference);
      if (!result.ok && firstDivergence === null) firstDivergence = original[i].epoch;
    }
  }
  return { original: original.length, repeated: repeated.length, compared, firstDivergence, maxLossDifference: maxLoss, maxAccuracyDifference: maxAccuracy, ok: firstDivergence === null && original.length === repeated.length };
}

export function compareCapsules(original: Capsule, repeated: Capsule, tolerance: Tolerance, predictions?: { rows: number; agreement: number } | null): Comparison {
  const a = original.artifacts.model?.weightsHash ?? null;
  const b = repeated.artifacts.model?.weightsHash ?? null;
  const weights: Comparison["weights"] = a && b ? (a === b ? "equal" : "different") : "unknown";

  const metrics: MetricComparison[] = [];
  for (const [key, value] of Object.entries(original.results.metrics)) {
    const other = repeated.results.metrics[key];
    if (other === undefined) continue;
    const result = within(key, value, other, tolerance);
    metrics.push({ name: key, original: value, repeated: other, difference: result.difference, relative: result.relative, tolerance: result.rule, ok: result.ok });
  }
  const curves = compareCurves(original.results.history, repeated.results.history, tolerance);
  const answers = predictions ? { rows: predictions.rows, agreement: predictions.agreement, ok: predictions.agreement >= tolerance.agreement } : null;
  const withinTolerance = metrics.length > 0 && metrics.every((m) => m.ok) && curves.ok && (answers?.ok ?? true);
  return { weights, metrics, curves, predictions: answers, withinTolerance };
}
