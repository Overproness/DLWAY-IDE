// Explaining a model of the open project from start to finish: find the model, choose the rows to explain and the rows that stand for the data,
// run SHAP or permutation importance, show a one-hot set as one feature when asked, and keep the result with the project (./record.ts).
//
// The rows come from the dataset the person has open. A model's own split is used when it is known: the one a classical script reported (kept
// by lib/ml/runPartitions.ts), or the data's "split" column, or the same hold-out the neural-network script makes (lib/ml/runEvaluation.ts).
// Explaining happens on rows the model did not train on (test, else validation), against train rows as the background; a model whose data
// has no rows to hold out is explained on its train rows, and the result says so.

import { getAsset, getAssetsByType, type ProjectAsset } from "@/lib/project-store";
import { partitionDatasetRows, trainingSeedOf, type PartitionedRows } from "../runEvaluation";
import { loadPartitions } from "../runPartitions";
import { isClassicalModelAsset, loadClassicalModelOfAsset } from "../classical/register";
import { SCORABLE_ALGORITHMS } from "../classical/score";
import type { ClassicalAlgorithm, ClassicalModelFile } from "../classical/types";
import { browserModelPath, isBrowserModelAsset, readBrowserModelArtifact } from "../browserModels";
import type { ModelArtifactFile } from "../modelArtifact";
import { modelReadsImages, resolveModelHead } from "../modelHeads";
import { encodeRecord } from "../classical/score";
import { explainClassical, defaultPositive, permutationForClassical, limeForClassical, counterfactualsForClassical, type ClassicalCounterfactuals, type ClassicalLimeExplanation } from "./classical";
import { estimateClassical, estimateNeural, measurePredictionRate, methodOfClassical, presetBlock, type ExplainEstimate } from "./estimate";
import { explainNeural, permutationForNeural } from "./neural";
import { pictureEncoderOf } from "./pictureHead";
import { textEncoderOf } from "./textHead";
import { detectOneHotGroups, groupExplanation, groupsForPermutation, type FeatureGroup } from "./grouping";
import { SHAP_PRESETS, type PermutationResult, type ShapExplanation, type ShapPreset } from "./types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";

type Row = Record<string, unknown>;

export type ExplainPart = "test" | "val" | "train";

