import { z } from "zod";
import "@/lib/pipelines/adapters";
import * as schemas from "@/lib/pipelines/schemas";
import { listOperationAdapters } from "@/lib/pipelines/adapters/registry";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { registerStudioCapability } from "./catalog";
import type { ExecuteResult, ArtifactReference } from "@/lib/pipelines/types";
import type { CapabilityContext, CapabilityResult } from "./types";
const studioDomain = (module: string) => module === "ml" ? "modelBuilder" : module === "deploy" ? "deployment" : module === "files" ? "code" : module === "control" ? "pipelines" : module;

const configNames: Record<string, keyof typeof schemas> = {
  "dataHub.readDataset": "readDatasetAdapterConfigSchema", "dataHub.applyRecipe": "recipeAdapterConfigSchema", "prepFlow.runGraph": "prepFlowGraphAdapterConfigSchema",
  "ml.readModel": "readModelAdapterConfigSchema", "ml.readFitted": "readFittedAdapterConfigSchema", "ml.splitDataset": "splitDatasetAdapterConfigSchema",
  "ml.trainModelGraph": "trainModelGraphAdapterConfigSchema", "ml.trainClassical": "trainClassicalAdapterConfigSchema", "ml.tuneClassical": "tuneClassicalAdapterConfigSchema", "ml.tuneNeural": "tuneNeuralAdapterConfigSchema",
  "ml.evaluateModel": "evaluateModelAdapterConfigSchema", "ml.batchPredict": "batchPredictAdapterConfigSchema", "ml.fitPreprocessing": "fitPreprocessingAdapterConfigSchema", "ml.applyPreprocessing": "applyPreprocessingAdapterConfigSchema",
  "ml.qualityGate": "qualityGateAdapterConfigSchema", "ml.promoteModel": "promoteModelAdapterConfigSchema", "ml.scoreEndpoint": "scoreEndpointAdapterConfigSchema",
  "ml.fineTuneModel": "fineTuneModelAdapterConfigSchema", "ml.trainHead": "trainHeadAdapterConfigSchema", "ml.exportFineTuneScript": "exportFineTuneScriptAdapterConfigSchema", "code.runScript": "runCodeAdapterConfigSchema",
  "report.refreshDashboard": "refreshDashboardAdapterConfigSchema", "data.validateDataset": "validateDatasetAdapterConfigSchema", "data.checkIntegrity": "checkIntegrityAdapterConfigSchema", "data.newRows": "newRowsAdapterConfigSchema", "data.runSql": "runSqlAdapterConfigSchema",
  "data.upsertRows": "upsertRowsAdapterConfigSchema", "data.replacePartitions": "replacePartitionsAdapterConfigSchema", "data.fetchUrl": "fetchUrlAdapterConfigSchema", "data.callApi": "callApiAdapterConfigSchema", "data.captureWebSocket": "captureWebSocketAdapterConfigSchema", "data.captureDevice": "captureDeviceAdapterConfigSchema", "data.processSignals": "processSignalsAdapterConfigSchema",
  "data.refreshKaggle": "refreshKaggleAdapterConfigSchema", "data.refreshHuggingFace": "refreshHuggingFaceAdapterConfigSchema", "data.refreshBucket": "refreshBucketAdapterConfigSchema", "data.refreshDrive": "refreshDriveAdapterConfigSchema", "data.refreshDatabase": "refreshDatabaseAdapterConfigSchema", "data.writeDatabase": "writeDatabaseAdapterConfigSchema",
  "deploy.buildPackage": "buildPackageAdapterConfigSchema", "deploy.publish": "publishAdapterConfigSchema", "files.saveToFolder": "saveFilesAdapterConfigSchema", "files.saveToBucket": "saveToBucketAdapterConfigSchema", "files.readFromFolder": "readFolderFileAdapterConfigSchema",
  "control.branch": "branchAdapterConfigSchema", "control.merge": "mergeAdapterConfigSchema", "control.stop": "stopAdapterConfigSchema", "control.wait": "waitAdapterConfigSchema", "control.loop": "loopAdapterConfigSchema",
  "pipeline.run": "runPipelineAdapterConfigSchema", "pipeline.setVariables": "setVariablesAdapterConfigSchema", "pipeline.variablesToTable": "variablesToTableAdapterConfigSchema",
};
export const artifactReferenceSchema = z.object({ kind: z.enum(["Dataset", "DatasetPartitions", "FittedPreprocessing", "ModelArtifact", "MetricSet", "ValidationReport", "PredictionDataset", "ReportSnapshot", "FileSet", "DeploymentPackage", "Decision"]), projectId: z.string(), assetId: z.string().optional(), versionId: z.string().optional(), contentHash: z.string().optional(), path: z.string().optional(), label: z.string().optional(), completeness: z.enum(["full", "sample", "unknown"]).optional(), producedByOperationId: z.string().optional() }).strict();

