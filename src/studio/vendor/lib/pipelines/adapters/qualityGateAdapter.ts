// A quality gate: checks an evaluation's metrics against typed conditions (and, optionally, a
// baseline evaluation) and records an approve / reject decision. A rejection is not a failure —
// the step succeeds, its decision is stored, and whatever depends on its "decision" output (a
// deployment package, say) is withheld while the run ends "gated". A missing or NaN metric fails its
// condition; a baseline comparison is only made between comparable evaluations.

import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import type { ClassificationMetrics, RegressionMetrics } from "@/lib/ml/metrics";
import { evaluateGate, type EvaluationCohort, type GateCondition } from "@/lib/ml/qualityGate";
import { qualityGateAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateIssue, ValidateResult } from "../types";

export interface QualityGateAdapterConfig {
  projectId: string;
  conditions: GateCondition[];
}

export interface LoadedEvaluation {
  asset: ProjectAsset;
  metrics: ClassificationMetrics | RegressionMetrics;
  cohort: EvaluationCohort;
}

export function loadEvaluation(projectId: string, ref: ArtifactReference | undefined, label: string): { ok: true; value: LoadedEvaluation } | { ok: false; message: string } {
  const asset = ref?.assetId ? getAsset(ref.assetId, projectId) : null;
  if (!asset) return { ok: false, message: `The "${label}" input isn't connected to a step that produced metrics.` };
  const metrics = asset.metadata?.metrics as ClassificationMetrics | RegressionMetrics | undefined;
  if (!metrics || (metrics.kind !== "classification" && metrics.kind !== "regression")) {
    return { ok: false, message: `"${asset.name}" has no metrics to check.` };
  }
  return {
    ok: true,
    value: {
      asset,
      metrics,
      cohort: {
        partition: asset.metadata?.partition as string | undefined,
        dataVersionId: asset.metadata?.dataVersionId as string | undefined,
        taskType: asset.metadata?.taskType as string | undefined,
        head: asset.metadata?.head as string | undefined,
      },
    },
  };
}

export const qualityGateAdapter: OperationAdapter<QualityGateAdapterConfig> = {
  operationId: "ml.qualityGate",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [
    { name: "metrics", kind: "MetricSet", required: true },
    { name: "baseline", kind: "MetricSet", required: false },
  ],
  outputPorts: [{ name: "decision", kind: "Decision", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: false,
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: true,
    fitApplyModes: false,
  },

  async validate(config: QualityGateAdapterConfig, context): Promise<ValidateResult> {
    const parsed = qualityGateAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const issues: ValidateIssue[] = [];
    if (context && parsed.data.conditions.some((c) => c.against === "baseline") && !context.connectedInputPorts.includes("baseline")) {
      issues.push({ severity: "error", message: "A condition compares with a baseline, but no baseline evaluation is connected.", portName: "baseline" });
    }
    return { ok: issues.length === 0, issues };
  },

  async execute(ctx: ExecuteContext<QualityGateAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });

    const subject = loadEvaluation(config.projectId, ctx.inputs.metrics, "metrics");
    if (!subject.ok) return fail(subject.message);
    let baseline: LoadedEvaluation | undefined;
    if (ctx.inputs.baseline) {
      const loaded = loadEvaluation(config.projectId, ctx.inputs.baseline, "baseline");
      if (!loaded.ok) return fail(loaded.message);
      baseline = loaded.value;
    }

    const outcome = evaluateGate({
      conditions: config.conditions,
      metrics: subject.value.metrics,
      cohort: subject.value.cohort,
      baseline: baseline ? { metrics: baseline.metrics, cohort: baseline.cohort } : undefined,
    });

    const modelAssetId = subject.value.asset.metadata?.modelAssetId as string | undefined;
    const modelName = modelAssetId ? getAsset(modelAssetId, config.projectId)?.name : undefined;
    const inputAssetIds = [subject.value.asset.id, baseline?.asset.id, modelAssetId].filter((id): id is string => !!id && !!getAsset(id, config.projectId));
    const decision = upsertStepAsset(
      {
        type: "gateDecision",
        name: `${modelName ?? subject.value.asset.name}, quality gate ${outcome.approved ? "approved" : "rejected"}`,
        status: "ready",
        module: "modelBuilder",
        inputs: inputAssetIds,
        metadata: {
          source: "pipeline",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          approved: outcome.approved,
          summary: outcome.summary,
          results: outcome.results,
          metricsAssetId: subject.value.asset.id,
          baselineAssetId: baseline?.asset.id,
          modelAssetId,
          partition: subject.value.cohort.partition,
          decidedAt: Date.now(),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    if (!decision) return fail("The decision could not be registered in the project.");

    const output: ArtifactReference = {
      kind: "Decision",
      projectId: config.projectId,
      assetId: decision.id,
      producedByOperationId: "ml.qualityGate",
      completeness: "full",
      label: outcome.approved ? "Approved" : "Rejected",
    };
    return {
      ok: true,
      outputs: { decision: output },
      diagnostics: [`Quality gate ${outcome.approved ? "approved" : "rejected"}: ${outcome.summary}`],
      gate: { approved: outcome.approved, message: outcome.summary },
    };
  },
};
