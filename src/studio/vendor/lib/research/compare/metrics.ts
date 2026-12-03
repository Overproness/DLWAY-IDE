// A paper's number and ours on the same scale (M9, §4.2). A paper writes accuracy as 91.25 or 0.9125 or "error 8.75%"; ours is a fraction. This puts both on one scale and says every conversion it
// made, so a reader can see "paper: error 8.75% → accuracy 0.9125" rather than trust it. It never converts between things that are not the same (a top-1 error is not a top-5 accuracy).

export type Unit = "fraction" | "percent" | "count" | "value";
export type Direction = "higher" | "lower";

export interface ReportedMetric {
  /** The name as the paper writes it: "accuracy", "Top-1 error", "test error (%)", "RMSE". */
  name: string;
  value: number;
  unit: Unit;
}

export interface CanonicalMetric {
  /** One name for it: accuracy, top5_accuracy, f1, auc, rmse, mae, r2, loss, or the name lower-cased when nothing matches. */
  name: string;
  /** On the scale of ours: a fraction for accuracy-type metrics, the value for the rest. */
  value: number;
  direction: Direction;
  /** Each conversion made, in words. Empty when the number was already on this scale. */
  conversions: string[];
}

const ALIASES: [RegExp, string][] = [
  [/^(top[- ]?1[- ]?)?(acc|accuracy)$/i, "accuracy"],
  [/^top[- ]?1[- ]?(acc|accuracy)$/i, "accuracy"],
  [/^top[- ]?5[- ]?(acc|accuracy)$/i, "top5_accuracy"],
  [/^(top[- ]?1[- ]?)?(err|error)( rate)?$/i, "error"],
  [/^top[- ]?5[- ]?(err|error)( rate)?$/i, "top5_error"],
  [/^test (err|error)( rate)?$/i, "error"],
  [/^misclassification( rate)?$/i, "error"],
  [/^f[- ]?1([- ]?score)?$/i, "f1"],
  [/^macro[- ]?f[- ]?1$/i, "f1"],
  [/^(auc|roc[- ]?auc|auroc)$/i, "auc"],
  [/^r(\^?2|2| squared)$/i, "r2"],
  [/^(rmse|root mean squared error)$/i, "rmse"],
  [/^(mae|mean absolute error)$/i, "mae"],
  [/^(mse|mean squared error)$/i, "mse"],
  [/^(loss|test loss|cross[- ]?entropy)$/i, "loss"],
];

/** The metric's one name; the lower-cased name when none of the known ones fits. */
export function canonicalName(name: string): string {
  const clean = name.trim().replace(/\s*\(%\)\s*$/, "").replace(/\s+/g, " ");
  for (const [pattern, canonical] of ALIASES) if (pattern.test(clean)) return canonical;
  return clean.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

const HIGHER = new Set(["accuracy", "top5_accuracy", "f1", "auc", "r2", "precision", "recall"]);
export const directionOf = (canonical: string): Direction => (HIGHER.has(canonical) ? "higher" : "lower");

/** A paper's metric on the scale of ours. A percent becomes a fraction (for the metrics that are shares); an error becomes an accuracy (one minus it). */
export function toComparable(metric: ReportedMetric): CanonicalMetric {
  let name = canonicalName(metric.name);
  let value = metric.value;
  const conversions: string[] = [];
  const share = ["accuracy", "top5_accuracy", "error", "top5_error", "f1", "auc", "precision", "recall", "r2"].includes(name);
  // "91.25" written as a percent, or a value that cannot be a fraction: a share above 1.5 is a percent.
  if (share && (metric.unit === "percent" || (metric.unit === "value" && value > 1.5))) {
    value /= 100;
    conversions.push(`${metric.value}% → ${Number(value.toPrecision(6))}`);
  }
  if (name === "error" || name === "top5_error") {
    const to = name === "error" ? "accuracy" : "top5_accuracy";
    conversions.push(`${name.replace("_", "-")} ${Number(value.toPrecision(6))} → ${to} ${Number((1 - value).toPrecision(6))}`);
    value = 1 - value;
    name = to;
  }
  return { name, value, direction: directionOf(name), conversions };
}
