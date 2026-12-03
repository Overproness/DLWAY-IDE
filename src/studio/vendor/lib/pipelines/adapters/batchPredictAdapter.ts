// Scores every row of a dataset with a trained model and publishes the input rows plus their
// predictions as a new version of the step's own dataset (a `PredictionDataset`).
//
// Row identity is stable: every input row appears in the output in its original order, with a
// `row_id` (its position in the input version) so predictions can always be joined back. A row whose
// feature values are missing or not numeric is NOT scored as if the value were zero — it is kept,
// left without a prediction, and marked in `prediction_status` (or the whole run fails, by choice).
//
// Predictions are made in bounded batches in a dedicated TF.js worker that a cancel terminates.

import { getAsset } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { encoderInputColumn, modelReadsImages, resolveModelHead } from "@/lib/ml/modelHeads";
import { encodeRowsForHead } from "@/lib/ml/encodedRows";
import { EncoderCancelled } from "@/lib/ml/encoders";
import { isBrowserModelAsset } from "@/lib/ml/browserModels";
import { decodeClassification, decodeRegression, rowMatchesClasses } from "@/lib/ml/predictions";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { Column, DataFrame } from "@/lib/ml/preprocessing/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { columnOf, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { publishPartitionedVersion } from "../assets/publishPartitionedVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { predictInChunks } from "../ml/predictInChunks";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { DEFAULT_IMAGE_BATCH_SIZE, DEFAULT_PREDICT_BATCH_SIZE, predictImages, predictRows } from "../ml/predictRows";
import { createThrottle } from "../ml/throttle";
import { isTransientTfjsFailure, TfjsRunCancelled } from "../ml/tfjsRun";
import { batchPredictAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

export interface BatchPredictAdapterConfig {
  projectId: string;
  /** For a model with several outputs: which one to predict, by name (the first when omitted). */
  head?: string;
  /** For a head on an encoder: the text (or `media_ref`) column it reads, when the model does not record one. */
  inputColumn?: string;
  /** Rows per prediction batch. */
  batchSize?: number;
  /** Add one probability column per class (classification models). */
  includeProbabilities?: boolean;
  /** What to do with a row whose feature values are missing or not numeric. */
  onBadRows?: "mark" | "fail";
  output?: DatasetOutputPolicy;
}

export const STATUS_OK = "ok";
export const STATUS_BAD_FEATURES = "missing_or_invalid_features";

/** `wanted` if no column has that name yet, else `wanted_2`, `wanted_3`, … */
function freeColumnName(df: DataFrame, taken: Set<string>, wanted: string): string {
  const exists = (name: string) => taken.has(name) || df.columns.some((c) => c.name === name);
  let name = wanted;
  for (let n = 2; exists(name); n++) name = `${wanted}_${n}`;
  taken.add(name);
  return name;
}

/** The table is read through the engine a chunk at a time; each chunk's output is one partition of the result, so no step ever holds the table. */
async function predictBigTable(
  ctx: ExecuteContext<BatchPredictAdapterConfig>,
  engine: EngineHandle,
  where: { modelAsset: NonNullable<ReturnType<typeof getAsset>>; artifact: NonNullable<Awaited<ReturnType<typeof loadModelArtifact>>>; featureNames: string[]; head: Extract<ReturnType<typeof resolveModelHead>, { ok: true }>["head"]; version: DatasetVersion },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const { modelAsset, artifact, featureNames, head, version } = where;
  const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
  const total = version.stats.rowCount!;
  let tableSql: string;
  let columns: { name: string; type: string }[];
  try {
    tableSql = await registerDatasetVersionTable(config.projectId, version, engine, `pipe-predict-${ctx.runId}-${ctx.nodeId}`);
    const described = await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`);
    columns = described.rows.map((r) => ({ name: String(r[0]), type: String(r[1]) }));
  } catch (err) {
    return fail(`The data can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  ctx.onProgress?.(0, `Predicting ${total.toLocaleString()} row(s) a chunk at a time…`);
  const progressGate = createThrottle(250);
  const result = await predictInChunks({
    projectId: config.projectId,
    engine,
    tableSql,
    totalRows: total,
    columns,
    featureNames,
    artifact,
    head,
    includeProbabilities: config.includeProbabilities !== false,
    onBadRows: config.onBadRows === "fail" ? "fail" : "mark",
    batchSize: config.batchSize,
    signal: ctx.cancellationSignal,
    workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
    label: operationLabel("ml.batchPredict"),
    onWaiting: (message) => ctx.onProgress?.(null, message),
    onProgress: (done, all) => {
      if (progressGate(done === all)) ctx.onProgress?.(done / all, `Predicted ${done.toLocaleString()} of ${all.toLocaleString()} row(s)`);
    },
    onOutput: (text, level) => {
      if (level === "error" || level === "warn") ctx.onLog?.(level, text);
    },
  });
  if (!result.ok) return fail(result.message, result.transient === true);

  let outputDatasetId: string;
  try {
    const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
    outputDatasetId = (
      await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (predictions)`,
        inputDatasetIds: [ctx.inputs.data.assetId!],
      })
    ).datasetId;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  const published = await publishPartitionedVersion({
    projectId: config.projectId,
    datasetId: outputDatasetId,
    manifest: result.manifest,
    createdBy: "transform",
    label: `${result.scored} predicted by ${modelAsset.name}`,
    inputVersionIds: [version.id, modelAsset.id],
    commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    engine,
  });
  const isRegression = head.taskType === "regression";
  upsertStepAsset(
    {
      type: "predictionDataset",
      name: `${modelAsset.name}, predictions`,
      status: "ready",
      module: "modelBuilder",
      inputs: [modelAsset.id, version.id].filter((id) => !!getAsset(id, config.projectId)),
      metadata: {
        source: "pipeline",
        pipelineRunId: ctx.runId,
        nodeId: ctx.nodeId,
        datasetId: outputDatasetId,
        versionId: published.id,
        modelAssetId: modelAsset.id,
        dataVersionId: version.id,
        rows: { total, predicted: result.scored, unscored: result.unscored },
        taskType: isRegression ? "regression" : "classification",
        columns: { prediction: result.names.prediction, status: result.names.status, rowId: result.names.rowId ?? "row_id" },
        storage: { partitions: result.manifest.partitions.length },
      },
    },
    config.projectId,
    { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
  );
  const predictions: ArtifactReference = { kind: "PredictionDataset", projectId: config.projectId, assetId: outputDatasetId, versionId: published.id, producedByOperationId: "ml.batchPredict", completeness: "full" };
  return {
    ok: true,
    outputs: { predictions },
    diagnostics: [
      `Predicted ${result.scored.toLocaleString()} of ${total.toLocaleString()} row(s) with "${modelAsset.name}"${result.unscored > 0 ? `; ${result.unscored.toLocaleString()} left unscored for missing or invalid feature values` : ""}. The table is too big to hold as rows, so it was scored a chunk at a time and kept as ${result.manifest.partitions.length.toLocaleString()} partition${result.manifest.partitions.length === 1 ? "" : "s"}.`,
    ],
  };
}

export const batchPredictAdapter: OperationAdapter<BatchPredictAdapterConfig> = {
  operationId: "ml.batchPredict",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: true },
    { name: "data", kind: "Dataset", required: true },
  ],
  outputPorts: [{ name: "predictions", kind: "PredictionDataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: true,
    resume: false,
    batching: true,
    retries: true,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: BatchPredictAdapterConfig): Promise<ValidateResult> {
    const parsed = batchPredictAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) {
        return { ok: false, issues: [{ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` }] };
      }
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<BatchPredictAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("batchPredictAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const parsed = batchPredictAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    // ── The model ────────────────────────────────────────────────────────────
    const modelAsset = ctx.inputs.model?.assetId ? getAsset(ctx.inputs.model.assetId, config.projectId) : null;
    if (!modelAsset) return fail('The "model" input isn\'t connected to a step that produced a model.');
    if (!isBrowserModelAsset(modelAsset)) return fail(`Model "${modelAsset.name}" is saved on disk, not in browser storage, import it into the project first.`);
    const artifact = await loadModelArtifact(config.projectId, modelAsset.metadata.hash as string);
    if (!artifact) return fail(`The stored copy of model "${modelAsset.name}" is missing or damaged, train or import it again.`);
    // A model that reads images is fed from the manifest's `media_ref` column; any other from the columns it was trained on.
    // A head on a pretrained encoder reads what the encoder makes of one text or picture, so it is fed from that column, not from table columns.
    const encoderRef = artifact.encoder;
    const images = !encoderRef && modelReadsImages(artifact);
    const featureNames = images || encoderRef ? [] : (artifact.featureNames ?? (modelAsset.metadata.featureNames as string[] | undefined));
    if (!images && !encoderRef && !featureNames?.length) return fail(`Model "${modelAsset.name}" doesn't record which columns feed it, so it can't be applied to a dataset.`);
    // Which output is applied: the model's only one, or — for a model with several — the one this step names (the first by default).
    const resolved = resolveModelHead({ artifact, metadata: modelAsset.metadata, modelName: modelAsset.name, headName: config.head, allowEncoder: true });
    if (!resolved.ok) return fail(resolved.message);
    const { head } = resolved;
    const isRegression = head.taskType === "regression";
    const classNames = head.classNames;
    // The columns say which output they came from when the model has several, so two steps can add both to one table.
    const suffix = head.multi ? `_${head.name}` : "";

    // ── A table too big to hold as rows: scored a chunk at a time, written as partitions ──
    const inputRef = ctx.inputs.data;
    const inputResolved = inputRef?.assetId && inputRef.versionId ? await resolveDatasetVersion(config.projectId, inputRef.assetId, { policy: "pinned", versionId: inputRef.versionId }) : null;
    if (inputResolved?.ok && (inputResolved.version.stats.rowCount ?? 0) > ML_MAX_ROWS) {
      if (encoderRef || images) {
        return fail(`The data has ${inputResolved.version.stats.rowCount!.toLocaleString()} rows; a model that reads ${encoderRef ? (encoderRef.kind === "image" ? "pictures" : "text") : "images"} can be applied to ${ML_MAX_ROWS.toLocaleString()} rows at most, because every picture or text goes through an encoder one at a time. Only a model that reads table columns is scored a chunk at a time.`);
      }
      return predictBigTable(ctx, engine, { modelAsset, artifact, featureNames: featureNames!, head, version: inputResolved.version });
    }

    // ── The rows ─────────────────────────────────────────────────────────────
    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-predict-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; predicting in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);
    if (df.rowCount === 0) return fail("The data has no rows to predict.");

    const featureColumns = (featureNames ?? []).map((name) => columnOf(df, name));
    const missingColumns = (featureNames ?? []).filter((_, i) => !featureColumns[i]);
    if (missingColumns.length > 0) return fail(`The data is missing the model's feature column(s): ${missingColumns.join(", ")}.`);
    const mediaColumn = images ? columnOf(df, "media_ref") : undefined;
    if (images && !mediaColumn) return fail('The model reads images, but the data has no "media_ref" column, connect it to a dataset of images (a manifest with one row per image).');
    const inputColumnName = encoderRef ? encoderInputColumn(encoderRef, modelAsset.metadata, config.inputColumn) : null;
    if (encoderRef && !inputColumnName) return fail(`Model "${modelAsset.name}" reads text through ${encoderRef.modelId} but does not record which column, so name it in this step's settings (Input column).`);
    const encoderColumn = encoderRef ? columnOf(df, inputColumnName!) : undefined;
    if (encoderRef && !encoderColumn) return fail(`The data has no "${inputColumnName}" column, which model "${modelAsset.name}" reads${encoderRef.kind === "image" ? " (a manifest with one row per image names its pictures in media_ref)" : ""}.`);

    // Rows whose every feature is a real number (for images: that name an image; for an encoder: that have a text or a picture) are scored; the rest keep their place, unscored.
    let scoredRowIndexes: number[] = [];
    const features: number[][] = [];
    let refs: string[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      if (encoderColumn) {
        const raw = encoderColumn.values[i];
        if (!isMissing(raw) && String(raw).trim() !== "") {
          scoredRowIndexes.push(i);
          refs.push(String(raw));
        }
        continue;
      }
      if (mediaColumn) {
        const ref = mediaColumn.values[i];
        if (!isMissing(ref)) {
          scoredRowIndexes.push(i);
          refs.push(String(ref));
        }
        continue;
      }
      const vector: number[] = [];
      let usable = true;
      for (const column of featureColumns) {
        const value = column!.values[i];
        const n = isMissing(value) || typeof value === "boolean" ? NaN : Number(value);
        if (Number.isNaN(n)) {
          usable = false;
          break;
        }
        vector.push(n);
      }
      if (usable) {
        scoredRowIndexes.push(i);
        features.push(vector);
      }
    }
    let scoredCount = scoredRowIndexes.length;
    let badRows = df.rowCount - scoredCount;
    const problem = encoderRef ? (encoderRef.kind === "image" ? `no picture named in the ${inputColumnName} column` : `no text in the ${inputColumnName} column`) : images ? "no image named in the media_ref column" : "a missing or non-numeric feature value";
    if (badRows > 0 && config.onBadRows === "fail") return fail(`${badRows} row(s) have ${problem}; this step is set to fail rather than skip them.`);
    if (scoredCount === 0) return fail(encoderRef ? `No row has ${encoderRef.kind === "image" ? "a picture" : "a text"} in "${inputColumnName}", so nothing could be predicted.` : images ? "No row names an image, so nothing could be predicted." : "No row has a numeric value for every feature the model needs, so nothing could be predicted.");
    if (badRows > 0) ctx.onLog?.("warn", `${badRows} row(s) have ${problem} and are left without a prediction (marked "${STATUS_BAD_FEATURES}").`);

    // ── The predictions ──────────────────────────────────────────────────────
    ctx.onProgress?.(0, `Predicting ${scoredCount.toLocaleString()} row(s)…`);
    const progressGate = createThrottle(250);
    let rows: number[][];
    try {
      const common = {
        artifact,
        headIndex: head.index,
        signal: ctx.cancellationSignal,
        workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
        label: operationLabel("ml.batchPredict"),
        onWaiting: (message: string) => ctx.onProgress?.(null, message),
        onProgress: (done: number, total: number) => {
          if (progressGate(done === total)) ctx.onProgress?.(done / total, `Predicted ${done.toLocaleString()} of ${total.toLocaleString()} row(s)`);
        },
        onOutput: (text: string, level?: string) => {
          if (level === "error" || level === "warn") ctx.onLog?.(level, text);
        },
      };
      if (encoderRef) {
        // The encoder reads each text or picture (one at a time for a quantized one), and the head scores the vectors in the worker. A
        // picture whose file is gone has no vector: that row is left unscored like any other row the model cannot read, or the step fails.
        const encoded = await encodeRowsForHead({
          encoder: encoderRef,
          values: refs,
          signal: ctx.cancellationSignal,
          onLoading: () => ctx.onProgress?.(null, `Loading ${encoderRef.modelId}…`),
          onProgress: (p) => {
            if (progressGate(p.done === p.total)) ctx.onProgress?.(p.total > 0 ? p.done / p.total : null, `Read ${p.done.toLocaleString()} of ${p.total.toLocaleString()} row(s) through the encoder`);
          },
        });
        if (encoded.unreadable > 0) {
          if (config.onBadRows === "fail") throw new Error(`${encoded.unreadable} picture file(s) are not in this browser's storage; this step is set to fail rather than skip them.`);
          if (encoded.unreadable === refs.length) throw new Error(`None of the ${refs.length.toLocaleString()} pictures could be read: their files are not in this browser's storage.`);
          scoredRowIndexes = scoredRowIndexes.filter((_, k) => encoded.vectors[k] !== null);
          refs = refs.filter((_, k) => encoded.vectors[k] !== null);
          scoredCount = scoredRowIndexes.length;
          badRows = df.rowCount - scoredCount;
          ctx.onLog?.("warn", `${encoded.unreadable} picture file(s) are not in this browser's storage and are left without a prediction (marked "${STATUS_BAD_FEATURES}").`);
        }
        for (const vector of encoded.vectors) if (vector) features.push(vector);
      }
      rows = images
        ? await predictImages({ ...common, projectId: config.projectId, refs, batchSize: config.batchSize ?? DEFAULT_IMAGE_BATCH_SIZE })
        : await predictRows({ ...common, features, batchSize: config.batchSize ?? DEFAULT_PREDICT_BATCH_SIZE });
    } catch (err) {
      if (err instanceof TfjsRunCancelled || err instanceof EncoderCancelled) return fail("Cancelled.");
      return fail(`Prediction failed: ${err instanceof Error ? err.message : String(err)}`, isTransientTfjsFailure(err));
    }
    if (!isRegression && !rows.every((row) => rowMatchesClasses(row, classNames))) {
      return fail(`Model "${modelAsset.name}" returned ${rows[0]?.length ?? 0} output value(s) per row, but it records ${classNames.length} classes.`);
    }

    // ── The output rows: the input, in order, plus the predictions ───────────
    const taken = new Set<string>();
    const rowIdName = columnOf(df, "row_id") ? null : freeColumnName(df, taken, "row_id");
    const predictionName = freeColumnName(df, taken, `prediction${suffix}`);
    const confidenceName = isRegression ? null : freeColumnName(df, taken, `prediction_confidence${suffix}`);
    const probabilityNames = !isRegression && config.includeProbabilities !== false ? classNames.map((c) => freeColumnName(df, taken, `prob${suffix}_${c}`)) : [];
    const statusName = freeColumnName(df, taken, "prediction_status");

    const n = df.rowCount;
    const prediction: Column = { name: predictionName, type: isRegression ? "float64" : "string", values: new Array(n).fill(null) };
    const confidence: Column | null = confidenceName ? { name: confidenceName, type: "float64", values: new Array(n).fill(null) } : null;
    const probabilities: Column[] = probabilityNames.map((name) => ({ name, type: "float64", values: new Array(n).fill(null) }));
    const status: Column = { name: statusName, type: "string", values: new Array(n).fill(STATUS_BAD_FEATURES) };
    scoredRowIndexes.forEach((rowIndex, k) => {
      status.values[rowIndex] = STATUS_OK;
      if (isRegression) {
        prediction.values[rowIndex] = decodeRegression(rows[k]);
        return;
      }
      const decoded = decodeClassification(rows[k], classNames);
      prediction.values[rowIndex] = decoded.label;
      if (confidence) confidence.values[rowIndex] = decoded.confidence;
      probabilities.forEach((column, c) => (column.values[rowIndex] = decoded.probabilities[c]));
    });
    const rowIds: Column[] = rowIdName ? [{ name: rowIdName, type: "int64", values: Array.from({ length: n }, (_, i) => i) }] : [];
    const output: DataFrame = {
      rowCount: n,
      columns: [...rowIds, ...df.columns, prediction, ...(confidence ? [confidence] : []), ...probabilities, status],
    };

    // ── Publish ──────────────────────────────────────────────────────────────
    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (predictions)`,
        inputDatasetIds: [ctx.inputs.data.assetId!],
      });
      outputDatasetId = resolved.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df: output,
      createdBy: "transform",
      label: `${scoredCount} predicted by ${modelAsset.name}`,
      inputVersionIds: [dataVersion.id, modelAsset.id],
    });
    upsertStepAsset(
      {
        type: "predictionDataset",
        name: `${modelAsset.name}, predictions`,
        status: "ready",
        module: "modelBuilder",
        inputs: [modelAsset.id, dataVersion.id].filter((id) => !!getAsset(id, config.projectId)),
        metadata: {
          source: "pipeline",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          datasetId: outputDatasetId,
          versionId: version.id,
          modelAssetId: modelAsset.id,
          dataVersionId: dataVersion.id,
          rows: { total: n, predicted: scoredCount, unscored: badRows },
          taskType: isRegression ? "regression" : "classification",
          columns: { prediction: predictionName, status: statusName, rowId: rowIdName ?? "row_id" },
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );

    const predictions: ArtifactReference = {
      kind: "PredictionDataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "ml.batchPredict",
      completeness: "full",
    };
    return {
      ok: true,
      outputs: { predictions },
      diagnostics: [`Predicted ${scoredCount} of ${n} row(s) with "${modelAsset.name}"${badRows > 0 ? `; ${badRows} left unscored for ${encoderRef ? (encoderRef.kind === "image" ? "having no readable picture" : "having no text") : images ? "having no image" : "missing or invalid feature values"}` : ""}.`],
    };
  },
};
