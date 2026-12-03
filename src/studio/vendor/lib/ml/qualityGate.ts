// Quality-gate evaluation: a list of typed conditions over one evaluation's metrics (and optionally
// a baseline evaluation's) that ends in approve / reject. Pure functions, so they are tested without
// a browser. Two rules are deliberate: a metric that is missing, NaN or not defined for the task
// FAILS its condition (never passes by default), and a baseline comparison is only made when the two
// evaluations are comparable — same task, same partition, same classes, same evaluated dataset version.

import type { ClassificationMetrics, RegressionMetrics } from "./metrics";

export type GateOperator = ">=" | ">" | "<=" | "<";

export interface GateCondition {
  /** A metric id from `metricOptions(kind)`, e.g. "accuracy" or "rmse". */
  metric: string;
  op: GateOperator;
  /** `against: "threshold"` — the metric must satisfy `op value`. `against: "baseline"` — the metric
   *  minus the baseline's same metric must satisfy `op value` (so `>= 0` means "no worse than the baseline"). */
  value: number;
  against: "threshold" | "baseline";
}

export interface MetricOption {
  id: string;
  label: string;
  /** Whether a bigger value is the better one — shown next to the choice so users pick a sensible operator. */
  better: "higher" | "lower";
  /** Whether the value is a 0–1 fraction that reads best as a percentage. */
  fraction: boolean;
}

export const CLASSIFICATION_METRIC_OPTIONS: MetricOption[] = [
  { id: "accuracy", label: "Accuracy", better: "higher", fraction: true },
  { id: "macroPrecision", label: "Macro precision", better: "higher", fraction: true },
  { id: "macroRecall", label: "Macro recall", better: "higher", fraction: true },
  { id: "macroF1", label: "Macro F1", better: "higher", fraction: true },
  { id: "weightedPrecision", label: "Weighted precision", better: "higher", fraction: true },
  { id: "weightedRecall", label: "Weighted recall", better: "higher", fraction: true },
  { id: "weightedF1", label: "Weighted F1", better: "higher", fraction: true },
];

export const REGRESSION_METRIC_OPTIONS: MetricOption[] = [
  { id: "mae", label: "MAE", better: "lower", fraction: false },
  { id: "mse", label: "MSE", better: "lower", fraction: false },
  { id: "rmse", label: "RMSE", better: "lower", fraction: false },
  { id: "r2", label: "R²", better: "higher", fraction: false },
];

export function metricOptions(kind: "classification" | "regression"): MetricOption[] {
  return kind === "classification" ? CLASSIFICATION_METRIC_OPTIONS : REGRESSION_METRIC_OPTIONS;
}

export function metricOptionFor(metric: string): MetricOption | undefined {
  return [...CLASSIFICATION_METRIC_OPTIONS, ...REGRESSION_METRIC_OPTIONS].find((o) => o.id === metric);
}

/** The value of one named metric, or null when the metric doesn't exist for this kind of evaluation
 *  or has no value (an undefined R², a NaN). */
