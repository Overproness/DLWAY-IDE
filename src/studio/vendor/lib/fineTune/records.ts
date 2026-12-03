// What a fine-tune leaves in the project, in one shape whoever ran it: a `trainingRun` asset that says
// what was tuned from what, on which rows and with what result, and — when there is one — the tuned
// model, registered as a new `modelArtifact` that records where it came from. The base model is never
// changed. A pipeline's Fine-tune step adds its provenance fields to the same metadata.

import { getActiveProject, getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { registerBrowserModel } from "@/lib/ml/browserModels";
import { track } from "@/lib/analytics/track";
import type { ProjectModelFacts } from "./model";
import type { PreparedRows } from "./rows";
import type { FineTuneOutcome, FineTuneSettings } from "./run";

export interface FineTuneRecordInput {
  base: { assetId?: string | null; name: string };
  datasetAssetId?: string | null;
  recipeAssetId?: string | null;
  facts: ProjectModelFacts;
  rows: PreparedRows;
  settings: FineTuneSettings;
  outputName: string;
  outcome: FineTuneOutcome;
}

const known = (id: string | null | undefined, projectId: string): id is string => !!id && !!getAsset(id, projectId);

/** The settings that are hyperparameters, as the record keeps them (early stopping is kept beside them). */
export function hyperparamsOf(settings: FineTuneSettings) {
  return { epochs: settings.epochs, batchSize: settings.batchSize, learningRate: settings.learningRate, trainableLayers: settings.trainableLayers };
}

export function fineTuneRunMetadata(input: FineTuneRecordInput): Record<string, unknown> {
  const { outcome, rows, facts, settings } = input;
  const last = outcome.epochs[outcome.epochs.length - 1];
  return {
    engine: "tfjs",
    kind: "fineTune",
    method: "continue",
    baseModelAssetId: input.base.assetId ?? undefined,
    baseModelName: input.base.name,
    recipeAssetId: input.recipeAssetId ?? undefined,
    hyperparams: hyperparamsOf(settings),
    earlyStopping: { patience: settings.earlyStopPatience },
    targetColumns: facts.heads.map((head) => head.targetColumn),
    epochsCompleted: last?.epoch ?? 0,
    bestEpoch: outcome.result?.bestEpoch || undefined,
    stoppedByUser: outcome.stopped || undefined,
    metrics: last,
    history: outcome.epochs,
    evaluation: outcome.result ? { base: outcome.result.base, tuned: outcome.result.tuned, baseConfusion: outcome.result.baseConfusion, tunedConfusion: outcome.result.tunedConfusion, classNames: facts.heads[0]?.classNames } : undefined,
    rows: { train: rows.train.length, val: rows.val.length, split: rows.split, droppedMissingTarget: rows.droppedMissingTarget, droppedUnseenLabel: rows.droppedUnseenLabel, leftOut: rows.leftOut },
    outputName: input.outputName,
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}

export function tunedModelMetadata(input: FineTuneRecordInput): Record<string, unknown> {
  const { facts, outcome } = input;
  const first = facts.heads[0];
  return {
    source: "fineTune",
    targetColumn: first?.targetColumn,
    taskType: facts.multi ? (first?.regression ? "regression" : "classification") : first?.regression ? "regression" : "classification",
    ...(facts.multi ? { heads: facts.heads.map((head) => ({ name: head.name, targetColumn: head.targetColumn, taskType: head.regression ? "regression" : "classification" })) } : {}),
    epochs: outcome.epochs[outcome.epochs.length - 1]?.epoch,
    bestEpoch: outcome.result?.bestEpoch || undefined,
    metrics: outcome.result?.tuned ?? undefined,
    fineTunedFrom: input.base.assetId ?? undefined,
    baseModel: input.base.name,
  };
}

export interface RecordedFineTune {
  trainingRun: ProjectAsset | null;
  model: ProjectAsset | null;
}

/** Records a finished, stopped or failed run. A run stopped before any model existed leaves nothing. */
export async function recordFineTune(input: FineTuneRecordInput, projectId = getActiveProject()?.id): Promise<RecordedFineTune> {
  if (!projectId || (input.outcome.stopped && !input.outcome.artifact)) return { trainingRun: null, model: null };
  const { outcome } = input;
  const inputs = [input.base.assetId, input.datasetAssetId, input.recipeAssetId].filter((id): id is string => known(id, projectId));
  const trainingRun = upsertAsset(
    {
      type: "trainingRun",
      name: `${input.outputName}, fine-tuning`,
      status: outcome.error ? "failed" : "ready",
      module: "fineTune",
      inputs,
      metadata: fineTuneRunMetadata(input),
    },
    projectId,
  );
  if (!outcome.artifact || !trainingRun) return { trainingRun, model: null };
  const registered = await registerBrowserModel(projectId, outcome.artifact, {
    module: "fineTune",
    inputs: [trainingRun.id, ...inputs.filter((id) => id === input.base.assetId)],
    metadata: tunedModelMetadata(input),
  });
  const model = registered?.asset ?? null;
  if (model) track("model_trained", { kind: "fine-tune" });
  // The run knows which model it made, so a list of runs can open it. (Registering the model has
  // already added it to the run's outputs; start from the run as it is now, not as it was.)
  const current = getAsset(trainingRun.id, projectId) ?? trainingRun;
  const linked = model ? upsertAsset({ ...current, metadata: { tunedModelAssetId: model.id } }, projectId) : current;
  await keepFineTuneCapsule(trainingRun.id, projectId, input, model?.id ?? null);
  return { trainingRun: linked ?? current, model };
}

/** The run's capsule (M4), kept when it can be: a run is never lost over its record. */
async function keepFineTuneCapsule(runId: string, projectId: string, input: FineTuneRecordInput, modelAssetId: string | null): Promise<void> {
  try {
    const { fineTuneCapsule } = await import("@/lib/repro/capsule/fineTuneRun");
    const { outcome, rows, facts } = input;
    const capsule = await fineTuneCapsule({
      runId, projectId, script: outcome.code, datasetAssetId: input.datasetAssetId ?? null,
      dataName: (input.datasetAssetId ? getAsset(input.datasetAssetId, projectId)?.name : null) ?? "the rows given",
      rows: { train: rows.train, val: rows.val }, target: facts.heads[0]?.targetColumn ?? null, classes: facts.heads[0]?.classNames ?? null, split: rows.split,
      settings: { ...hyperparamsOf(input.settings), baseModel: input.base.name, method: "continue" }, epochs: outcome.epochs,
      status: outcome.error ? "failed" : outcome.stopped ? "stopped" : "completed", artifact: outcome.artifact, modelAssetId, startedAt: null,
    });
    const run = getAsset(runId, projectId);
    if (run) upsertAsset({ ...run, metadata: { capsule } }, projectId);
  } catch {
    // The run and its model are kept without a capsule.
  }
}

// ── An exported script ──────────────────────────────────────────────────────

export interface ScriptExportInput {
  /** The Hugging Face model the script fine-tunes. */
  modelId: string;
  task: string;
  outputName: string;
  datasetAssetId?: string | null;
  hyperparams: Record<string, unknown>;
  how: "project" | "zip" | "notebook";
}

/** A short stable key, so exporting the same script twice updates one record instead of adding another. */
function keyOf(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

/** Records that a script was exported — not when it was previewed. DLWAY does not run it, and the record says so. */
export function recordScriptExport(input: ScriptExportInput, projectId = getActiveProject()?.id): ProjectAsset | null {
  if (!projectId) return null;
  const inputs = known(input.datasetAssetId, projectId) ? [input.datasetAssetId] : [];
  return upsertAsset(
    {
      id: `trainingRun_script_${keyOf(`${input.modelId}|${input.outputName}|${inputs[0] ?? ""}`)}`,
      type: "trainingRun",
      name: `${input.outputName}, script`,
      status: "ready",
      module: "fineTune",
      inputs,
      metadata: {
        engine: "huggingface-script",
        kind: "fineTune",
        method: "export-script",
        baseModelName: input.modelId,
        task: input.task,
        hyperparams: input.hyperparams,
        exportedAs: input.how,
        exportedAt: Date.now(),
        note: "Exported for running elsewhere; DLWAY did not run it.",
      },
    },
    projectId,
  );
}
