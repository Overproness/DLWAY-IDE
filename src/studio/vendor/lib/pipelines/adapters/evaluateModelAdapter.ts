// Scores a trained model on one or more partitions ("train", "val", "test") of a split dataset and registers each score as an `evaluationRun` asset,
// which is what the run details and the Compare models page read the numbers back from.
//
// A neural network's predictions are made in a TF.js worker, decoded exactly the way the training script encoded its targets; a classical model
// (see lib/ml/classical/) is scored in place from the data it was saved as. Either way the predictions are reduced to metrics on the main thread
// (lib/ml/metrics.ts, lib/ml/scoreMetrics.ts).
//
// Feature encoding mirrors training. A neural network reads each feature column as `Number(value) || 0`, in the order the model was trained with (the
// artifact's `featureNames`); a classical model reads each column the way its own script did (its saved encoding).
//
// One step can score several partitions: each gets its own record, and the step's `metrics` output is the one that says most about how the model does
// on rows it has not seen (test, else validation, else train).

import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import { classificationMetrics, regressionMetrics } from "@/lib/ml/metrics";
import { scoreSummary, type ScoreSummary } from "@/lib/ml/scoreMetrics";
import { tryBuildRowPredictions } from "@/lib/ml/errors/rowPredictions";
import { predictionsMetadata, putRowPredictions } from "@/lib/ml/errors/store";
import { analyseInBackground } from "@/lib/ml/errors/auto";
import type { RowPredictions } from "@/lib/ml/errors/types";
import { decodeClassification, decodeRegression } from "@/lib/ml/predictions";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { encoderInputColumn, modelReadsImages, resolveModelHead } from "@/lib/ml/modelHeads";
import { encodeRowsForHead } from "@/lib/ml/encodedRows";
import { EncoderCancelled } from "@/lib/ml/encoders";
import { isClassicalModelAsset } from "@/lib/ml/classical/register";
import { loadClassicalModel } from "@/lib/ml/classical/store";
import { scoreClassicalRecords } from "@/lib/ml/classical/score";
import type { ClassicalModelFile } from "@/lib/ml/classical/types";
import type { ModelArtifactFile, ModelEncoderRef } from "@/lib/ml/modelArtifact";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { columnOf, frameToRecords, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { predictImages, predictRows } from "../ml/predictRows";
import { scorePartitionPaged } from "../ml/evaluatePaged";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { isTransientTfjsFailure, TfjsRunCancelled } from "../ml/tfjsRun";
import { evaluateModelAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

export type EvaluationPartition = "test" | "val" | "train";

export interface EvaluateModelAdapterConfig {
  projectId: string;
  /** The partition to score. Used when `partitions` is not set (a step saved before one step could score several). */
  partition: EvaluationPartition;
  /** The partitions to score, one record each. A partition the data has no rows for is skipped when others remain. */
  partitions?: EvaluationPartition[];
  /** The column the model predicts — needed only for a model that doesn't record it (one imported
   *  from disk); otherwise the model's own target is used. */
  targetColumn?: string;
  /** For a model with several outputs: which one to score, by name (the first when omitted). */
  head?: string;
  /** For a head on an encoder: the text (or `media_ref`) column it reads, when the model does not record one. */
  inputColumn?: string;
}

/** The order the headline score is chosen in: rows the model has never seen say the most about it. */
const HEADLINE_ORDER: EvaluationPartition[] = ["test", "val", "train"];

/** The partitions a step scores, de-duplicated, in the order the headline prefers. */
export function partitionsOf(config: Pick<EvaluateModelAdapterConfig, "partition" | "partitions">): EvaluationPartition[] {
  const wanted = new Set<EvaluationPartition>(config.partitions && config.partitions.length > 0 ? config.partitions : [config.partition]);
  return HEADLINE_ORDER.filter((p) => wanted.has(p));
}

type ResolvedHead = Extract<ReturnType<typeof resolveModelHead>, { ok: true }>["head"];

interface ScoredPartition {
  partition: EvaluationPartition;
  rows: { scored: number; excludedMissingTarget: number; excludedUnknownLabel: number; excludedNoImage?: number; excludedNoInput?: number; excludedUnreadable?: number };
  metrics: ReturnType<typeof classificationMetrics> | ReturnType<typeof regressionMetrics>;
  scores?: ScoreSummary;
  /** What the model predicted for each scored row (by position in the data version), kept so the rows it got wrong can be listed (lib/ml/errors). */
  predictions?: RowPredictions;
}

type PartitionResult = { ok: true; value: ScoredPartition } | { ok: false; reason: string; transient?: boolean; empty?: boolean };

interface FinishedEvaluation {
  modelAsset: ProjectAsset;
  dataVersion: { id: string };
  scored: ScoredPartition[];
  skipped: string[];
  head: ResolvedHead | undefined;
  classical: ClassicalModelFile | null;
  targetColumn: string;
  taskType: "classification" | "binary" | "regression";
}

/** Records what each partition scored as an `evaluationRun` asset and names the headline one: the same however the rows were read. */
async function finishEvaluation(ctx: ExecuteContext<EvaluateModelAdapterConfig>, run: FinishedEvaluation): Promise<ExecuteResult> {
  const { config } = ctx;
  const { modelAsset, dataVersion, scored, skipped, head, classical, targetColumn, taskType } = run;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  // ── The records ──────────────────────────────────────────────────────────
  const inputAssetIds = [modelAsset.id, dataVersion.id].filter((id) => !!getAsset(id, config.projectId));
  const headName = head?.multi ? head.name : undefined;
  const registered: { partition: EvaluationPartition; asset: ProjectAsset }[] = [];
  for (const [index, part] of scored.entries()) {
    const keptPredictions = part.predictions ? await putRowPredictions(config.projectId, part.predictions) : null;
    const evaluation = upsertStepAsset(
      {
        type: "evaluationRun",
        name: `${modelAsset.name}${headName ? ` [${headName}]` : ""}: ${part.partition} evaluation`,
        status: "ready",
        module: "modelBuilder",
        inputs: inputAssetIds,
        metadata: {
          source: "pipeline",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          partition: part.partition,
          taskType,
          targetColumn,
          ...(headName ? { head: headName } : {}),
          ...(classical ? { classical: true, algorithm: classical.algorithm, engine: "classical" } : {}),
          modelAssetId: modelAsset.id,
          dataVersionId: dataVersion.id,
          rows: part.rows,
          metrics: part.metrics,
          ...(part.scores ? { scores: part.scores } : {}),
          ...(keptPredictions ? predictionsMetadata(keptPredictions) : {}),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      // The headline record keeps the id a single-partition step always had; the others are told apart by their partition.
      index === 0 ? {} : { role: part.partition },
    );
    if (!evaluation) return fail("The evaluation could not be registered in the project.");
    registered.push({ partition: part.partition, asset: evaluation });
  }

  analyseInBackground(config.projectId, registered.map((entry) => entry.asset.id));
  const output: ArtifactReference = {
    kind: "MetricSet",
    projectId: config.projectId,
    assetId: registered[0].asset.id,
    producedByOperationId: "ml.evaluateModel",
    completeness: "full",
  };
  const describe = (part: ScoredPartition): string => {
    const auc = part.scores?.rocAuc.value;
    return part.metrics.kind === "classification"
      ? `accuracy ${((part.metrics.accuracy ?? 0) * 100).toFixed(1)}%${auc != null ? `, ROC-AUC ${auc.toFixed(3)}` : ""}`
      : `RMSE ${part.metrics.rmse?.toFixed(4)}`;
  };
  const lines = scored.map(
    (part) => `Evaluated "${modelAsset.name}"${head?.multi ? ` (output "${head.name}", predicting ${targetColumn})` : ""} on ${part.rows.scored} ${part.partition} row(s): ${describe(part)}.`,
  );
  if (skipped.length > 0) lines.push(`Skipped ${skipped.join(" and ")}: the data has no usable rows there.`);
  return { ok: true, outputs: { metrics: output }, diagnostics: lines };
}

export const evaluateModelAdapter: OperationAdapter<EvaluateModelAdapterConfig> = {
  operationId: "ml.evaluateModel",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: true },
    { name: "data", kind: "DatasetPartitions", required: true },
  ],
  outputPorts: [{ name: "metrics", kind: "MetricSet", required: true }],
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

  async validate(config: EvaluateModelAdapterConfig): Promise<ValidateResult> {
    const parsed = evaluateModelAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<EvaluateModelAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("evaluateModelAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // ── The model ────────────────────────────────────────────────────────────
    const modelRef = ctx.inputs.model;
    const modelAsset = modelRef?.assetId ? getAsset(modelRef.assetId, config.projectId) : null;
    if (!modelAsset) return fail('The "model" input isn\'t connected to a step that produced a model.');
    const hash = modelAsset.metadata?.hash as string | undefined;
    if (!hash) return fail(`Model "${modelAsset.name}" wasn't trained by a pipeline, so it has no stored copy this step can load.`);

    // A classical model is scored in place from the data it was saved as; a neural network by a TF.js worker.
    let classical: ClassicalModelFile | null = null;
    let artifact: ModelArtifactFile | null = null;
    if (isClassicalModelAsset(modelAsset)) {
      classical = await loadClassicalModel(config.projectId, hash);
      if (!classical) return fail(`The stored copy of model "${modelAsset.name}" is missing or damaged, train it again.`);
    } else {
      artifact = await loadModelArtifact(config.projectId, hash);
      if (!artifact) return fail(`The stored copy of model "${modelAsset.name}" is missing or damaged, train it again.`);
    }

    // What the model reads and predicts.
    let images = false;
    let encoderRef: ModelEncoderRef | undefined;
    let featureNames: string[] | undefined;
    let head: ResolvedHead | undefined;
    let targetColumn: string | undefined;
    let taskType: "classification" | "binary" | "regression";
    let classNames: string[];
    if (classical) {
      featureNames = classical.encoding.headers;
      targetColumn = config.targetColumn?.trim() || classical.targetColumn;
      taskType = classical.task === "regression" ? "regression" : "classification";
      classNames = classical.classes ?? [];
    } else {
      // A model that reads images is fed from the manifest's `media_ref` column; any other from the columns it was trained on.
      // A head on a pretrained encoder reads what the encoder makes of one text or picture, so it is fed from that column, not from table columns.
      encoderRef = artifact!.encoder;
      images = !encoderRef && modelReadsImages(artifact!);
      featureNames = images || encoderRef ? [] : (artifact!.featureNames ?? (modelAsset.metadata?.featureNames as string[] | undefined));
      if (!images && !encoderRef && !featureNames?.length) return fail(`Model "${modelAsset.name}" doesn't record which columns feed it, so it can't be scored on a dataset.`);
      // Which output is scored: the model's only one, or — for a model with several — the one this step names (the first by default).
      const resolved = resolveModelHead({ artifact: artifact!, metadata: modelAsset.metadata ?? {}, modelName: modelAsset.name, headName: config.head, targetOverride: config.targetColumn, allowEncoder: true });
      if (!resolved.ok) return fail(resolved.message);
      head = resolved.head;
      targetColumn = head.targetColumn;
      taskType = head.taskType;
      classNames = head.classNames;
    }
    if (!targetColumn) return fail(`Model "${modelAsset.name}" doesn't record what it predicts, set the target column in this step's settings.`);
    const isRegression = taskType === "regression";

    // ── A table too big to hold as rows: each partition is read a page at a time ──
    const dataRef = ctx.inputs.data;
    const dataResolved = dataRef?.assetId && dataRef.versionId ? await resolveDatasetVersion(config.projectId, dataRef.assetId, { policy: "pinned", versionId: dataRef.versionId }) : null;
    if (dataResolved?.ok && (dataResolved.version.stats.rowCount ?? 0) > ML_MAX_ROWS) {
      if (classical || images || encoderRef) {
        return fail(`The data has ${dataResolved.version.stats.rowCount!.toLocaleString()} rows; only a neural network that reads table columns can be scored on more than ${ML_MAX_ROWS.toLocaleString()} (a classical model, or one that reads pictures or text, is limited to that).`);
      }
      let tableSql: string;
      let columns: string[];
      try {
        tableSql = await registerDatasetVersionTable(config.projectId, dataResolved.version, engine, `pipe-eval-${ctx.runId}-${ctx.nodeId}`);
        columns = (await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`)).rows.map((r) => String(r[0]));
      } catch (err) {
        return fail(`The data can't be read: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!columns.includes("split")) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
      if (!columns.includes(targetColumn)) return fail(`The data has no "${targetColumn}" column, which model "${modelAsset.name}" was trained to predict.`);
      const missingFeatures = (featureNames ?? []).filter((name) => !columns.includes(name));
      if (missingFeatures.length > 0) return fail(`The data is missing the model's feature column(s): ${missingFeatures.join(", ")}.`);
      const scoredBig: ScoredPartition[] = [];
      const skippedBig: string[] = [];
      const wantedBig = partitionsOf(config);
      for (const partition of wantedBig) {
        const result = await scorePartitionPaged({
          engine,
          tableSql,
          partition,
          artifact: artifact!,
          headIndex: head!.index,
          featureNames: featureNames!,
          targetColumn,
          taskType,
          classNames,
          signal: ctx.cancellationSignal,
          workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
          label: operationLabel("ml.evaluateModel"),
          onWaiting: (message) => ctx.onProgress?.(null, message),
          onProgress: (done, total) => ctx.onProgress?.(done / total, `Predicted ${done.toLocaleString()} of ${total.toLocaleString()} ${partition} row(s)`),
          onOutput: (text, level) => ctx.onLog?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", text),
        });
        if (result.ok) {
          scoredBig.push({ partition, rows: result.value.rows, metrics: result.value.metrics, ...(result.value.scores ? { scores: result.value.scores } : {}) });
          if (result.value.scoresLeftOut) ctx.onLog?.("warn", `The ${partition} partition has more than 1,000,000 rows, so its ROC curve was left out; accuracy and the confusion matrix are exact.`);
        } else if (result.empty && wantedBig.length > 1) skippedBig.push(partition);
        else return fail(result.reason, result.transient);
      }
      if (scoredBig.length === 0) return fail("The data has no usable rows in any of the partitions asked for.");
      return finishEvaluation(ctx, { modelAsset, dataVersion: dataResolved.version, scored: scoredBig, skipped: skippedBig, head, classical: null, targetColumn, taskType });
    }

    // ── The rows ─────────────────────────────────────────────────────────────
    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-eval-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; evaluating in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    const target = columnOf(df, targetColumn);
    if (!target) return fail(`The data has no "${targetColumn}" column, which model "${modelAsset.name}" was trained to predict.`);
    const featureColumns = (featureNames ?? []).map((name) => columnOf(df, name));
    const missingFeatures = (featureNames ?? []).filter((_, i) => !featureColumns[i]);
    if (missingFeatures.length > 0) return fail(`The data is missing the model's feature column(s): ${missingFeatures.join(", ")}.`);
    const mediaColumn = images ? columnOf(df, "media_ref") : undefined;
    if (images && !mediaColumn) return fail('The model reads images, but the data has no "media_ref" column, connect it to a dataset of images (a manifest with one row per image).');
    const inputColumnName = encoderRef ? encoderInputColumn(encoderRef, modelAsset.metadata ?? {}, config.inputColumn) : null;
    if (encoderRef && !inputColumnName) return fail(`Model "${modelAsset.name}" reads text through ${encoderRef.modelId} but does not record which column, so name it in this step's settings (Input column).`);
    const encoderColumn = encoderRef ? columnOf(df, inputColumnName!) : undefined;
    if (encoderRef && !encoderColumn) return fail(`The data has no "${inputColumnName}" column, which model "${modelAsset.name}" reads${encoderRef.kind === "image" ? " (a manifest with one row per image names its pictures in media_ref)" : ""}.`);

    // ── One partition ────────────────────────────────────────────────────────
    const scorePartition = async (partition: EvaluationPartition): Promise<PartitionResult> => {
      let excludedMissingTarget = 0;
      let excludedUnknownLabel = 0;
      let excludedNoImage = 0;
      let excludedNoInput = 0;
      let kept: { row: number; label: string | number; ref?: string }[] = [];
      for (let i = 0; i < df.rowCount; i++) {
        if (splitColumn.values[i] !== partition) continue;
        const value = target.values[i];
        if (isMissing(value)) {
          excludedMissingTarget++;
          continue;
        }
        if (isRegression ? Number.isNaN(Number(value)) : !classNames.includes(String(value))) {
          excludedUnknownLabel++;
          continue;
        }
        if (encoderColumn) {
          const raw = encoderColumn.values[i];
          if (isMissing(raw) || String(raw).trim() === "") {
            excludedNoInput++;
            continue;
          }
          kept.push({ row: i, label: value as string | number, ref: String(raw) });
          continue;
        }
        if (mediaColumn) {
          const ref = mediaColumn.values[i];
          if (isMissing(ref)) {
            excludedNoImage++;
            continue;
          }
          kept.push({ row: i, label: value as string | number, ref: String(ref) });
        } else {
          kept.push({ row: i, label: value as string | number });
        }
      }
      if (kept.length === 0) {
        return { ok: false, empty: true, reason: `The data has no usable "${partition}" rows to evaluate on${excludedMissingTarget + excludedUnknownLabel > 0 ? ` (${excludedMissingTarget + excludedUnknownLabel} were excluded for a missing or unseen target)` : ""}.` };
      }
      const rowsSummary: ScoredPartition["rows"] = { scored: kept.length, excludedMissingTarget, excludedUnknownLabel, ...(images ? { excludedNoImage } : {}), ...(encoderRef ? { excludedNoInput, excludedUnreadable: 0 } : {}) };

      // A classical model: scored in place.
      if (classical) {
        const result = scoreClassicalRecords(classical, frameToRecords(df, kept.map((k) => k.row)));
        const keys = kept.map((k) => k.row);
        if (result.task === "regression") {
          const actualValues = kept.map((k) => Number(k.label));
          return { ok: true, value: { partition, rows: rowsSummary, metrics: regressionMetrics(actualValues, result.values), predictions: tryBuildRowPredictions({ task: "regression", keys, actual: actualValues, predicted: result.values }) } };
        }
        const actual = kept.map((k) => classNames.indexOf(String(k.label)));
        return {
          ok: true,
          value: {
            partition,
            rows: rowsSummary,
            metrics: classificationMetrics(actual, result.predicted, classNames),
            scores: scoreSummary(result.probabilities, actual, classNames),
            predictions: tryBuildRowPredictions({ task: "classification", classes: classNames, keys, actual, predicted: result.predicted, scores: result.probabilities }),
          },
        };
      }

      // A neural network: predictions are made in a TF.js worker.
      ctx.onProgress?.(null, `Predicting ${kept.length.toLocaleString()} ${partition} row(s)…`);
      let rows: number[][];
      try {
        const common = {
          artifact: artifact!,
          headIndex: head!.index,
          signal: ctx.cancellationSignal,
          workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
          label: operationLabel("ml.evaluateModel"),
          onWaiting: (message: string) => ctx.onProgress?.(null, message),
          onProgress: (done: number, total: number) => ctx.onProgress?.(done / total, `Predicted ${done.toLocaleString()} of ${total.toLocaleString()} ${partition} row(s)`),
          onOutput: (text: string, level?: string) => ctx.onLog?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", text),
        };
        if (encoderRef) {
          // The encoder reads each text or picture (one at a time for a quantized one, remembering what it already read this session), and
          // the head scores the vectors in the worker as it would any row of numbers. A picture whose file is gone has no vector.
          ctx.onProgress?.(null, `Reading ${kept.length.toLocaleString()} ${partition} row(s) through ${encoderRef.modelId}…`);
          const encoded = await encodeRowsForHead({
            encoder: encoderRef,
            values: kept.map((k) => k.ref!),
            signal: ctx.cancellationSignal,
            onLoading: () => ctx.onProgress?.(null, `Loading ${encoderRef!.modelId}…`),
            onProgress: (p) => ctx.onProgress?.(p.total > 0 ? p.done / p.total : null, `Read ${p.done.toLocaleString()} of ${p.total.toLocaleString()} ${partition} row(s) through the encoder`),
          });
          const readable = kept.map((k, i) => ({ k, vector: encoded.vectors[i] })).filter((entry): entry is { k: (typeof kept)[number]; vector: number[] } => entry.vector !== null);
          if (readable.length === 0) return { ok: false, reason: `None of the ${kept.length.toLocaleString()} ${partition} pictures could be read: their files are not in this browser's storage.` };
          kept = readable.map((entry) => entry.k);
          rowsSummary.scored = kept.length;
          rowsSummary.excludedUnreadable = encoded.unreadable;
          rows = await predictRows({ ...common, features: readable.map((entry) => entry.vector) });
        } else {
          rows = images
            ? await predictImages({ ...common, projectId: config.projectId, refs: kept.map((k) => k.ref!) })
            : await predictRows({ ...common, features: kept.map((k) => featureColumns.map((c) => Number(c!.values[k.row]) || 0)) });
        }
      } catch (err) {
        if (err instanceof TfjsRunCancelled || err instanceof EncoderCancelled) return { ok: false, reason: "Cancelled." };
        return { ok: false, reason: `Prediction failed: ${err instanceof Error ? err.message : String(err)}`, transient: isTransientTfjsFailure(err) };
      }

      const keys = kept.map((k) => k.row);
      if (isRegression) {
        const actualValues = kept.map((k) => Number(k.label));
        const predictedValues = rows.map((row) => decodeRegression(row));
        return { ok: true, value: { partition, rows: rowsSummary, metrics: regressionMetrics(actualValues, predictedValues), predictions: tryBuildRowPredictions({ task: "regression", keys, actual: actualValues, predicted: predictedValues }) } };
      }
      // Binary models emit one sigmoid probability (index 1 is the second sorted label); multi-class ones a softmax row — the same encoding the
      // generated training code used for its labels.
      const actual = kept.map((k) => classNames.indexOf(String(k.label)));
      const decoded = rows.map((row) => decodeClassification(row, classNames));
      return {
        ok: true,
        value: {
          partition,
          rows: rowsSummary,
          metrics: classificationMetrics(actual, decoded.map((d) => d.index), classNames),
          scores: scoreSummary(decoded.map((d) => d.probabilities), actual, classNames),
          predictions: tryBuildRowPredictions({ task: "classification", classes: classNames, keys, actual, predicted: decoded.map((d) => d.index), scores: decoded.map((d) => d.probabilities) }),
        },
      };
    };

    // ── Every partition asked for ────────────────────────────────────────────
    const wanted = partitionsOf(config);
    const scored: ScoredPartition[] = [];
    const skipped: string[] = [];
    for (const partition of wanted) {
      const result = await scorePartition(partition);
      if (result.ok) {
        scored.push(result.value);
      } else if (result.empty && wanted.length > 1) {
        skipped.push(partition);
      } else {
        return fail(result.reason, result.transient);
      }
    }
    if (scored.length === 0) return fail("The data has no usable rows in any of the partitions asked for.");

    return finishEvaluation(ctx, { modelAsset, dataVersion, scored, skipped, head, classical, targetColumn, taskType });
  },
};
