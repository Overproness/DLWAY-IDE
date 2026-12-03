// Run Pipeline: a step that runs another pipeline of the project — its PUBLISHED version — and waits for it. What the
// nested pipeline made can be handed on: name one of its steps and outputs as the result. Its parameters take the values
// given here (or their defaults), so one pipeline can be a reusable part of many.
//
// A nested run is an ordinary run of the other pipeline (it has its own history and details). This step runs inside the
// coordinator rather than as a job, so waiting for the nested run never holds one of the few job slots its own steps need.
// A pipeline can't run itself, directly or through others, and nesting stops at MAX_NESTING_DEPTH levels.

import { runPipelineAdapterConfigSchema } from "../schemas";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ParameterValue, PipelineRun, ValidateResult } from "../types";

export interface RunPipelineAdapterConfig {
  projectId: string;
  /** The pipeline (definition) to run. */
  pipelineId: string;
  /** Values for its parameters; one left out uses its default. */
  parameterValues?: Record<string, ParameterValue>;
  /** Which of its steps' outputs this step hands on, if any. */
  resultStepId?: string;
  resultPort?: string;
  /** The version to run. Left out, the newest published; set, that one, until the step is updated (lib/pipelines/components.ts). */
  linkedRevisionId?: string;
}

export const MAX_NESTING_DEPTH = 3;

interface NestedTrigger {
  kind: "nested";
  parentRunId: string;
  parentNodeId: string;
  parentName?: string;
  /** The pipelines above this run, outermost first — how a loop is noticed. */
  ancestors: string[];
}

export function nestedTriggerOf(run: Pick<PipelineRun, "triggerContext"> | undefined): NestedTrigger | null {
  const trigger = run?.triggerContext as Partial<NestedTrigger> | undefined;
  return trigger?.kind === "nested" && Array.isArray(trigger.ancestors) ? (trigger as NestedTrigger) : null;
}

