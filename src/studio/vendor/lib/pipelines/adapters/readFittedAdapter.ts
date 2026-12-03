// A source node that hands preprocessing fitted earlier (by a Fit preprocessing step) to the steps
// downstream — how a separate scoring pipeline applies the exact preprocessing a model was trained with.

import { getAsset } from "@/lib/project-store";
import { isFittedPreprocessingAsset, loadFittedPreprocessing } from "@/lib/ml/fittedPreprocessing";
import { readFittedAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ReadFittedAdapterConfig {
  projectId: string;
  fittedAssetId: string;
}

async function check(config: ReadFittedAdapterConfig): Promise<{ ok: true; hash: string; name: string; steps: number; rows: number } | { ok: false; message: string }> {
  const asset = getAsset(config.fittedAssetId, config.projectId);
  if (!asset || asset.type !== "fittedPreprocessing") return { ok: false, message: `Fitted preprocessing "${config.fittedAssetId}" no longer exists in this project.` };
  if (!isFittedPreprocessingAsset(asset)) return { ok: false, message: `Fitted preprocessing "${asset.name}" has no stored copy, fit it again.` };
  const file = await loadFittedPreprocessing(config.projectId, asset.metadata.hash as string);
  if (!file) return { ok: false, message: `The stored copy of "${asset.name}" is missing or damaged, fit it again.` };
  return { ok: true, hash: asset.metadata.hash as string, name: asset.name, steps: file.pipeline.steps.filter((s) => s.enabled).length, rows: file.fit.rowsFitted };
}

export const readFittedAdapter: OperationAdapter<ReadFittedAdapterConfig> = {
  operationId: "ml.readFitted",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [],
  outputPorts: [{ name: "fitted", kind: "FittedPreprocessing", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  usesEngine: false,
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: true,
    samplePreview: false,
    deterministicCaching: true,
    fitApplyModes: true,
  },

  async validate(config: ReadFittedAdapterConfig): Promise<ValidateResult> {
    const parsed = readFittedAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const checked = await check(config);
    return checked.ok ? { ok: true, issues: [] } : { ok: false, issues: [{ severity: "error", message: checked.message }] };
  },

  async execute(ctx: ExecuteContext<ReadFittedAdapterConfig>): Promise<ExecuteResult> {
    const checked = await check(ctx.config);
    if (!checked.ok) return { ok: false, outputs: {}, diagnostics: [], reason: checked.message };
    const fitted: ArtifactReference = {
      kind: "FittedPreprocessing",
      projectId: ctx.config.projectId,
      assetId: ctx.config.fittedAssetId,
      contentHash: checked.hash,
      producedByOperationId: "ml.readFitted",
      completeness: "full",
      label: `${checked.steps} step${checked.steps === 1 ? "" : "s"} · fitted on ${checked.rows} train row${checked.rows === 1 ? "" : "s"}`,
    };
    return { ok: true, outputs: { fitted }, diagnostics: [`Using fitted preprocessing "${checked.name}".`] };
  },
};
