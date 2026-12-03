// A source node that hands a model already registered in the project (one a pipeline trained
// earlier, a fine-tuned one, or one imported from disk) to the steps downstream — so a pipeline can
// evaluate or predict with an existing model instead of retraining it every run. The model is read
// from browser storage by content hash, so the run never depends on an open project folder.

import { getAsset } from "@/lib/project-store";
import { isBrowserModelAsset } from "@/lib/ml/browserModels";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { readModelAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ReadModelAdapterConfig {
  projectId: string;
  modelAssetId: string;
}

async function checkModel(config: ReadModelAdapterConfig): Promise<{ ok: true; hash: string; name: string } | { ok: false; message: string }> {
  const asset = getAsset(config.modelAssetId, config.projectId);
  if (!asset || asset.type !== "modelArtifact") return { ok: false, message: `Model "${config.modelAssetId}" no longer exists in this project.` };
  if (!isBrowserModelAsset(asset)) {
    return { ok: false, message: `Model "${asset.name}" is saved on disk, not in browser storage, import it into the project first.` };
  }
  const hash = asset.metadata.hash as string;
  if (!(await loadModelArtifact(config.projectId, hash))) {
    return { ok: false, message: `The stored copy of model "${asset.name}" is missing or damaged, train or import it again.` };
  }
  return { ok: true, hash, name: asset.name };
}

export const readModelAdapter: OperationAdapter<ReadModelAdapterConfig> = {
  operationId: "ml.readModel",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [],
  outputPorts: [{ name: "model", kind: "ModelArtifact", required: true }],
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
    fitApplyModes: false,
  },

  async validate(config: ReadModelAdapterConfig): Promise<ValidateResult> {
    const parsed = readModelAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const checked = await checkModel(config);
    return checked.ok ? { ok: true, issues: [] } : { ok: false, issues: [{ severity: "error", message: checked.message }] };
  },

  async execute(ctx: ExecuteContext<ReadModelAdapterConfig>): Promise<ExecuteResult> {
    const checked = await checkModel(ctx.config);
    if (!checked.ok) return { ok: false, outputs: {}, diagnostics: [], reason: checked.message };
    const model: ArtifactReference = {
      kind: "ModelArtifact",
      projectId: ctx.config.projectId,
      assetId: ctx.config.modelAssetId,
      contentHash: checked.hash,
      producedByOperationId: "ml.readModel",
      completeness: "full",
    };
    return { ok: true, outputs: { model }, diagnostics: [`Using model "${checked.name}".`] };
  },
};