export const runPipelineAdapter: OperationAdapter<RunPipelineAdapterConfig> = {
  operationId: "pipeline.run",
  operationVersion: 1,
  owningModule: "pipelines",
  inputPorts: [{ name: "after", kind: "Any", required: false }],
  outputPorts: [{ name: "result", kind: "Any", required: false }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: false,
  control: { role: "subrun" },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RunPipelineAdapterConfig): Promise<ValidateResult> {
    const parsed = runPipelineAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const { getDefinition, getRevision } = await import("../definitions/revisionStore");
    const child = await getDefinition(config.pipelineId);
    if (!child || child.projectId !== config.projectId) return { ok: false, issues: [{ severity: "error", message: `The pipeline "${config.pipelineId}" isn't in this project, pick another in the step's settings.` }] };
    if (!child.publishedRevisionId) return { ok: false, issues: [{ severity: "error", message: `"${child.name}" has no published version. Publish it first; a nested pipeline always runs a published version.` }] };
    const revision = await getRevision(config.linkedRevisionId ?? child.publishedRevisionId);
    if (!revision || revision.definitionId !== child.id) return { ok: false, issues: [{ severity: "error", message: config.linkedRevisionId ? `The version of "${child.name}" this step is linked to is missing, update the step to the newest version.` : `"${child.name}"'s published version is missing.` }] };

    // The values must fit the nested pipeline's parameters, and the result must be something it produces.
    const { resolveRunParameters } = await import("../parameters");
    const bound = resolveRunParameters(revision, config.parameterValues);
    if (!bound.ok) return { ok: false, issues: bound.issues.map((message) => ({ severity: "error" as const, message: `"${child.name}": ${message}` })) };
    if (config.resultStepId) {
      const node = revision.nodes.find((n) => n.id === config.resultStepId);
      const { portsOf } = await import("./registry");
      const ports = node ? (portsOf(node.operationId, node.config)?.outputs.map((p) => p.name) ?? []) : [];
      if (!node) return { ok: false, issues: [{ severity: "error", message: `"${child.name}" has no step "${config.resultStepId}", pick the result again.` }] };
      if (!config.resultPort || !ports.includes(config.resultPort)) return { ok: false, issues: [{ severity: "error", message: `Step "${config.resultStepId}" of "${child.name}" has no output "${config.resultPort ?? ""}".` }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RunPipelineAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const [{ getDefinition }, coordinator, runsStore] = await Promise.all([import("../definitions/revisionStore"), import("../runtime/coordinator"), import("../runs/store")]);

    const child = await getDefinition(config.pipelineId);
    if (!child || child.projectId !== config.projectId) return fail(`The pipeline "${config.pipelineId}" isn't in this project any more (it may have been deleted), pick another in the step's settings.`);
    if (!child.publishedRevisionId) return fail(`"${child.name}" has no published version. Publish it first; a nested pipeline always runs a published version.`);

    const parent = await getDefinition(ctx.definitionId);
    const ancestors = [...(nestedTriggerOf(await runsStore.getRun(ctx.runId))?.ancestors ?? []), ctx.definitionId];
    if (ancestors.includes(child.id)) return fail(`"${child.name}" is already running this pipeline, so it can't be run from here, a pipeline can't run itself, directly or through others.`);
    if (ancestors.length >= MAX_NESTING_DEPTH) return fail(`Pipelines can be nested at most ${MAX_NESTING_DEPTH} deep, and this one is already ${ancestors.length} deep.`);

    const started = await coordinator.startRun({
      projectId: config.projectId,
      revisionId: config.linkedRevisionId ?? child.publishedRevisionId,
      parameterValues: config.parameterValues,
      triggerContext: { kind: "nested", parentRunId: ctx.runId, parentNodeId: ctx.nodeId, parentName: parent?.name, ancestors } satisfies NestedTrigger,
    });
    if (!started.ok) return fail(`"${child.name}" could not start: ${started.issues.map((issue) => issue.message).join(" ")}`);

    // Cancelling this run cancels the nested one.
    const cancelNested = () => coordinator.cancelRun(started.runId);
    ctx.cancellationSignal?.addEventListener("abort", cancelNested);
    if (ctx.cancellationSignal?.aborted) cancelNested();
    let finished: PipelineRun;
    try {
      finished = await coordinator.awaitRunTerminal(started.runId);
    } finally {
      ctx.cancellationSignal?.removeEventListener("abort", cancelNested);
    }

    const label = `"${child.name}"`;
    const summary = finished.failureSummary ? `: ${finished.failureSummary}` : "";
    if (finished.status === "gated") {
      // The nested pipeline's own quality gate rejected: that carries up, so what depends on this step is withheld.
      const message = `${label} was gated${summary}`;
      return { ok: true, outputs: {}, diagnostics: [message], note: message, gate: { approved: false, message } };
    }
    if (finished.status !== "succeeded" && finished.status !== "succeeded_with_warnings") {
      return fail(`${label} ${finished.status.replace(/_/g, " ")}${summary}`);
    }

    const outputs: ExecuteResult["outputs"] = {};
    if (config.resultStepId && config.resultPort) {
      const ref = (await runsStore.getNodeRuns(finished.id)).find((n) => n.nodeId === config.resultStepId)?.outputsByPort?.[config.resultPort];
      if (!ref) return fail(`${label} finished, but step "${config.resultStepId}" produced no "${config.resultPort}" output (it may have been skipped).`);
      outputs.result = ref;
    }
    const note = `Ran ${label}: ${finished.status === "succeeded" ? "succeeded" : "succeeded with a warning"}${finished.status === "succeeded_with_warnings" ? summary : ""}.`;
    return { ok: true, outputs, diagnostics: [note], note, ...(finished.status === "succeeded_with_warnings" ? { warnings: [`${label} finished with a warning${summary}`] } : {}) };
  },
};
