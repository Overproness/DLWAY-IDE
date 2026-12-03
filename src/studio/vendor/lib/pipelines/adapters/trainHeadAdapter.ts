// Trains a classifier on TEXT or PICTURES, in the browser: a pretrained encoder (a small sentence or image model from the Hugging Face Hub) reads every row's text or picture and turns it into a
// vector, and a small head is trained on those vectors — the way the Fine-Tune screen's "head" method does, which this step runs: the same planning of rows (the data's own train / val column, or a
// fixed hold-out), the same encoder loading and reading, the same head script. What it adds is what a pipeline needs: the rows come from a dataset version, each stage is reported as progress, the
// work can be cancelled (the encoder stops between batches, the worker is terminated), and what it makes is recorded with the provenance a pipeline keeps.
//
// The model it makes carries the encoder (lib/ml/modelArtifact.ts ModelEncoderRef) and the column it reads, so Evaluate model, Batch predict, Deployment and Build package already know to run the
// encoder first. An encoder is downloaded from the Hugging Face Hub on first use and kept by the browser, so the first run needs the network.
//
// Scope, said plainly: classification (not regression), text or pictures (not audio — an audio encoder is not built), at most 20,000 rows (the encoder reads a few to a few dozen rows a second in a
// browser; a bigger table is cut down first, by a Split or a SQL step), and a pictures dataset is a manifest (a `media_ref` column naming each file).

