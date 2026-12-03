// What a head tune leaves in the project, in the shape lib/fineTune/records.ts uses for every fine-tune: a `trainingRun` asset that
// says what was tuned on which rows with what result, and, when there is one, the tuned model, registered as a `modelArtifact`.
// What differs is the base. There is no base model to be unchanged: the encoder is only read, and what the head is compared with is
// "always the most common class", which the record says. The model's metadata names its encoder, so Deployment, a pipeline and
// the next tune know what has to run before it.

import { getActiveProject, getAsset, upsertAsset } from "@/lib/project-store";
import { registerBrowserModel } from "@/lib/ml/browserModels";
import { track } from "@/lib/analytics/track";
import type { RecordedFineTune } from "../records";
import type { HeadSettings } from "./defaults";
import type { HeadRows } from "./plan";
import type { HeadOutcome } from "./run";

export interface HeadRecordInput {
  datasetAssetId?: string | null;
  inputColumn: string;
  labelColumn: string;
  classNames: string[];
  rows: HeadRows;
  settings: HeadSettings;
  outputName: string;
  outcome: HeadOutcome;
}

export const headHyperparams = (settings: HeadSettings) => ({ epochs: settings.epochs, batchSize: settings.batchSize, learningRate: settings.learningRate, hidden: settings.hidden, dropout: settings.hidden > 0 ? settings.dropout : 0, l2: settings.l2 });

export function headRunMetadata(input: HeadRecordInput): Record<string, unknown> {
  const { outcome, rows, settings } = input;
  const last = outcome.epochs[outcome.epochs.length - 1];
  return {
    engine: "tfjs",
    kind: "fineTune",
    method: "head",
    baseModelName: outcome.encoder?.modelId ?? "",
    encoder: outcome.encoder ?? undefined,
    inputColumn: input.inputColumn,
    hyperparams: headHyperparams(settings),
    earlyStopping: { patience: settings.earlyStopPatience },
    targetColumns: [input.labelColumn],
    epochsCompleted: last?.epoch ?? 0,
    bestEpoch: outcome.result?.bestEpoch || undefined,
    stoppedByUser: outcome.stopped || undefined,
    metrics: last,
    history: outcome.epochs,
    evaluation: outcome.result ? { base: outcome.result.base, tuned: outcome.result.tuned, baseConfusion: outcome.result.baseConfusion, tunedConfusion: outcome.result.tunedConfusion, classNames: input.classNames, baseKind: "most-common-class" } : undefined,
    rows: { train: outcome.rowCounts.train, val: outcome.rowCounts.val, split: rows.split, droppedMissingTarget: rows.droppedBlankLabel, droppedUnseenLabel: 0, droppedBlankInput: rows.droppedBlankInput, droppedUnreadable: outcome.unreadable, leftOut: rows.leftOut },
    rowsPerSecond: outcome.rowsPerSecond ?? undefined,
    encoderDevice: outcome.encoderDevice ?? undefined,
    ...(outcome.warnings?.length ? { warnings: outcome.warnings } : {}),
    outputName: input.outputName,
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}

export function headModelMetadata(input: HeadRecordInput): Record<string, unknown> {
  const { outcome } = input;
  return {
    source: "fineTune",
    method: "head",
    encoder: outcome.encoder ?? undefined,
    taskType: "classification",
    targetColumn: input.labelColumn,
    inputColumn: input.inputColumn,
    classNames: input.classNames,
    epochs: outcome.epochs[outcome.epochs.length - 1]?.epoch,
    bestEpoch: outcome.result?.bestEpoch || undefined,
    metrics: outcome.result?.tuned ?? undefined,
    baseModel: outcome.encoder?.modelId,
  };
}

/** Records a finished, stopped or failed head tune. A run stopped before any model existed leaves nothing. */
export async function recordHeadTune(input: HeadRecordInput, projectId = getActiveProject()?.id): Promise<RecordedFineTune> {
  const { outcome } = input;
  if (!projectId || (outcome.stopped && !outcome.artifact)) return { trainingRun: null, model: null };
  const dataset = input.datasetAssetId && getAsset(input.datasetAssetId, projectId) ? [input.datasetAssetId] : [];
  const trainingRun = upsertAsset(
    {
      type: "trainingRun",
      name: `${input.outputName}, fine-tuning`,
      status: outcome.error ? "failed" : "ready",
      module: "fineTune",
      inputs: dataset,
      metadata: headRunMetadata(input),
    },
    projectId,
  );
  if (!outcome.artifact || !trainingRun) return { trainingRun, model: null };
  const registered = await registerBrowserModel(projectId, outcome.artifact, { module: "fineTune", inputs: [trainingRun.id], metadata: headModelMetadata(input) });
  const model = registered?.asset ?? null;
  if (model) track("model_trained", { kind: "head" });
  // The run knows which model it made, so a list of runs can open it.
  const current = getAsset(trainingRun.id, projectId) ?? trainingRun;
  const linked = model ? upsertAsset({ ...current, metadata: { tunedModelAssetId: model.id } }, projectId) : current;
  await keepHeadCapsule(trainingRun.id, projectId, input, model?.id ?? null);
  return { trainingRun: linked ?? current, model };
}

/** The run's capsule (M4), kept when it can be: a run is never lost over its record. */
async function keepHeadCapsule(runId: string, projectId: string, input: HeadRecordInput, modelAssetId: string | null): Promise<void> {
  try {
    const { fineTuneCapsule } = await import("@/lib/repro/capsule/fineTuneRun");
    const { outcome, rows } = input;
    const capsule = await fineTuneCapsule({
      runId, projectId, script: outcome.code, datasetAssetId: input.datasetAssetId ?? null,
      dataName: (input.datasetAssetId ? getAsset(input.datasetAssetId, projectId)?.name : null) ?? "the rows given",
      rows: { train: rows.train, val: rows.val }, target: input.labelColumn, classes: input.classNames, split: rows.split,
      settings: { ...headHyperparams(input.settings), baseModel: outcome.encoder?.modelId ?? "", method: "head" }, epochs: outcome.epochs,
      status: outcome.error ? "failed" : outcome.stopped ? "stopped" : "completed", artifact: outcome.artifact, modelAssetId, startedAt: null,
    });
    const run = getAsset(runId, projectId);
    if (run) upsertAsset({ ...run, metadata: { capsule } }, projectId);
  } catch {
    // The run and its model are kept without a capsule.
  }
}