export async function executeOperation(operationId: string, input: Record<string, unknown>, ctx: CapabilityContext): Promise<CapabilityResult> {
  const adapter = listOperationAdapters().find(item => item.operationId === operationId);
  if (!adapter) throw new Error("Operation adapter is unavailable.");
  const config = { ...(input.config as Record<string, unknown>), projectId: ctx.projectId };
  const inputs = (input.inputs ?? {}) as Record<string, ArtifactReference>;
  for (const ref of Object.values(inputs)) if (ref.projectId !== ctx.projectId) throw new Error("Cross-project input requires a new approved workflow.");
  if (operationId === "ml.fitPreprocessing" && inputs.data?.kind !== "DatasetPartitions") throw new Error("Split the dataset before fitting learned preprocessing. Studio Agent fits training partitions only.");
  const validation = await adapter.validate(config, { connectedInputPorts: Object.keys(inputs) });
  if (!validation.ok) throw new Error(validation.issues.map(issue => issue.message).join("; "));
  const { useJobStore } = await import("@/lib/jobs/jobStore");
  const { registerPipelineStepJobHandler } = await import("@/lib/jobs/handlers/pipelineStep");
  const { awaitJob, cancelJobById } = await import("@/lib/jobs/enqueueAndAwait");
  registerPipelineStepJobHandler();
  // Persist the handle BEFORE enqueuing: recovery can reconcile this deterministic job id.
  const jobId = `studio-agent:${ctx.idempotencyKey}`;
  await ctx.recordJob(jobId, adapter.capabilities.cancellation);
  ctx.signal.throwIfAborted();
  const existing = useJobStore.getState().jobs[jobId];
  if (!existing) useJobStore.getState().enqueue({ id: jobId, projectId: ctx.projectId, kind: "pipelineStep", title: `Studio Agent · ${operationLabel(operationId)}`, input: { definitionId: ctx.runId, pipelineRunId: ctx.runId, nodeId: ctx.stepId, attemptId: ctx.idempotencyKey, projectId: ctx.projectId, operationId, operationVersion: adapter.operationVersion, config, inputs } });
  const abort = () => { if (adapter.capabilities.cancellation || useJobStore.getState().jobs[jobId]?.state === "queued") cancelJobById(jobId); };
  ctx.signal.addEventListener("abort", abort, { once: true });
  try {
    const job = await awaitJob(jobId);
    if (job.state !== "done") throw Object.assign(new Error(job.error?.message ?? `Operation ${job.state}.`), { transient: job.error?.transient === true && adapter.capabilities.retries });
    const result = job.resultRefs?.executeResult as ExecuteResult | undefined;
    if (!result?.ok) throw new Error("The operation did not return a successful execution receipt.");
    return { outputs: result.outputs, summary: result.note ?? `${operationLabel(operationId)} completed. ${result.diagnostics.join(" ")}`, artifacts: Object.values(result.outputs).filter(ref => ref.assetId || ref.path).map(ref => ({ label: ref.label ?? ref.kind, module: studioDomain(adapter.owningModule), assetId: ref.assetId, path: ref.path, versionId: ref.versionId, kind: ref.kind })) };
  } finally { ctx.signal.removeEventListener("abort", abort); }
}
let registered = false;
export function registerOperationCapabilities() {
  if (registered) return; registered = true;
  for (const adapter of listOperationAdapters()) {
    const id = adapter.operationId, name = configNames[id];
    const schema = name ? schemas[name] as z.ZodType : null;
    if (!schema) throw new Error(`Missing agent schema for operation ${id}.`);
    const external = ["deploy.publish", "data.writeDatabase", "files.saveToBucket", "ml.scoreEndpoint"].includes(id);
    const network = /fetchUrl|captureWebSocket|callApi|refreshKaggle|refreshHuggingFace|scoreEndpoint|deploy.publish/.test(id);
    registerStudioCapability({ id: `operation.${id}`, domain: studioDomain(adapter.owningModule), title: operationLabel(id),
      description: `${operationLabel(id)} using Studio's existing execution engine. Input ports: ${JSON.stringify(adapter.inputPorts)}. Outputs: ${JSON.stringify(adapter.outputPorts)}. Configuration projectId is injected by Studio.`,
      inputSchema: z.object({ config: schema, inputs: z.record(z.string(), artifactReferenceSchema).default({}) }).strict(),
      effects: id === "code.runScript" ? "code" : external ? "external" : adapter.sideEffects === "read-only" ? "read" : "execution",
      network: network ? "external" : id === "data.refreshDatabase" || id === "data.writeDatabase" || id === "files.saveToBucket" || id === "data.refreshBucket" || id === "data.refreshDrive" ? "configured" : "none",
      heavy: /train|tune|fineTune/.test(id), cancellable: adapter.capabilities.cancellation, retryable: adapter.capabilities.retries,
      available: () => adapter.control ? "This control-flow operation must run inside a saved pipeline." : null,
      destinations: input => { const config = input.config as Record<string, unknown>; return [config.url, ...(/refreshKaggle/.test(id) ? ["https://www.kaggle.com"] : /refreshHuggingFace/.test(id) ? ["https://huggingface.co"] : id === "data.refreshDrive" ? [config.provider === "microsoft" ? "https://graph.microsoft.com" : config.provider === "dropbox" ? "https://api.dropboxapi.com" : "https://www.googleapis.com"] : id === "deploy.publish" ? config.destination === "project-folder" ? [] : String(config.destination).startsWith("github") ? ["https://github.com"] : ["https://huggingface.co"] : [])].filter((value): value is string => typeof value === "string"); },
      execute: (input, ctx) => executeOperation(id, input, ctx),
    });
  }
}
