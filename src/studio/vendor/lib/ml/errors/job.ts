// Working out the error analysis of one evaluation record: its kept predictions, the features of the same rows (when the open dataset is the one the
// evaluation read), then `analyseErrors`, kept with the record so the next look is instant. Called from a job in the job centre.

import { getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { analyseErrors, analysisHighlights, type ErrorAnalysis } from "./analyze";
import { featureColumns, rowsForKeys } from "./features";
import { readErrorsPolicy, sensitiveColumns, type SensitiveColumn } from "./sensitive";
import { loadErrorAnalysis, loadRowPredictions, predictionsHashOf, putErrorAnalysis } from "./store";
import type { FeatureColumn, RowPredictions } from "./types";

type Row = Record<string, unknown>;

export interface DatasetRows {
  headers: readonly string[];
  records: readonly Row[];
  /** The Data Hub version these rows are, when known. */
  versionId?: string;
}

/** Whether a row's position in an evaluation means the same row in this dataset: the same data version, or (for a run made in the Builder) the same number of rows. */
export function datasetMatchesEvaluation(metadata: Record<string, unknown> | undefined, dataset: DatasetRows | null | undefined): boolean {
  if (!dataset) return false;
  const version = metadata?.dataVersionId;
  if (typeof version === "string" && dataset.versionId) return version === dataset.versionId;
  const rows = metadata?.datasetRows;
  return typeof rows === "number" && rows === dataset.records.length;
}

export interface EvaluationChoice {
  id: string;
  name: string;
  modelAssetId: string;
  partition: string;
  taskType: string;
  rows: number;
  evaluatedAt: number;
  /** False for an evaluation made before per-row predictions were kept, or when storage was unavailable. */
  hasPredictions: boolean;
  /** An analysis is already kept for these predictions. */
  analysed: boolean;
}

interface AssetLike {
  id: string;
  name: string;
  type: string;
  createdAt?: number;
  updatedAt?: number;
  metadata?: Record<string, unknown>;
}

const PART_ORDER: Record<string, number> = { test: 0, val: 1, train: 2 };

/** The evaluations of a project that error analysis can be opened on, test partitions first, newest first. */
export function evaluationChoices(assets: readonly AssetLike[]): EvaluationChoice[] {
  const out: EvaluationChoice[] = [];
  for (const asset of assets) {
    if (asset.type !== "evaluationRun") continue;
    const m = asset.metadata ?? {};
    if (typeof m.modelAssetId !== "string" || typeof m.partition !== "string") continue;
    const scored = (m.rows as { scored?: unknown } | undefined)?.scored;
    out.push({
      id: asset.id,
      name: asset.name,
      modelAssetId: m.modelAssetId,
      partition: m.partition,
      taskType: String(m.taskType ?? ""),
      rows: typeof scored === "number" ? scored : 0,
      evaluatedAt: asset.updatedAt ?? asset.createdAt ?? 0,
      hasPredictions: predictionsHashOf(m) !== null,
      analysed: predictionsHashOf(m) !== null && m.errorAnalysisFor === predictionsHashOf(m),
    });
  }
  return out.sort((a, b) => (PART_ORDER[a.partition] ?? 9) - (PART_ORDER[b.partition] ?? 9) || b.evaluatedAt - a.evaluatedAt);
}

/** What the kept analysis of an evaluation says is worth a look; empty when there is none, or it is of other predictions. */
export function errorHighlightsOf(metadata: Record<string, unknown> | undefined): string[] {
  if (!metadata || metadata.errorAnalysisFor !== predictionsHashOf(metadata) || !Array.isArray(metadata.errorHighlights)) return [];
  return metadata.errorHighlights.filter((entry): entry is string => typeof entry === "string");
}

export interface AnalyseEvaluationInput {
  projectId: string;
  evaluationId: string;
  /** The rows open in the Builder (or loaded another way). Used for slices and to show row values, only when they are the rows the evaluation read. */
  dataset?: DatasetRows | null;
  /** Work it out again even when an analysis is kept. */
  force?: boolean;
  onStage?: (message: string) => void;
}

export interface EvaluationErrors {
  /** The evaluation record (or, for a Research run, its stand-in: the run's id and name). */
  asset: Pick<ProjectAsset, "id" | "name" | "metadata">;
  predictions: RowPredictions;
  analysis: ErrorAnalysis;
  /** Typed input columns of the analysed rows (parallel to the predictions); empty when the dataset is not the one the evaluation read. */
  features: FeatureColumn[];
  /** The open rows are the rows the evaluation read, so a row's values can be shown, saved and explained (even when no column is one a slice can be made from). */
  rowsMatch: boolean;
  /** Why there are no features (and so no slices), or null. */
  featureNote: string | null;
  /** Input columns that describe people in ways that need care, and whether the project lets the slices look through them. */
  sensitive: SensitiveColumn[];
  sensitiveInSlices: boolean;
  fromCache: boolean;
}

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function analyseEvaluation(input: AnalyseEvaluationInput): Promise<EvaluationErrors> {
  const asset = getAsset(input.evaluationId, input.projectId);
  if (!asset || asset.type !== "evaluationRun") throw new Error("That evaluation is gone from the project.");
  input.onStage?.("Reading the predictions…");
  const predictions = await loadRowPredictions(input.projectId, asset.metadata);
  if (!predictions) {
    throw new Error(predictionsHashOf(asset.metadata) ? "The kept predictions of this evaluation could not be read. Evaluate the model again." : "This evaluation was made before per-row predictions were kept (or this browser could not store them). Evaluate the model again to open its errors.");
  }

  const target = typeof asset.metadata.targetColumn === "string" ? asset.metadata.targetColumn : "";
  let features: FeatureColumn[] = [];
  let featureNote: string | null = null;
  const rowsMatch = !!input.dataset && datasetMatchesEvaluation(asset.metadata, input.dataset);
  if (!input.dataset) featureNote = "Open the dataset the model was evaluated on to see the rows' values and to look for failure slices.";
  else if (!rowsMatch) featureNote = "The open dataset is not the one this model was evaluated on, so row values and failure slices are not shown. Open the dataset it was evaluated on.";
  else {
    input.onStage?.("Reading the rows…");
    const rows = rowsForKeys(input.dataset.records, predictions.keys, predictions.keyKind);
    features = featureColumns(rows, input.dataset.headers, { exclude: [target, "split", "media_ref"] });
    if (features.length === 0) featureNote = "The dataset has no input column a slice could be built from.";
  }

  // Columns about people are looked through for slices only when the project allows it (M13 §3.4).
  const sensitive = features.length > 0 ? sensitiveColumns(features, groupRolesOf(input.dataset?.versionId)) : [];
  const { sensitiveInSlices } = sensitive.length > 0 ? await readErrorsPolicy(input.projectId) : { sensitiveInSlices: false };
  const sensitiveSlices: ErrorAnalysis["sensitiveSlices"] = sensitive.length === 0 ? "none" : sensitiveInSlices ? "included" : "left-out";
  const sliceFeatures = sensitiveSlices === "left-out" ? features.filter((f) => !sensitive.some((s) => s.name === f.name)) : features;
  const extra = { sensitive, sensitiveInSlices };

  if (!input.force) {
    const cached = await loadErrorAnalysis(input.projectId, asset.metadata);
    // An analysis made without features is made again once features are available, so the slices appear; and again when it looked through other columns than the setting now allows.
    const samePolicy = sensitive.length === 0 || cached?.sensitiveSlices === sensitiveSlices;
    if (cached && (cached.slices !== null || features.length === 0) && samePolicy) return { asset, predictions, analysis: cached, features, rowsMatch, featureNote, ...extra, fromCache: true };
  }

  input.onStage?.("Looking for where the model fails…");
  await yieldToUi();
  const analysis: ErrorAnalysis = { ...analyseErrors(predictions, sliceFeatures), sensitiveSlices };
  const hash = predictionsHashOf(asset.metadata);
  if (hash) {
    const previous = typeof asset.metadata.errorAnalysisHash === "string" ? asset.metadata.errorAnalysisHash : undefined;
    const fields = await putErrorAnalysis(input.projectId, analysis, hash, previous);
    // What is worth a look, kept as words so a list of runs can say it without reading the analysis.
    if (fields) upsertAsset({ id: asset.id, type: asset.type, name: asset.name, module: asset.module, status: asset.status, metadata: { ...fields, errorHighlights: analysisHighlights(analysis).slice(0, 3) } }, input.projectId);
  }
  return { asset: getAsset(asset.id, input.projectId) ?? asset, predictions, analysis, features, rowsMatch, featureNote, ...extra, fromCache: false };
}

/** The columns the dataset's schema gives the role "group", for the version these rows came from. */
function groupRolesOf(versionId: string | undefined): string[] {
  if (!versionId) return [];
  const state = useDatasetStore.getState();
  const datasetId = state.versions[versionId]?.datasetId;
  const roles = datasetId ? state.datasets[datasetId]?.mlSchema?.roles : undefined;
  return (roles ?? []).filter((r) => r.role === "group").map((r) => r.name);
}
