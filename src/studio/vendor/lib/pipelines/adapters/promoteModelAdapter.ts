// Promote a model: a quality gate has judged a challenger (against the current champion's evaluation, as a baseline); this step acts on the verdict. An approval makes the model the champion of a slot and
// retires the one before it. A rejection withholds this step (the gate's decision is its input), so the champion stays and the run ends "gated", and nothing built on the promotion (a deployment package, a
// scoring step) runs for a model that lost.

import { getAsset } from "@/lib/project-store";
import { promote } from "@/lib/ml/champion";
import { promoteModelAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface PromoteModelAdapterConfig {
  projectId: string;
  /** What the model is used for ("churn"): the champion is one per slot. */
  slot: string;
}

export const promoteModelAdapter: OperationAdapter<PromoteModelAdapterConfig> = {
  operationId: "ml.promoteModel",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: true },
    { name: "decision", kind: "Decision", required: true },
  ],
  outputPorts: [{ name: "model", kind: "ModelArtifact", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: false,
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: PromoteModelAdapterConfig): Promise<ValidateResult> {
    const parsed = promoteModelAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<PromoteModelAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const model = ctx.inputs.model?.assetId ? getAsset(ctx.inputs.model.assetId, config.projectId) : null;
    if (!model) return fail('The "model" input isn\'t connected to a step that produced a model.');
    const decision = ctx.inputs.decision?.assetId ? getAsset(ctx.inputs.decision.assetId, config.projectId) : null;
    if (!decision || decision.type !== "gateDecision") return fail('The "decision" input isn\'t connected to a quality gate.');
    const judged = decision.metadata?.modelAssetId as string | undefined;
    if (judged && judged !== model.id) return fail("The quality gate judged a different model than the one being promoted.");
    const approved = decision.metadata?.approved === true;
    let outcome;
    try {
      outcome = promote(config.projectId, model.id, config.slot.trim(), { approved, id: decision.id, summary: typeof decision.metadata?.summary === "string" ? decision.metadata.summary : undefined });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const output: ArtifactReference = { kind: "ModelArtifact", projectId: config.projectId, assetId: model.id, producedByOperationId: "ml.promoteModel", completeness: "full", label: approved ? "Champion" : "Challenger" };
    return { ok: true, outputs: { model: output }, diagnostics: [outcome.message], gate: { approved, message: outcome.message } };
  },
};