export interface ExplainableModel {
  id: string;
  name: string;
  /** "text-head": a head tuned on a text encoder, explained word by word (./textHead.ts); "picture-head": a head on a picture encoder, explained by region
   *  (./pictureHead.ts). Neither is explained on the rows of a table. */
  kind: "classical" | "neural" | "images" | "text-head" | "picture-head";
  /** "Random forest", "Neural network", "Image model", "Head on a text encoder". */
  algorithm: string;
  targetColumn: string;
  classNames: string[];
  taskType: string;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** The models of a project that can be explained: scorable classical models, tabular networks, image models and heads on a text or a picture encoder kept in the browser. Newest first. */
export function listExplainableModels(projectId: string): ExplainableModel[] {
  const out: ExplainableModel[] = [];
  for (const asset of getAssetsByType("modelArtifact", projectId)) {
    const meta = asset.metadata ?? {};
    const classNames = Array.isArray(meta.classNames) ? (meta.classNames as unknown[]).map(String) : [];
    // A head on a text encoder reads one text, not the columns of a table, so it needs no target column and is explained on its own screen.
    if (isBrowserModelAsset(asset) && textEncoderOf(asset)) {
      out.push({ id: asset.id, name: asset.name, kind: "text-head", algorithm: "Head on a text encoder", targetColumn: text(meta.targetColumn) ?? "", classNames, taskType: String(meta.taskType ?? "") });
      continue;
    }
    // A head on a picture encoder reads one picture, and is explained on its own screen, by region.
    if (isBrowserModelAsset(asset) && pictureEncoderOf(asset)) {
      out.push({ id: asset.id, name: asset.name, kind: "picture-head", algorithm: "Head on a picture encoder", targetColumn: text(meta.targetColumn) ?? "", classNames, taskType: String(meta.taskType ?? "") });
      continue;
    }
    const targetColumn = text(meta.targetColumn);
    if (!targetColumn) continue;
    if (isClassicalModelAsset(asset)) {
      if (!SCORABLE_ALGORITHMS.has(meta.algorithm as ClassicalAlgorithm)) continue;
      out.push({ id: asset.id, name: asset.name, kind: "classical", algorithm: String(meta.algorithm).replace(/_/g, " "), targetColumn, classNames, taskType: String(meta.taskType ?? "") });
    } else if (isBrowserModelAsset(asset)) {
      const modality = meta.modality as { input?: string } | undefined;
      // A model that reads pictures is explained by where it looks (./image), not by SHAP over feature columns.
      if (modality?.input === "image") {
        out.push({ id: asset.id, name: asset.name, kind: "images", algorithm: "Image model", targetColumn, classNames, taskType: String(meta.taskType ?? "") });
        continue;
      }
      out.push({ id: asset.id, name: asset.name, kind: "neural", algorithm: "Neural network", targetColumn, classNames, taskType: String(meta.taskType ?? "") });
    }
  }
  return out;
}

export interface ExplainData {
  headers: readonly string[];
  records: readonly Row[];
}

export interface ChosenRows {
  /** The rows explained, and the part of the data they are. */
  explain: Row[];
  part: ExplainPart;
  /** The rows standing for the data. */
  background: Row[];
  /** True when the explained rows are rows the model learned from (the data had nothing held out). */
  trainedOn: boolean;
  basis: PartitionedRows["basis"] | "saved with the model";
  counts: { train: number; val: number; test: number };
}

/** Which rows are which, and the rows to explain and to use as background. `wanted` is a part to use; the first part that has rows is used when it has none. */
export async function chooseRows(projectId: string, model: ProjectAsset, data: ExplainData, targetColumn: string, regression: boolean, wanted?: ExplainPart): Promise<ChosenRows> {
  const saved = await loadPartitions(projectId, model, data.records.length);
  const partitions = saved ? { ...saved, basis: "saved with the model" as const } : partitionDatasetRows(data.records, data.headers, regression ? null : targetColumn, trainingSeedOf(projectId, model));
  const pick = (indices: number[]): Row[] => indices.map((i) => data.records[i]).filter(Boolean) as Row[];
  const order: ExplainPart[] = wanted ? [wanted, ...(["test", "val", "train"] as const).filter((p) => p !== wanted)] : ["test", "val", "train"];
  const part = order.find((p) => partitions[p].length > 0) ?? "train";
  const train = pick(partitions.train);
  return {
    explain: part === "train" ? train : pick(partitions[part]),
    part,
    // With nothing held out the model is explained on rows it learned from, and those are the background too.
    background: train.length > 0 ? train : pick(partitions[part]),
    trainedOn: part === "train",
    basis: partitions.basis,
    counts: { train: partitions.train.length, val: partitions.val.length, test: partitions.test.length },
  };
}

export interface ExplainJob {
  projectId: string;
  modelAssetId: string;
  data: ExplainData;
  part?: ExplainPart;
  preset: ShapPreset;
  /** The class a classifier's explanation is about. */
  positiveClass?: string;
  /** Explain these rows (positions among the rows being explained) instead of a sample: a row asked for after the sample was explained. The background is the sample's. */
  rowsAt?: number[];
  /** Explain exactly these rows (a failing row, or the rows of a slice) instead of rows of a part of the data. The background is the same train rows. */
  records?: Row[];
  /** Show the columns of a one-hot encoding as one feature. */
  groupOneHot: boolean;
  /** A neural network's SHAP values: expected gradients (the default, fast) or Kernel SHAP (slower, works for any network). */
  neuralMethod?: "gradients" | "kernel";
  seed?: number;
  /** Permutation importance: shuffles per feature. */
  repeats?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  workerFactory?: () => TfjsWorkerLike;
}

interface Loaded {
  asset: ProjectAsset;
  classical?: ClassicalModelFile;
  neural?: { artifact: ModelArtifactFile; headTarget: string; classNames: string[]; regression: boolean };
  features: string[];
  targetColumn: string;
  classNames: string[];
  regression: boolean;
}

async function loadModel(job: Pick<ExplainJob, "projectId" | "modelAssetId">): Promise<Loaded> {
  const asset = getAsset(job.modelAssetId, job.projectId);
  if (!asset) throw new Error("The model is gone from this project.");
  if (isClassicalModelAsset(asset)) {
    const file = await loadClassicalModelOfAsset(job.projectId, asset.id);
    if (!file) throw new Error("The model's stored copy is gone, so it cannot be explained. Train it again.");
    return { asset, classical: file, features: file.encoding.headers, targetColumn: file.targetColumn, classNames: file.classes ?? [], regression: file.task === "regression" };
  }
  if (isBrowserModelAsset(asset)) {
    const artifact = await readBrowserModelArtifact(job.projectId, browserModelPath(asset.id));
    if (!artifact) throw new Error("The model's stored copy is gone, so it cannot be explained. Train it again.");
    if (modelReadsImages(artifact) || artifact.encoder) throw new Error("A model that reads images or an encoder's vectors is not explained here.");
    // Token ids say nothing a person can read, and without the tokeniser that made them they cannot be turned back into words.
    if (artifact.modality?.input === "text") throw new Error("This model reads token ids rather than columns, and records no tokeniser, so an explanation of its inputs would be about positions in a sequence, not words. It is not explained here; a head on a text encoder (Fine-Tune) is explained word by word.");
    const resolved = resolveModelHead({ artifact, metadata: asset.metadata ?? {}, modelName: asset.name });
    if (!resolved.ok) throw new Error(resolved.message);
    const head = resolved.head;
    if (!head.targetColumn) throw new Error("The model does not record what it predicts.");
    return {
      asset,
      neural: { artifact, headTarget: head.targetColumn, classNames: head.classNames, regression: head.taskType === "regression" },
      features: artifact.featureNames ?? [],
      targetColumn: head.targetColumn,
      classNames: head.classNames,
      regression: head.taskType === "regression",
    };
  }
  throw new Error("That model cannot be explained.");
}

/** What the person can choose before running: the classes of a classifier, the one-hot sets in the data, and how the rows divide. */
export interface ExplainSetup {
  classNames: string[];
  regression: boolean;
  /** The class chosen when none is: the rarer one. */
  defaultClass: string;
  groups: FeatureGroup[];
  features: string[];
  missingColumns: string[];
  rows: Pick<ChosenRows, "part" | "trainedOn" | "basis" | "counts">;
  /** The classical algorithm ("knn", "random_forest_classifier"), or "neural_network". */
  algorithm: string;
  /** How many rows there are to explain a sample of. */
  rowsAvailable: number;
  /** What each setting costs, said before anything runs. */
  estimates: Record<ShapPreset, ExplainEstimate>;
  /** Settings not on offer for this model, with the reason. */
  presetBlocks: Partial<Record<ShapPreset, string>>;
}

export async function describeSetup(job: Pick<ExplainJob, "projectId" | "modelAssetId" | "data" | "part" | "neuralMethod">): Promise<ExplainSetup> {
  const loaded = await loadModel(job);
  const chosen = await chooseRows(job.projectId, loaded.asset, job.data, loaded.targetColumn, loaded.regression, job.part);
  const missingColumns = [...loaded.features, loaded.targetColumn].filter((c) => !job.data.headers.includes(c));
  const algorithm = loaded.classical ? loaded.classical.algorithm : "neural_network";
  const trainRows = chosen.counts.train;
  const presets = Object.keys(SHAP_PRESETS) as ShapPreset[];
  // The time is measured on this computer for a classical model that needs Kernel SHAP (an exact method has nothing to time).
  const rate =
    loaded.classical && methodOfClassical(loaded.classical) === "kernel-shap" && missingColumns.length === 0
      ? measurePredictionRate(loaded.classical, chosen.explain.slice(0, 400).map((r) => encodeRecord(loaded.classical!.encoding, r)))
      : null;
  const estimates = Object.fromEntries(
    presets.map((preset) => [
      preset,
      loaded.classical
        ? estimateClassical({ file: loaded.classical, preset, rowsAvailable: chosen.explain.length, trainRows, rate })
        : estimateNeural({ preset, method: job.neuralMethod ?? "gradients", features: loaded.features.length, rowsAvailable: chosen.explain.length, trainRows }),
    ]),
  ) as Record<ShapPreset, ExplainEstimate>;
  const presetBlocks: Partial<Record<ShapPreset, string>> = {};
  for (const preset of presets) {
    const reason = presetBlock(algorithm, trainRows, preset);
    if (reason) presetBlocks[preset] = reason;
  }
  return {
    algorithm,
    rowsAvailable: chosen.explain.length,
    estimates,
    presetBlocks,
    classNames: loaded.classNames,
    regression: loaded.regression,
    defaultClass: loaded.classical ? defaultPositive(loaded.classical, chosen.explain) : loaded.classNames[loaded.classNames.length - 1] ?? "",
    groups: detectOneHotGroups(loaded.features, chosen.explain.slice(0, 2000)),
    features: loaded.features,
    missingColumns,
    rows: { part: chosen.part, trainedOn: chosen.trainedOn, basis: chosen.basis, counts: chosen.counts },
  };
}

async function prepare(job: ExplainJob) {
  const loaded = await loadModel(job);
  const missing = [...loaded.features, loaded.targetColumn].filter((c) => !job.data.headers.includes(c));
  if (missing.length > 0) throw new Error(`The open dataset has no ${missing.map((m) => `"${m}"`).join(", ")} column${missing.length > 1 ? "s" : ""}, which this model reads. Choose the dataset it was trained on.`);
  const split = await chooseRows(job.projectId, loaded.asset, job.data, loaded.targetColumn, loaded.regression, job.part);
  const chosen = job.records ? { ...split, explain: job.records } : split;
  if (chosen.explain.length === 0) throw new Error("The dataset has no rows to explain.");
  const blocked = presetBlock(loaded.classical?.algorithm, chosen.counts.train, job.preset);
  if (blocked) throw new Error(blocked);
  const groups = job.groupOneHot ? detectOneHotGroups(loaded.features, chosen.explain.slice(0, 2000)) : [];
  return { loaded, chosen, groups };
}

/** SHAP values for the model on the open dataset. */
export async function explainModel(job: ExplainJob): Promise<{ explanation: ShapExplanation; rows: ChosenRows; model: ProjectAsset }> {
  const { loaded, chosen, groups } = await prepare(job);
  const common = { records: chosen.explain, background: chosen.background, positiveClass: job.positiveClass, preset: job.preset, seed: job.seed, rowsAt: job.rowsAt, signal: job.signal, onProgress: job.onProgress };
  const explanation = loaded.classical
    ? await explainClassical(loaded.classical, common)
    : await explainNeural({ ...common, artifact: loaded.neural!.artifact, modelName: loaded.asset.name, metadata: loaded.asset.metadata, workerFactory: job.workerFactory, method: job.neuralMethod });
  const grouped = groupExplanation(explanation, groups);
  return { explanation: { ...grouped, settings: { ...grouped.settings, preset: job.preset } }, rows: chosen, model: loaded.asset };
}

/** Permutation importance for the model on the open dataset (never on the train rows unless nothing was held out). */
export async function permutationOfModel(job: ExplainJob): Promise<{ result: PermutationResult; rows: ChosenRows; model: ProjectAsset }> {
  const { loaded, chosen, groups } = await prepare(job);
  const lists = groups.length > 0 ? groupsForPermutation(loaded.features, groups) : undefined;
  const common = { records: chosen.explain, positiveClass: job.positiveClass, preset: job.preset, seed: job.seed, repeats: job.repeats, groups: lists, signal: job.signal, onProgress: job.onProgress };
  const result = loaded.classical
    ? await permutationForClassical(loaded.classical, common)
    : await permutationForNeural({ ...common, artifact: loaded.neural!.artifact, modelName: loaded.asset.name, metadata: loaded.asset.metadata, workerFactory: job.workerFactory });
  return { result, rows: chosen, model: loaded.asset };
}

export interface LocalExplainJob {
  projectId: string;
  modelAssetId: string;
  data: ExplainData;
  part?: ExplainPart;
  positiveClass?: string;
  /** The row to explain, by its place among the rows being explained. */
  rowAt: number;
  seed?: number;
}

/** A local surrogate (LIME) of a classical model around one row of the open dataset. */
export async function limeOfModel(job: LocalExplainJob & { samples?: number }): Promise<ClassicalLimeExplanation> {
  const { loaded, chosen } = await localSetup(job);
  return limeForClassical(loaded, { record: chosen.explain[job.rowAt], background: chosen.background, positiveClass: job.positiveClass, samples: job.samples, seed: job.seed });
}

/** What would change a classical model's answer for one row of the open dataset. */
export async function counterfactualsOfModel(job: LocalExplainJob & { threshold?: number; maxChanges?: number; count?: number }): Promise<ClassicalCounterfactuals> {
  const { loaded, chosen } = await localSetup(job);
  return counterfactualsForClassical(loaded, { record: chosen.explain[job.rowAt], background: chosen.background, positiveClass: job.positiveClass, threshold: job.threshold, maxChanges: job.maxChanges, count: job.count });
}

async function localSetup(job: LocalExplainJob): Promise<{ loaded: ClassicalModelFile; chosen: ChosenRows }> {
  const loaded = await loadModel(job);
  if (!loaded.classical) throw new Error("A local surrogate and counterfactuals are offered for classical models. For a neural network, use SHAP.");
  const missing = [...loaded.features, loaded.targetColumn].filter((c) => !job.data.headers.includes(c));
  if (missing.length > 0) throw new Error(`The open dataset has no ${missing.map((m) => `"${m}"`).join(", ")} column, which this model reads.`);
  const chosen = await chooseRows(job.projectId, loaded.asset, job.data, loaded.targetColumn, loaded.regression, job.part);
  if (!chosen.explain[job.rowAt]) throw new Error("That row is not among the rows being explained.");
  return { loaded: loaded.classical, chosen };
}