export function metricValue(metrics: ClassificationMetrics | RegressionMetrics, metric: string): number | null {
  let value: number | null | undefined;
  if (metrics.kind === "classification") {
    switch (metric) {
      case "accuracy": value = metrics.accuracy; break;
      case "macroPrecision": value = metrics.macro.precision; break;
      case "macroRecall": value = metrics.macro.recall; break;
      case "macroF1": value = metrics.macro.f1; break;
      case "weightedPrecision": value = metrics.weighted.precision; break;
      case "weightedRecall": value = metrics.weighted.recall; break;
      case "weightedF1": value = metrics.weighted.f1; break;
      default: value = undefined;
    }
  } else {
    switch (metric) {
      case "mae": value = metrics.mae; break;
      case "mse": value = metrics.mse; break;
      case "rmse": value = metrics.rmse; break;
      case "r2": value = metrics.r2; break;
      default: value = undefined;
    }
  }
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function compare(actual: number, op: GateOperator, value: number): boolean {
  switch (op) {
    case ">=": return actual >= value;
    case ">": return actual > value;
    case "<=": return actual <= value;
    case "<": return actual < value;
  }
}

/** What identifies the cohort an evaluation was measured on. */
export interface EvaluationCohort {
  partition?: string;
  dataVersionId?: string;
  taskType?: string;
  /** Which output of a multi-output model was measured. */
  head?: string;
}

export interface GateInput {
  conditions: GateCondition[];
  metrics: ClassificationMetrics | RegressionMetrics;
  cohort?: EvaluationCohort;
  baseline?: { metrics: ClassificationMetrics | RegressionMetrics; cohort?: EvaluationCohort };
}

export interface ConditionResult {
  condition: GateCondition;
  passed: boolean;
  /** The measured metric (for a baseline condition, this run's value). */
  actual: number | null;
  baselineActual?: number | null;
  /** Why it failed, or a short note on what was compared; always set. */
  detail: string;
}

export interface GateOutcome {
  approved: boolean;
  results: ConditionResult[];
  /** One line saying why the gate rejected, or that every condition held. */
  summary: string;
}

/** Why two evaluations can't be compared, or null when they can. */
export function baselineIncompatibility(input: GateInput): string | null {
  const baseline = input.baseline;
  if (!baseline) return "no baseline evaluation is connected";
  if (baseline.metrics.kind !== input.metrics.kind) return `the baseline is a ${baseline.metrics.kind} evaluation and this one is ${input.metrics.kind}`;
  if (input.metrics.kind === "classification" && baseline.metrics.kind === "classification") {
    const mine = input.metrics.perClass.map((c) => c.label);
    const theirs = baseline.metrics.perClass.map((c) => c.label);
    if (mine.length !== theirs.length || mine.some((label, i) => label !== theirs[i])) return "the two evaluations use different classes";
  }
  const a = input.cohort;
  const b = baseline.cohort;
  if (a?.partition && b?.partition && a.partition !== b.partition) return `they were measured on different partitions (${a.partition} vs ${b.partition})`;
  if ((a?.head ?? null) !== (b?.head ?? null)) return `they measure different outputs of the model (${a?.head ?? "its only output"} vs ${b?.head ?? "its only output"})`;
  if (a?.dataVersionId && b?.dataVersionId && a.dataVersionId !== b.dataVersionId) return "they were measured on different dataset versions";
  if (input.metrics.total !== baseline.metrics.total) return `they scored different numbers of rows (${input.metrics.total} vs ${baseline.metrics.total})`;
  return null;
}

function formatValue(value: number, fraction: boolean): string {
  return fraction ? `${(value * 100).toFixed(1)}%` : value.toFixed(4);
}

export function evaluateGate(input: GateInput): GateOutcome {
  const incompatibility = input.conditions.some((c) => c.against === "baseline") ? baselineIncompatibility(input) : null;
  const results: ConditionResult[] = input.conditions.map((condition) => {
    const option = metricOptionFor(condition.metric);
    const label = option?.label ?? condition.metric;
    const fraction = option?.fraction ?? false;
    const actual = metricValue(input.metrics, condition.metric);
    if (actual === null) {
      return { condition, passed: false, actual: null, detail: `${label} has no value for this evaluation (missing, undefined or not a ${input.metrics.kind} metric).` };
    }
    if (condition.against === "baseline") {
      if (incompatibility) return { condition, passed: false, actual, detail: `${label} can't be compared with the baseline: ${incompatibility}.` };
      const baselineActual = metricValue(input.baseline!.metrics, condition.metric);
      if (baselineActual === null) return { condition, passed: false, actual, baselineActual, detail: `The baseline has no ${label} value.` };
      const delta = actual - baselineActual;
      const passed = compare(delta, condition.op, condition.value);
      const change = `${delta >= 0 ? "+" : ""}${formatValue(delta, fraction)}`;
      return {
        condition,
        passed,
        actual,
        baselineActual,
        detail: `${label} ${formatValue(actual, fraction)} vs baseline ${formatValue(baselineActual, fraction)} (${change}), needs ${condition.op} ${formatValue(condition.value, fraction)}${passed ? "" : ": not met"}.`,
      };
    }
    const passed = compare(actual, condition.op, condition.value);
    return { condition, passed, actual, detail: `${label} ${formatValue(actual, fraction)}, needs ${condition.op} ${formatValue(condition.value, fraction)}${passed ? "" : ": not met"}.` };
  });

  const failed = results.filter((r) => !r.passed);
  return {
    approved: failed.length === 0 && results.length > 0,
    results,
    summary:
      results.length === 0
        ? "The gate has no conditions."
        : failed.length === 0
          ? `All ${results.length} condition${results.length === 1 ? "" : "s"} met.`
          : `${failed.length} of ${results.length} condition${results.length === 1 ? "" : "s"} not met: ${failed[0].detail}`,
  };
}
