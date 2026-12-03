// What a classical model's run records as its figures. On its own so that a pipeline step can use it without loading the Builder's model keeping.

import type { ClassificationMetrics, RegressionMetrics } from "../metrics";

/** The figures of a classical model's scoring as a run's metrics: the train rows unprefixed, "val" and "test" with their prefix, as a network's are named. */
export function classicalRunMetrics(parts: readonly { partition: string; metrics: ClassificationMetrics | RegressionMetrics }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { partition, metrics } of parts) {
    const values = metrics.kind === "classification" ? { accuracy: metrics.accuracy, macroF1: metrics.macro.f1 } : { rmse: metrics.rmse, r2: metrics.r2 };
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "number" && Number.isFinite(value)) out[partition === "train" ? key : `${partition}${key[0].toUpperCase()}${key.slice(1)}`] = value;
    }
  }
  return out;
}