import { getAsset } from "@/lib/project-store";
import { commitAssetId, stepStamp, upsertStepAsset } from "../assets/commitProvenance";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { HEAD_DEFAULTS, HEAD_MAX_ROWS, type HeadSettings } from "@/lib/fineTune/head/defaults";
import { planHeadTune } from "@/lib/fineTune/head/plan";
import { headModelMetadata, headRunMetadata, type HeadRecordInput } from "@/lib/fineTune/head/records";
import { runHeadTune, type HeadPhase } from "@/lib/fineTune/head/run";
import { buildHeadScript } from "@/lib/fineTune/head/script";
import type { EncoderSpec, RuntimeFactory } from "@/lib/ml/encoders";
import { registerBrowserModel } from "@/lib/ml/browserModels";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { frameToRecords, loadVersionFrame } from "../assets/loadVersionFrame";
import { createThrottle } from "../ml/throttle";
import { trainHeadAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

export interface TrainHeadAdapterConfig {
  projectId: string;
  /** The Hugging Face model that reads each row: "Xenova/all-MiniLM-L6-v2" for text, "Xenova/dinov2-small" for pictures. */
  encoderModelId: string;
  encoderKind: "text" | "image";
  /** The precision of the encoder's weights; quantized (q8) is smaller and quicker. */
  encoderDtype?: "q8" | "fp32";
  /** The column that holds the text, or (for pictures) the one that names each file: media_ref. */
  inputColumn: string;
  /** The column that holds the class to predict. */
  labelColumn: string;
  /** 0 is a linear probe (one softmax layer on the encoder's vectors); N adds a hidden layer of that many units. */
  hidden?: number;
  epochs?: number;
  learningRate?: number;
  batchSize?: number;
  modelName?: string;
}

export const DEFAULT_TRAIN_HEAD_CONFIG = { encoderModelId: "Xenova/all-MiniLM-L6-v2", encoderKind: "text" as const, inputColumn: "", labelColumn: "" };

const stageMessage = (phase: HeadPhase): { fraction: number | null; message: string } => {
  if (phase.phase === "loading") {
    const status = phase as { status?: string; file?: string; progress?: number };
    return { fraction: typeof status.progress === "number" ? Math.min(1, status.progress / 100) * 0.1 : null, message: `Loading the encoder${status.file ? ` (${status.file})` : ""}…` };
  }
  if (phase.phase === "reading") return { fraction: phase.total > 0 ? 0.1 + 0.6 * (phase.done / phase.total) : null, message: `Reading ${phase.done.toLocaleString()} of ${phase.total.toLocaleString()} row(s) through the encoder` };
  return { fraction: 0.7, message: "Training the head…" };
};

export const trainHeadAdapter: OperationAdapter<TrainHeadAdapterConfig> = {
  operationId: "ml.trainHead",
  operationVersion: 1,
  owningModule: "fineTune",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "model", kind: "ModelArtifact", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: true,
  capabilities: { cancellation: true, resume: false, batching: false, retries: true, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: TrainHeadAdapterConfig): Promise<ValidateResult> {
    const parsed = trainHeadAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<TrainHeadAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("trainHeadAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // ── The rows ─────────────────────────────────────────────────────────────
    const loaded = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-trainhead-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > HEAD_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; a model on an encoder is limited to ${HEAD_MAX_ROWS.toLocaleString()} (the encoder reads a few to a few dozen rows a second in a browser). Take a sample first, with a Split or a SQL step.`);
    const headers = df.columns.map((c) => c.name);
    const records = frameToRecords(df) as Record<string, string | number>[];

    // The Fine-Tune screen's own plan: it says why a dataset cannot be used, and splits the rows by the data's train / val column or at random from every class.
    const plan = planHeadTune({
      encoder: { modelId: config.encoderModelId, support: { usable: true, kind: config.encoderKind, options: [], reason: "", warnings: [] } },
      dataset: { name: getAsset(ctx.inputs.data.assetId ?? "", config.projectId)?.name ?? "dataset", headers, records },
      inputColumn: config.inputColumn,
      labelColumn: config.labelColumn,
    });
    const blocking = plan.findings.filter((f) => f.severity === "blocking");
    if (!plan.ready || !plan.rows) return fail(blocking.map((f) => f.message).join(" ") || "The data cannot be used to train a model on the encoder.");
    for (const finding of plan.findings) if (finding.severity === "warning") ctx.onLog?.("warn", finding.message);

    // ── The run ──────────────────────────────────────────────────────────────
    const spec: EncoderSpec = { kind: config.encoderKind, modelId: config.encoderModelId.trim(), dtype: config.encoderDtype ?? "q8", pooling: config.encoderKind === "text" ? "mean" : "cls", normalize: true };
    const settings: HeadSettings = { ...HEAD_DEFAULTS, ...(config.hidden !== undefined ? { hidden: config.hidden } : {}), ...(config.epochs ? { epochs: config.epochs } : {}), ...(config.learningRate ? { learningRate: config.learningRate } : {}), ...(config.batchSize ? { batchSize: config.batchSize } : {}) };
    const outputName = config.modelName?.trim() || `${config.labelColumn} from ${config.inputColumn}`;
    const codeHash = await hashBlob(new Blob([buildHeadScript({ settings, outputName, classNames: plan.classNames, encoder: { ...spec, dimension: 0 } })], { type: "text/javascript" }));
    ctx.onProgress?.(0, "Loading the encoder…");

    const progressGate = createThrottle(250);
    const logGate = createThrottle(1000);
    const outcome = await runHeadTune({
      spec,
      rows: { train: plan.rows.train, val: plan.rows.val },
      classNames: plan.classNames,
      settings,
      outputName,
      signal: ctx.cancellationSignal,
      label: operationLabel("ml.trainHead"),
      workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
      runtimeFactory: ctx.runtimeServices?.encoderRuntimeFactory as RuntimeFactory | undefined,
      resolvePicture: ctx.runtimeServices?.resolvePicture as ((ref: string) => Promise<Blob | null>) | undefined,
      onWaiting: (message) => ctx.onProgress?.(null, message),
      onPhase: (phase) => {
        const { fraction, message } = stageMessage(phase);
        if (progressGate(phase.phase === "training")) ctx.onProgress?.(fraction, message);
      },
      onEpoch: (point) => {
        if (progressGate(point.epoch === point.totalEpochs)) ctx.onProgress?.(0.7 + 0.3 * (point.epoch / point.totalEpochs), `Epoch ${point.epoch}/${point.totalEpochs}${typeof point.loss === "number" ? ` · loss ${point.loss.toFixed(4)}` : ""}${typeof point.accuracy === "number" ? ` · acc ${(point.accuracy * 100).toFixed(1)}%` : ""}`);
      },
      onOutput: (text, level) => {
        if (level === "error" || level === "warn") ctx.onLog?.(level, text);
        else if (logGate()) ctx.onLog?.("info", text);
      },
    });
    if (outcome.stopped) return fail("Cancelled.");
    if (outcome.error) return fail(`Training failed: ${outcome.error}`, outcome.transient);
    if (!outcome.artifact) return fail("Training finished without producing a model. The script never saved one.");
    for (const warning of outcome.warnings ?? []) ctx.onLog?.("warn", warning);
    if (outcome.unreadable > 0) ctx.onLog?.("warn", `${outcome.unreadable.toLocaleString()} picture file(s) were not in this browser's storage, so their rows were left out.`);

    // ── The records ──────────────────────────────────────────────────────────
    const record: HeadRecordInput = { datasetAssetId: dataVersion.id, inputColumn: config.inputColumn, labelColumn: config.labelColumn, classNames: plan.classNames, rows: plan.rows, settings, outputName, outcome };
    const inputAssetIds = [dataVersion.id].filter((id) => !!getAsset(id, config.projectId));
    const trainingRun = upsertStepAsset(
      { type: "trainingRun", name: `${outputName}, training`, status: "ready", module: "fineTune", inputs: inputAssetIds, metadata: { ...headRunMetadata(record), source: "pipeline", pipelineRunId: ctx.runId, nodeId: ctx.nodeId, dataVersionId: dataVersion.id, codeHash } },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    const registered = await registerBrowserModel(config.projectId, outcome.artifact, {
      assetId: commitAssetId("modelArtifact", ctx),
      module: "fineTune",
      inputs: trainingRun ? [trainingRun.id] : [],
      metadata: { ...headModelMetadata(record), ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }) },
    });
    if (!registered) return fail("The trained model could not be registered in the project.");

    const model: ArtifactReference = { kind: "ModelArtifact", projectId: config.projectId, assetId: registered.asset.id, contentHash: registered.hash, producedByOperationId: "ml.trainHead", completeness: "full", label: `${config.encoderKind === "text" ? "text" : "picture"} model on ${spec.modelId}` };
    const last = outcome.epochs[outcome.epochs.length - 1];
    const tuned = outcome.result?.tuned;
    return {
      ok: true,
      outputs: { model },
      diagnostics: [
        `Trained "${outputName}" on ${spec.modelId} for ${last?.epoch ?? 0} epoch(s): ${outcome.rowCounts.train.toLocaleString()} train row(s), ${outcome.rowCounts.val.toLocaleString()} validation row(s), ${plan.classNames.length} classes${typeof tuned?.accuracy === "number" ? `; on the validation rows ${(tuned.accuracy * 100).toFixed(1)}% right${typeof outcome.result?.base?.accuracy === "number" ? `, against ${(outcome.result.base.accuracy * 100).toFixed(1)}% for always guessing the commonest class` : ""}` : ""}.`,
        ...(outcome.rowsPerSecond ? [`The encoder read ${outcome.rowsPerSecond.toFixed(1)} rows a second${outcome.encoderDevice ? ` (${outcome.encoderDevice === "webgpu" ? "on the graphics card" : "on the processor"})` : ""}.`] : []),
      ],
    };
  },
};
