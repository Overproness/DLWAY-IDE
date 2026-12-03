// The Node catalogue's "Sources: Read saved dataset/version" adapter (plan §8.5) — a trivial
// pass-through: resolves a pinned/latest dataset version and hands it downstream as a Dataset
// artifact, with no transformation and no engine dependency. This is the plain "start a pipeline
// from an existing dataset" building block that dataHub.applyRecipe/prepFlow.runGraph nodes chain
// from.

import { resolveDatasetVersion, type DatasetVersionPolicy } from "../assets/resolveDatasetVersion";
import { readDatasetAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ReadDatasetAdapterConfig {
  projectId: string;
  datasetId: string;
  policy: DatasetVersionPolicy;
}

export const readDatasetAdapter: OperationAdapter<ReadDatasetAdapterConfig> = {
  operationId: "dataHub.readDataset",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: ReadDatasetAdapterConfig): Promise<ValidateResult> {
    const parsed = readDatasetAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const resolved = await resolveDatasetVersion(config.projectId, config.datasetId, config.policy);
    if (!resolved.ok) {
      return { ok: false, issues: [{ severity: "error", message: resolved.message, portName: "output" }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ReadDatasetAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const resolved = await resolveDatasetVersion(config.projectId, config.datasetId, config.policy);
    if (!resolved.ok) {
      return { ok: false, outputs: {}, diagnostics: [], reason: resolved.message };
    }
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: config.datasetId,
      versionId: resolved.version.id,
      producedByOperationId: "dataHub.readDataset",
      completeness: "full",
    };
    return { ok: true, outputs: { output }, diagnostics: [] };
  },
};
