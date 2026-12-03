// Continues training a trained tabular model on the "train" rows of a split dataset, entirely in the
// browser: the base model and rows go to a dedicated TF.js worker as its run payload, the "val" rows
// (if any) are the validation data, and the fine-tuned result is stored as a NEW model — the base
// model is never overwritten. The training run records both the base model and the data it saw.
//
// The rows, the script, the run and the records are the Fine-Tune screen's own (lib/fineTune/), so the
// same model, data and settings give the same result from here as from there. What this step adds is
// where the rows come from — a split dataset version — and the provenance a pipeline keeps.
//
// Scope: tabular models with recorded feature names (the in-browser path of the Fine-Tune view —
// see lib/fineTune/plan.ts). Other models fall back to a script export, not a pipeline run. A model with several
// outputs is tuned on all of them at once, each against its own target column.

import { getAsset } from "@/lib/project-store";
import { commitAssetId, stepStamp, upsertStepAsset } from "../assets/commitProvenance";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { FINE_TUNE_DEFAULTS } from "@/lib/fineTune/defaults";
import type { ProjectModelFacts } from "@/lib/fineTune/model";
import { fineTuneRunMetadata, tunedModelMetadata, type FineTuneRecordInput } from "@/lib/fineTune/records";
import { prepareFineTuneRows } from "@/lib/fineTune/rows";
import { buildContinueScript, runFineTune, type EpochPoint, type FineTuneSettings } from "@/lib/fineTune/run";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { registerBrowserModel } from "@/lib/ml/browserModels";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { columnOf, frameToRecords, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { checkNumericFeatures } from "../ml/trainingPlan";
import { createThrottle } from "../ml/throttle";
import { fineTuneModelAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

export interface FineTuneModelAdapterConfig {
  projectId: string;
  epochs: number;
  batchSize: number;
  learningRate: number;
  trainableLayers: number;
  /** Stop when the validation loss has not improved for this many epochs (0: never); the default is the Fine-Tune screen's. */
  earlyStopPatience?: number;
  targetColumn?: string;
  modelName?: string;
  recipeAssetId?: string;
}

/** The settings a new Fine-tune step starts with — the same as the Fine-Tune screen's. */
export const DEFAULT_FINE_TUNE_CONFIG = {
  epochs: FINE_TUNE_DEFAULTS.epochs,
  batchSize: FINE_TUNE_DEFAULTS.batchSize,
  learningRate: FINE_TUNE_DEFAULTS.learningRate,
  trainableLayers: FINE_TUNE_DEFAULTS.trainableLayers,
} as const;

function progressMessage(m: EpochPoint): string {
  const parts = [`Epoch ${m.epoch}/${m.totalEpochs}`];
  if (typeof m.loss === "number") parts.push(`loss ${m.loss.toFixed(4)}`);
  if (typeof m.accuracy === "number") parts.push(`acc ${(m.accuracy * 100).toFixed(1)}%`);
  return parts.join(" · ");
}

export const fineTuneModelAdapter: OperationAdapter<FineTuneModelAdapterConfig> = {
  operationId: "ml.fineTuneModel",
  operationVersion: 1,
  owningModule: "fineTune",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: true },
    { name: "data", kind: "DatasetPartitions", required: true },
  ],
  outputPorts: [{ name: "model", kind: "ModelArtifact", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: true,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: FineTuneModelAdapterConfig): Promise<ValidateResult> {
    const parsed = fineTuneModelAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<FineTuneModelAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("fineTuneModelAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // ── The base model ───────────────────────────────────────────────────────
    const baseRef = ctx.inputs.model;
    const baseAsset = baseRef?.assetId ? getAsset(baseRef.assetId, config.projectId) : null;
    if (!baseAsset) return fail('The "model" input isn\'t connected to a step that produced a model.');
    const hash = baseAsset.metadata?.hash as string | undefined;
    if (!hash) return fail(`Model "${baseAsset.name}" has no stored copy in this browser, so it can't be fine-tuned, import or retrain it first.`);
    const base = await loadModelArtifact(config.projectId, hash);
    if (!base) return fail(`The stored copy of model "${baseAsset.name}" is missing or damaged, train it again.`);
    if (base.modality.input !== "tabular") {
      return fail(`Model "${baseAsset.name}" takes ${base.modality.input} input. Fine-tuning in a pipeline supports tabular models only.`);
    }
    const featureNames = base.featureNames ?? (baseAsset.metadata?.featureNames as string[] | undefined);
    if (!featureNames?.length) return fail(`Model "${baseAsset.name}" doesn't record which columns feed it, so it can't be fine-tuned on a dataset.`);
    // What the model is fitted against: its one target, or — for a model with several outputs — every output's own target.
    const baseHeads = base.heads ?? [];
    const multi = baseHeads.length > 1;
    if (multi && config.targetColumn?.trim()) return fail(`Model "${baseAsset.name}" has ${baseHeads.length} outputs, each with its own target column, so the target column setting doesn't apply, leave it blank.`);
    const singleTarget = config.targetColumn?.trim() || (baseAsset.metadata?.targetColumn as string | undefined);
    if (!multi && !singleTarget) return fail(`Model "${baseAsset.name}" doesn't record what it predicts, set the target column in this step's settings.`);
    const fitHeads: ProjectModelFacts["heads"] = multi
      ? baseHeads.map((h) => ({ name: h.name, targetColumn: h.targetColumn, regression: h.taskType === "regression", classNames: h.classNames ?? [] }))
      : [{ name: null, targetColumn: singleTarget!, regression: base.modality.output === "regression", classNames: base.classNames ?? (baseAsset.metadata?.classNames as string[] | undefined) ?? [] }];
    for (const h of fitHeads) {
      if (!h.regression && h.classNames.length < 2) return fail(h.name ? `The "${h.name}" output of model "${baseAsset.name}" doesn't record its class labels.` : `Model "${baseAsset.name}" doesn't record its class labels.`);
    }
    const targetName = fitHeads[0].targetColumn;
    const isRegression = fitHeads[0].regression;

    // ── The rows ─────────────────────────────────────────────────────────────
    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-finetune-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; fine-tuning in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    const targets = fitHeads.map((h) => columnOf(df, h.targetColumn));
    const noTarget = fitHeads.find((_, i) => !targets[i]);
    if (noTarget) return fail(`The data has no "${noTarget.targetColumn}" column to fit against.`);
    const missingFeatures = featureNames.filter((name) => !columnOf(df, name));
    if (missingFeatures.length > 0) return fail(`The data is missing the model's feature column(s): ${missingFeatures.join(", ")}.`);

    // The rows of the "train" and "val" partitions that have a target the model can learn from.
    const columns = [...featureNames, ...fitHeads.map((h) => h.targetColumn)];
    const rows = prepareFineTuneRows({
      records: frameToRecords(df, undefined, columns),
      heads: fitHeads,
      partitions: splitColumn.values.map((value) => (value === null || value === undefined ? null : String(value))),
    });
    if (rows.train.length === 0) {
      return fail(`The data has no usable "train" rows to fine-tune on${rows.droppedMissingTarget + rows.droppedUnseenLabel > 0 ? ` (${rows.droppedMissingTarget + rows.droppedUnseenLabel} were left out for a missing or unseen target)` : ""}.`);
    }
    if (rows.droppedMissingTarget > 0) ctx.onLog?.("warn", `${rows.droppedMissingTarget} row(s) have no ${multi ? "value for one of the targets" : `"${targetName}" value`} and were left out.`);
    if (rows.droppedUnseenLabel > 0) ctx.onLog?.("warn", `${rows.droppedUnseenLabel} row(s) have ${multi ? "a value for one of the targets" : `a "${targetName}" value`} the model has no class for and were left out.`);

    const numeric = checkNumericFeatures(rows.train, featureNames);
    if (!numeric.ok) return fail(numeric.message);
    for (const warning of numeric.warnings) ctx.onLog?.("warn", warning);

    // ── The run ──────────────────────────────────────────────────────────────
    const outputName = config.modelName?.trim() || `${base.modelName} (fine-tuned)`;
    const facts: ProjectModelFacts = { modelName: base.modelName, input: base.modality.input, output: base.modality.output, featureNames, multi, heads: fitHeads, classNames: base.classNames ?? [] };
    const settings: FineTuneSettings = {
      epochs: config.epochs,
      batchSize: config.batchSize,
      learningRate: config.learningRate,
      trainableLayers: config.trainableLayers,
      earlyStopPatience: config.earlyStopPatience ?? FINE_TUNE_DEFAULTS.earlyStopPatience,
    };
    const codeHash = await hashBlob(new Blob([buildContinueScript(base, facts, settings, outputName)], { type: "text/javascript" }));
    ctx.onProgress?.(0, "Starting the TF.js worker…");

    const progressGate = createThrottle(250);
    const logGate = createThrottle(1000);
    const outcome = await runFineTune({
      artifact: base,
      facts,
      rows,
      settings,
      outputName,
      signal: ctx.cancellationSignal,
      workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
      label: operationLabel("ml.fineTuneModel"),
      onWaiting: (message) => ctx.onProgress?.(null, message),
      onEpoch: (point) => {
        if (progressGate(point.epoch === point.totalEpochs)) ctx.onProgress?.(point.epoch / point.totalEpochs, progressMessage(point));
      },
      onOutput: (text, level) => {
        if (level === "error" || level === "warn") ctx.onLog?.(level, text);
        else if (logGate()) ctx.onLog?.("info", text);
      },
    });
    if (outcome.stopped) return fail("Cancelled.");
    if (outcome.error) return fail(`Fine-tuning failed: ${outcome.error}`, outcome.transient);
    const tunedArtifact = outcome.artifact;
    if (!tunedArtifact) return fail("Fine-tuning finished without producing a model. The script never saved one.");
    if (multi && (tunedArtifact.heads?.length ?? 0) !== baseHeads.length) return fail("The fine-tuned model didn't record its outputs, so it can't be scored or applied later, fine-tune it again.");

    // ── The records ──────────────────────────────────────────────────────────
    const last = outcome.epochs[outcome.epochs.length - 1];
    const epochsCompleted = last?.epoch ?? config.epochs;
    const inputAssetIds = [baseAsset.id, dataVersion.id, config.recipeAssetId].filter((id): id is string => !!id && !!getAsset(id, config.projectId));
    const record: FineTuneRecordInput = { base: { assetId: baseAsset.id, name: baseAsset.name }, datasetAssetId: dataVersion.id, recipeAssetId: config.recipeAssetId, facts, rows, settings, outputName, outcome };
    const trainingRun = upsertStepAsset(
      {
        type: "trainingRun",
        name: `${outputName}, fine-tuning`,
        status: "ready",
        module: "fineTune",
        inputs: inputAssetIds,
        metadata: {
          ...fineTuneRunMetadata(record),
          source: "pipeline",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          dataVersionId: dataVersion.id,
          ...(multi ? { heads: baseHeads.map((h) => ({ name: h.name, targetColumn: h.targetColumn, taskType: h.taskType })) } : {}),
          codeHash,
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    const registered = await registerBrowserModel(config.projectId, tunedArtifact, {
      assetId: commitAssetId("modelArtifact", ctx),
      module: "fineTune",
      inputs: trainingRun ? [trainingRun.id, baseAsset.id] : [baseAsset.id],
      metadata: {
        ...tunedModelMetadata(record),
        ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }),
        targetColumn: targetName,
        taskType: multi ? baseHeads[0].taskType : isRegression ? "regression" : (baseAsset.metadata?.taskType ?? "classification"),
        ...(multi ? { heads: tunedArtifact.heads!.map((h) => ({ name: h.name, targetColumn: h.targetColumn, taskType: h.taskType })) } : {}),
        epochs: epochsCompleted,
        fineTunedFrom: baseAsset.id,
        baseModel: baseAsset.name,
      },
    });
    if (!registered) return fail("The fine-tuned model could not be registered in the project.");

    const model: ArtifactReference = {
      kind: "ModelArtifact",
      projectId: config.projectId,
      assetId: registered.asset.id,
      contentHash: registered.hash,
      producedByOperationId: "ml.fineTuneModel",
      completeness: "full",
      label: `fine-tuned from ${baseAsset.name}`,
    };
    const better = outcome.result?.base && outcome.result.tuned ? ` On the validation rows its loss went from ${outcome.result.base.loss.toFixed(4)} to ${outcome.result.tuned.loss.toFixed(4)}${outcome.result.bestEpoch ? ` (best epoch ${outcome.result.bestEpoch})` : ""}.` : "";
    return {
      ok: true,
      outputs: { model },
      diagnostics: [`Fine-tuned "${baseAsset.name}"${multi ? ` (${baseHeads.length} outputs)` : ""} into "${outputName}" for ${epochsCompleted} epoch(s) on ${rows.train.length} train row(s)${rows.val.length ? ` (validated on ${rows.val.length})` : ""}.${better}`],
    };
  },
};
