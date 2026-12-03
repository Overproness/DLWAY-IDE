// Reading finished runs side by side (plan §4.3, "repeat an ML experiment"): what each run was given
// (its parameter values) and what it produced (evaluation metrics, a model's final training numbers, a
// quality gate's verdict). Everything comes from records the run already left — nothing is recomputed.

import { getAsset } from "@/lib/project-store";
import type { ClassificationMetrics, RegressionMetrics } from "@/lib/ml/metrics";
import { getRevision } from "../definitions/revisionStore";
import { operationLabel } from "../operations/operationInfo";
import { getNodeRuns } from "./store";
import type { ArtifactReference, NodeRun, ParameterValue, PipelineRun, PipelineRunStatus } from "../types";

export interface RunSummary {
  runId: string;
  at: number;
  status: PipelineRunStatus;
  /** The values the run used for each parameter. */
  parameters: Record<string, ParameterValue>;
  /** Numbers the run produced, by "Step · metric". */
  metrics: Record<string, number>;
  /** A quality gate's verdict, by step name. */
  gates: Record<string, "approved" | "rejected">;
}

/** Whether a bigger value of a metric is the better one — by what the metric measures. Unknown → no opinion. */
export function betterDirection(metricName: string): "higher" | "lower" | null {
  // The metric's own name is what follows the step: "Evaluate Model · macro F1" -> "macro f1".
  const metric = (metricName.split(" · ").pop() ?? metricName).toLowerCase();
  if (/(^|\s)(loss|rmse|mae|mse)$/.test(metric)) return "lower";
  if (/(^|\s)(accuracy|f1|r²|r2)$/.test(metric)) return "higher";
  return null;
}

interface StepInfo {
  id: string;
  operationId: string;
}

/** A name for each step that tells steps of the same kind apart: "Evaluate Model", or "Evaluate Model (eval2)" when there are several. */
function stepLabels(steps: StepInfo[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(s.operationId, (counts.get(s.operationId) ?? 0) + 1);
  return new Map(steps.map((s) => [s.id, (counts.get(s.operationId) ?? 0) > 1 ? `${operationLabel(s.operationId)} (${s.id})` : operationLabel(s.operationId)]));
}

function outputsOf(nodeRun: NodeRun): ArtifactReference[] {
  return nodeRun.outputsByPort ? Object.values(nodeRun.outputsByPort) : nodeRun.outputCommitRefs;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** One run's parameters and headline results, from the records it left. */
export function summarizeRun(
  projectId: string,
  run: PipelineRun,
  nodeRuns: NodeRun[],
  steps: StepInfo[],
  assetOf: (id: string, projectId: string) => { metadata?: Record<string, unknown> } | null = getAsset,
): RunSummary {
  const labels = stepLabels(steps);
  const metrics: Record<string, number> = {};
  const gates: Record<string, "approved" | "rejected"> = {};
  const nameOf = (nodeId: string) => labels.get(nodeId) ?? nodeId;

  for (const nodeRun of nodeRuns) {
    if (nodeRun.status !== "succeeded" && nodeRun.status !== "cached") continue;
    for (const ref of outputsOf(nodeRun)) {
      const metadata = ref.assetId ? assetOf(ref.assetId, projectId)?.metadata : undefined;
      if (!metadata) continue;
      const step = nameOf(nodeRun.nodeId);

      if (ref.kind === "MetricSet") {
        const m = metadata.metrics as ClassificationMetrics | RegressionMetrics | undefined;
        if (m?.kind === "classification") {
          if (isNumber(m.accuracy)) metrics[`${step} · accuracy`] = m.accuracy;
          if (isNumber(m.macro?.f1)) metrics[`${step} · macro F1`] = m.macro.f1;
        } else if (m?.kind === "regression") {
          if (isNumber(m.rmse)) metrics[`${step} · RMSE`] = m.rmse;
          if (isNumber(m.mae)) metrics[`${step} · MAE`] = m.mae;
          if (isNumber(m.r2)) metrics[`${step} · R²`] = m.r2;
        }
      } else if (ref.kind === "ModelArtifact") {
        const final = metadata.metrics as { loss?: unknown; accuracy?: unknown } | undefined;
        if (isNumber(final?.loss)) metrics[`${step} · training loss`] = final.loss;
        if (isNumber(final?.accuracy)) metrics[`${step} · training accuracy`] = final.accuracy;
      } else if (ref.kind === "Decision" && typeof metadata.approved === "boolean") {
        gates[step] = metadata.approved ? "approved" : "rejected";
      }
    }
  }

  return { runId: run.id, at: run.createdAt, status: run.status, parameters: { ...(run.parameterValues as Record<string, ParameterValue>) }, metrics, gates };
}

/** Summaries of several runs of one pipeline, oldest first. */
export async function loadRunSummaries(projectId: string, runs: PipelineRun[]): Promise<RunSummary[]> {
  const revisions = new Map<string, Awaited<ReturnType<typeof getRevision>>>();
  const out: RunSummary[] = [];
  for (const run of [...runs].sort((a, b) => a.createdAt - b.createdAt)) {
    if (!revisions.has(run.revisionId)) revisions.set(run.revisionId, await getRevision(run.revisionId));
    const steps = (revisions.get(run.revisionId)?.nodes ?? []).map((n) => ({ id: n.id, operationId: n.operationId }));
    out.push(summarizeRun(projectId, run, await getNodeRuns(run.id), steps));
  }
  return out;
}

export interface ComparisonTable {
  parameterNames: string[];
  metricNames: string[];
  gateNames: string[];
  rows: RunSummary[];
  /** For each metric, the run ids holding its best value (empty when the metric has no clear direction or is the same everywhere). */
  best: Record<string, Set<string>>;
}

/** Lines several runs up: every parameter and metric any of them has becomes a column. */
export function buildComparison(summaries: RunSummary[]): ComparisonTable {
  const union = (pick: (s: RunSummary) => string[]) => [...new Set(summaries.flatMap(pick))].sort();
  const metricNames = union((s) => Object.keys(s.metrics));

  const best: Record<string, Set<string>> = {};
  for (const name of metricNames) {
    const direction = betterDirection(name);
    const have = summaries.filter((s) => name in s.metrics);
    if (!direction || have.length < 2) continue;
    const values = have.map((s) => s.metrics[name]);
    const target = direction === "higher" ? Math.max(...values) : Math.min(...values);
    if (values.every((v) => v === target)) continue; // the same everywhere: nothing to single out
    best[name] = new Set(have.filter((s) => s.metrics[name] === target).map((s) => s.runId));
  }

  return {
    parameterNames: union((s) => Object.keys(s.parameters)),
    metricNames,
    gateNames: union((s) => Object.keys(s.gates)),
    rows: summaries,
    best,
  };
}
