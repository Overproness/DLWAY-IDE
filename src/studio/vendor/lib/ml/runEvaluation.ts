// Scoring a model a Model Builder run just trained, and leaving the same `evaluationRun` records a pipeline's Evaluate step leaves, so a model trained
// by hand can be compared with the others. A run is scored on the train, validation and test rows it used: from the data's "split" column when it
// has one, otherwise from the hold-out the neural-network script makes (the same text, the same seed, so the same rows), or from the partitions a
// classical script reports.
//
// Two entry points, one per kind of model:
//   recordNeuralRunEvaluations  a TF.js model the run kept in the browser: predicted in a worker, as the Evaluate step does
//   recordClassicalRun          a classical script's report: its model is saved and registered, then scored in place
//
// Neither throws: a run that cannot be scored (a model that reads images, a dataset with no usable rows) says why in the result, and the run
// itself is unaffected.

import { getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { featureMatrix } from "./recordRows";
import { track } from "@/lib/analytics/track";
import { asSeed } from "@/lib/repro/seed";
import { HOLD_OUT_FRACTION, holdOutPositions } from "@/lib/portable/data/split";
import { classificationMetrics, regressionMetrics } from "./metrics";
import { scoreSummary, type ScoreSummary } from "./scoreMetrics";
import { decodeClassification, decodeRegression } from "./predictions";
import { modelReadsImages, resolveModelHead } from "./modelHeads";
import type { ModelArtifactFile } from "./modelArtifact";
import { buildClassicalModelFile } from "./classical/file";
import { registerClassicalModel } from "./classical/register";
import { scoreClassicalRecords } from "./classical/score";
import { predictRows } from "@/lib/pipelines/ml/predictRows";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { savePartitions } from "./runPartitions";
import { tryBuildRowPredictions } from "./errors/rowPredictions";
import { predictionsHashOf, predictionsMetadata, putRowPredictions } from "./errors/store";
import { analyseInBackground } from "./errors/auto";
import type { RowPredictions } from "./errors/types";

export type RunPartition = "train" | "val" | "test";
type Row = Record<string, unknown>;

const PARTITIONS: RunPartition[] = ["train", "val", "test"];

/** The seed a neural run's script drew its hold-out from. It is kept on the run that made the model (its `splitSeed` when a group shared a split, else `runSeed`, else `seed`), not on the model. */
export function trainingSeedOf(projectId: string, model: Pick<ProjectAsset, "id" | "metadata">): number | undefined {
  const runId = model.metadata?.trainingRunId;
  const run = typeof runId === "string" ? getAsset(runId, projectId) : null;
  const settings = (run?.metadata?.hyperparams ?? model.metadata?.hyperparams ?? {}) as { splitSeed?: unknown; runSeed?: unknown; seed?: unknown };
  return asSeed(settings.splitSeed) ?? asSeed(settings.runSeed) ?? asSeed(settings.seed);
}

export interface PartitionedRows {
  train: number[];
  val: number[];
  test: number[];
  /** How the rows were divided, for the record. */
  basis: "split column" | "hold-out" | "reported by the script";
}

const isMissing = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Which rows are train, validation and test, as the neural-network script decided: the "split" column when the data has one; otherwise a fixed
 *  random hold-out of 20% for validation (a "val" split that is empty gets the same hold-out of the train rows). `holdOutColumn` is the label
 *  column to balance the hold-out on, or null for a number. */
export function partitionDatasetRows(records: readonly Row[], headers: readonly string[], holdOutColumn: string | null, seed?: number): PartitionedRows {
  const hasSplit = headers.includes("split");
  let train: number[] = [];
  let val: number[] = [];
  const test: number[] = [];
  records.forEach((row, i) => {
    if (!hasSplit) train.push(i);
    else if (String(row.split) === "train") train.push(i);
    else if (String(row.split) === "val") val.push(i);
    else if (String(row.split) === "test") test.push(i);
  });
  let basis: PartitionedRows["basis"] = hasSplit ? "split column" : "hold-out";
  if (val.length === 0) {
    // The script's own hold-out (HOLD_OUT_HELPER), as the page-safe copy lib/portable/data/split.ts keeps of it: this page's
    // Content-Security-Policy refuses eval, so running the helper's text here (as this did) failed in production builds. The tests of
    // split.ts hold the two to the same rows.
    const tagged = train.map((index) => ({ ...(holdOutColumn ? { [holdOutColumn]: records[index][holdOutColumn] } : {}), __index: index }));
    const held = holdOutPositions(tagged, holdOutColumn, HOLD_OUT_FRACTION, seed);
    train = tagged.filter((_, i) => !held.has(i)).map((r) => r.__index);
    val = tagged.filter((_, i) => held.has(i)).map((r) => r.__index);
    if (hasSplit) basis = "split column";
  }
  return { train, val, test, basis };
}

/** The id an evaluation made for a run has: the same model scored on the same part again replaces it. */
const evaluationId = (modelAssetId: string, partition: RunPartition): string => `evaluationRun-builder-${modelAssetId}-${partition}`;

interface PartitionScore {
  partition: RunPartition;
  rows: { scored: number; excludedMissingTarget: number; excludedUnknownLabel: number };
  metrics: ReturnType<typeof classificationMetrics> | ReturnType<typeof regressionMetrics>;
  scores?: ScoreSummary;
  /** What the model predicted for each scored row, kept beside the counts so the rows it got wrong can be listed (lib/ml/errors). */
  predictions?: RowPredictions;
}

async function writeEvaluations(
  projectId: string,
  model: ProjectAsset,
  scored: PartitionScore[],
  common: { taskType: string; targetColumn: string; algorithm?: string; basis: string; inputs: string[]; head?: string; datasetRows?: number },
): Promise<ProjectAsset[]> {
  const out: ProjectAsset[] = [];
  for (const part of scored) {
    const id = evaluationId(model.id, part.partition);
    const kept = part.predictions ? await putRowPredictions(projectId, part.predictions, predictionsHashOf(getAsset(id, projectId)?.metadata) ?? undefined) : null;
    const asset = upsertAsset(
      {
        id,
        type: "evaluationRun",
        name: `${model.name}${common.head ? ` [${common.head}]` : ""}: ${part.partition} evaluation`,
        status: "ready",
        module: "modelBuilder",
        inputs: [model.id, ...common.inputs],
        metadata: {
          source: "modelBuilder",
          partition: part.partition,
          taskType: common.taskType,
          targetColumn: common.targetColumn,
          ...(common.head ? { head: common.head } : {}),
          ...(common.algorithm ? { classical: true, algorithm: common.algorithm, engine: "classical" } : {}),
          modelAssetId: model.id,
          partitionBasis: common.basis,
          rows: part.rows,
          metrics: part.metrics,
          ...(part.scores ? { scores: part.scores } : {}),
          ...(kept ? predictionsMetadata(kept) : {}),
          // How many rows the data had, so a row's position can be trusted only on a dataset of the same size (see lib/ml/errors).
          ...(common.datasetRows !== undefined ? { datasetRows: common.datasetRows } : {}),
        },
      },
      projectId,
    );
    if (asset) out.push(asset);
  }
  analyseInBackground(projectId, out.map((asset) => asset.id));
  return out;
}

export interface RunEvaluationResult {
  ok: boolean;
  /** Why nothing was scored, or a note about what was left out. */
  message: string;
  evaluations: ProjectAsset[];
  model?: ProjectAsset;
}

// ---- a classical script's report -------------------------------------------------------------------------------------------------------------

export interface ClassicalRunInput {
  projectId: string;
  /** What the script passed to dlway.reportMetrics. */
  payload: unknown;
  /** The rows the script was given, in order. */
  records: readonly Row[];
  name: string;
  /** The graph and dataset assets the run came from, to link the model to. */
  inputs?: string[];
  targetColumn?: string;
}

export async function recordClassicalRun(input: ClassicalRunInput): Promise<RunEvaluationResult> {
  const payload = input.payload as { model?: unknown; algorithm?: unknown; targetColumn?: unknown; partitions?: { train?: number[]; val?: number[]; test?: number[] } } | null;
  const none = (message: string): RunEvaluationResult => ({ ok: false, message, evaluations: [] });
  if (!payload || typeof payload !== "object" || !payload.model) return none("The script did not hand back its fitted model, so there is nothing to save or score.");
  const target = (typeof payload.targetColumn === "string" ? payload.targetColumn : input.targetColumn) ?? "";
  if (!target) return none("The script did not say which column it predicts.");

  const train = payload.partitions?.train ?? [];
  const built = buildClassicalModelFile(payload, { name: input.name, targetColumn: target, trainRows: train.length });
  if (!built.ok) return none(built.message);
  const file = built.file;

  // The same model trained again on the same rows with the same seed is the same file: reuse its asset instead of adding a copy.
  const registered = await registerClassicalModel(input.projectId, file, { module: "modelBuilder", inputs: input.inputs ?? [], reuseExisting: true, metadata: { source: "run" } });
  if (!registered) return none("The model could not be registered in the project.");
  track("model_trained", { kind: "classical" });
  let modelAsset = registered.asset;
  // The script's own split is kept with the model, so it can be explained later on the rows it did not learn from.
  if (payload.partitions) {
    await savePartitions(input.projectId, modelAsset.id, { train: payload.partitions.train ?? [], val: payload.partitions.val ?? [], test: payload.partitions.test ?? [] }, input.records.length);
    modelAsset = getAsset(modelAsset.id, input.projectId) ?? modelAsset;
  }

  const classes = file.classes ?? [];
  const regression = file.task === "regression";
  const scored: PartitionScore[] = [];
  for (const partition of PARTITIONS) {
    const indices = payload.partitions?.[partition] ?? [];
    if (indices.length === 0) continue;
    let excludedMissingTarget = 0;
    let excludedUnknownLabel = 0;
    const kept: Row[] = [];
    const keptAt: number[] = [];
    for (const index of indices) {
      const row = input.records[index];
      if (!row) continue;
      const value = row[target];
      if (isMissing(value)) excludedMissingTarget++;
      else if (regression ? Number.isNaN(Number(value)) : !classes.includes(String(value))) excludedUnknownLabel++;
      else {
        kept.push(row);
        keptAt.push(index);
      }
    }
    if (kept.length === 0) continue;
    const result = scoreClassicalRecords(file, kept);
    const rows = { scored: kept.length, excludedMissingTarget, excludedUnknownLabel };
    if (result.task === "regression") {
      const actualValues = kept.map((r) => Number(r[target]));
      scored.push({ partition, rows, metrics: regressionMetrics(actualValues, result.values), predictions: tryBuildRowPredictions({ task: "regression", keys: keptAt, actual: actualValues, predicted: result.values }) });
    } else {
      const actual = kept.map((r) => classes.indexOf(String(r[target])));
      scored.push({
        partition,
        rows,
        metrics: classificationMetrics(actual, result.predicted, classes),
        scores: scoreSummary(result.probabilities, actual, classes),
        predictions: tryBuildRowPredictions({ task: "classification", classes, keys: keptAt, actual, predicted: result.predicted, scores: result.probabilities }),
      });
    }
  }
  if (scored.length === 0) return { ok: false, message: "The model was saved, but there were no usable rows to score it on.", evaluations: [], model: modelAsset };

  const evaluations = await writeEvaluations(input.projectId, modelAsset, scored, {
    taskType: file.task,
    targetColumn: target,
    algorithm: file.algorithm,
    basis: "reported by the script",
    inputs: input.inputs ?? [],
    datasetRows: input.records.length,
  });
  return { ok: true, message: `Scored on ${scored.map((s) => s.partition).join(", ")}.${built.note ? ` ${built.note}` : ""}`, evaluations, model: modelAsset };
}

// ---- a neural network the run kept ---------------------------------------------------------------------------------------------------------

export interface NeuralRunInput {
  projectId: string;
  /** The model's asset, as keepTrainedModel registered it. */
  modelAssetId: string;
  artifact: ModelArtifactFile;
  records: readonly Row[];
  headers: readonly string[];
  inputs?: string[];
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  /** Predicts on this thread instead of in a worker, for a caller that already holds the model (a run read back from the project folder). The rows are
   *  the feature rows in order; the result is the model's output row for each. */
  predict?: (features: number[][], headIndex: number) => Promise<number[][]>;
  onProgress?: (message: string) => void;
}

export async function recordNeuralRunEvaluations(input: NeuralRunInput): Promise<RunEvaluationResult> {
  const none = (message: string): RunEvaluationResult => ({ ok: false, message, evaluations: [] });
  const model = getAsset(input.modelAssetId, input.projectId);
  if (!model) return none("The model's asset is gone.");
  const { artifact } = input;
  if (modelReadsImages(artifact) || artifact.encoder) return none("A model that reads images or an encoder's vectors is scored with an Evaluate step in a pipeline.");
  const featureNames = artifact.featureNames;
  if (!featureNames?.length) return none("The model does not record which columns feed it, so it cannot be scored.");
  const resolved = resolveModelHead({ artifact, metadata: model.metadata ?? {}, modelName: model.name });
  if (!resolved.ok) return none(resolved.message);
  const head = resolved.head;
  const targetColumn = head.targetColumn;
  if (!targetColumn) return none("The model does not record what it predicts, so it cannot be scored.");
  const regression = head.taskType === "regression";
  const holdOutColumn = (artifact.heads?.find((h) => h.taskType !== "regression")?.targetColumn ?? (regression ? null : targetColumn)) || null;
  const partitions = partitionDatasetRows(input.records, input.headers, holdOutColumn, trainingSeedOf(input.projectId, model));
  if (!input.headers.includes(targetColumn)) return none(`The data has no "${targetColumn}" column, which the model predicts.`);

  const scored: PartitionScore[] = [];
  for (const partition of PARTITIONS) {
    const indices = partitions[partition];
    let excludedMissingTarget = 0;
    let excludedUnknownLabel = 0;
    const kept: { row: Row; label: string | number; index: number }[] = [];
    for (const index of indices) {
      const row = input.records[index];
      const value = row[targetColumn];
      if (isMissing(value)) excludedMissingTarget++;
      else if (regression ? Number.isNaN(Number(value)) : !head.classNames.includes(String(value))) excludedUnknownLabel++;
      else kept.push({ row, label: value as string | number, index });
    }
    if (kept.length === 0) continue;
    input.onProgress?.(`Scoring the ${partition} rows…`);
    let outputs: number[][];
    try {
      const features = await featureMatrix(input.records, kept.map((k) => k.index), featureNames);
      outputs = input.predict
        ? await input.predict(features, head.index)
        : await predictRows({ artifact, headIndex: head.index, signal: input.signal, workerFactory: input.workerFactory, label: "Scoring a trained model", features });
    } catch (err) {
      return none(`Scoring the ${partition} rows failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const rows = { scored: kept.length, excludedMissingTarget, excludedUnknownLabel };
    if (regression) {
      const actualValues = kept.map((k) => Number(k.label));
      const predictedValues = outputs.map((o) => decodeRegression(o));
      scored.push({ partition, rows, metrics: regressionMetrics(actualValues, predictedValues), predictions: tryBuildRowPredictions({ task: "regression", keys: kept.map((k) => k.index), actual: actualValues, predicted: predictedValues }) });
    } else {
      const actual = kept.map((k) => head.classNames.indexOf(String(k.label)));
      const decoded = outputs.map((o) => decodeClassification(o, head.classNames));
      scored.push({
        partition,
        rows,
        metrics: classificationMetrics(actual, decoded.map((d) => d.index), head.classNames),
        scores: scoreSummary(decoded.map((d) => d.probabilities), actual, head.classNames),
        predictions: tryBuildRowPredictions({ task: "classification", classes: head.classNames, keys: kept.map((k) => k.index), actual, predicted: decoded.map((d) => d.index), scores: decoded.map((d) => d.probabilities) }),
      });
    }
  }
  if (scored.length === 0) return none("There were no usable rows to score the model on.");
  const evaluations = await writeEvaluations(input.projectId, model, scored, {
    taskType: head.taskType,
    targetColumn,
    basis: partitions.basis,
    inputs: input.inputs ?? [],
    datasetRows: input.records.length,
    ...(head.multi && head.name ? { head: head.name } : {}),
  });
  return { ok: true, message: `Scored on ${scored.map((s) => s.partition).join(", ")}.`, evaluations, model };
}
