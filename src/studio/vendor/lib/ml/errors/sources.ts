// Where an error analysis opened from outside the Model Builder gets its rows, and which evaluations can be set beside one another.
//
// The Builder's Errors tab reads the dataset that is open. A pipeline run, a line of the Experiments table and a Research run have no open dataset, so the rows are read from the version the
// evaluation (or the training run behind the model) recorded, or, for Research, from the data file frozen with the generation the run was made from.

import { sensitiveColumns } from "./sensitive";
import { parseDelimited } from "@/lib/dataHub/parse/csv";
import { trainedOn } from "@/lib/deploy/lineage";
import { get } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { getAsset, getAssetsByType, type ProjectAsset } from "@/lib/project-store";
import { currentDataRows } from "@/lib/repro/verify/data";
import type { GenerationManifest, ResearchRun } from "@/lib/research/types";
import { analyseErrors } from "./analyze";
import { compareModels, type Disagreements } from "./disagreements";
import { featureColumns, rowsForKeys } from "./features";
import { evaluationChoices, type DatasetRows, type EvaluationChoice, type EvaluationErrors } from "./job";
import { tryBuildRowPredictions } from "./rowPredictions";
import type { RowPredictions } from "./types";

type Row = Record<string, unknown>;

/** Rows an analysis can open, with where they came from when it is known (so a table saved from them records its lineage). */
export type ErrorsDataset = DatasetRows & { name?: string; datasetId?: string };

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The version an evaluation's rows came from: recorded on the evaluation (a pipeline's), else on the training run that made its model (a Builder run's). */
export function versionOfEvaluation(projectId: string, evaluationId: string): string | null {
  const metadata = getAsset(evaluationId, projectId)?.metadata;
  const own = text(metadata?.dataVersionId);
  if (own) return own;
  const modelAssetId = text(metadata?.modelAssetId);
  if (!modelAssetId) return null;
  // A Builder run records its model; a pipeline step's run is linked to its model as an input of it.
  const training = getAssetsByType("trainingRun", projectId).find((asset) => asset.metadata?.modelAssetId === modelAssetId || asset.outputs?.includes(modelAssetId));
  // A classical model keeps no training run: its version is one of the assets it was made from.
  return text(training?.metadata?.dataVersionId) ?? trainedOn(projectId, modelAssetId).versionId ?? null;
}

/** The rows an evaluation scored, or why they cannot be read. */
export async function datasetOfEvaluation(projectId: string, evaluationId: string): Promise<{ dataset: ErrorsDataset | null; note: string | null }> {
  const versionId = versionOfEvaluation(projectId, evaluationId);
  if (!versionId) return { dataset: null, note: "The evaluation does not record which dataset version it read, so row values are not shown." };
  const version = await get<DatasetVersion>(await openStudioDb(), "versions", versionId);
  if (!version) return { dataset: null, note: "The dataset version this model was evaluated on is no longer in the Data Hub, so row values are not shown." };
  const rows = await currentDataRows(projectId, version.datasetId, versionId);
  if (!rows.ok) return { dataset: null, note: `${rows.reason} Row values are not shown.` };
  return { dataset: { headers: rows.headers, records: rows.records, versionId, datasetId: version.datasetId, name: getAsset(version.datasetId, projectId)?.name }, note: null };
}

/** The evaluation to open for a model: one that kept its predictions, test before validation before train. */
export function evaluationOfModel(assets: readonly ProjectAsset[], modelAssetId: string | null): EvaluationChoice | null {
  if (!modelAssetId) return null;
  return evaluationChoices(assets).find((choice) => choice.modelAssetId === modelAssetId && choice.hasPredictions) ?? null;
}

/** What each evaluation is called in a list: its name, and the time it was made when several share one name (two runs of one design do). */
export function evaluationLabels(choices: readonly Pick<EvaluationChoice, "id" | "name" | "evaluatedAt">[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const choice of choices) count.set(choice.name, (count.get(choice.name) ?? 0) + 1);
  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return new Map(choices.map((choice) => [choice.id, (count.get(choice.name) ?? 0) > 1 ? `${choice.name} (${time(choice.evaluatedAt)})` : choice.name]));
}

/** The other classification evaluations whose rows are the same rows as this one's: the same part of the same data. */
export function comparableEvaluations(assets: readonly ProjectAsset[], evaluationId: string): EvaluationChoice[] {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const own = byId.get(evaluationId)?.metadata;
  if (!own) return [];
  const sameData = (other: Record<string, unknown> | undefined) => {
    if (!other) return false;
    if (typeof own.dataVersionId === "string" || typeof other.dataVersionId === "string") return own.dataVersionId === other.dataVersionId;
    return typeof own.datasetRows === "number" && own.datasetRows === other.datasetRows && own.targetColumn === other.targetColumn;
  };
  return evaluationChoices(assets).filter((choice) => choice.id !== evaluationId && choice.hasPredictions && choice.taskType !== "regression" && choice.partition === own.partition && sameData(byId.get(choice.id)?.metadata));
}

/** Two models' answers set side by side, or why they cannot be: the rows must be the same rows, which their true labels show. */
export function pairPredictions(a: RowPredictions, b: RowPredictions): { ok: true; result: Disagreements } | { ok: false; reason: string } {
  const result = compareModels(a, b);
  if (!result) return { ok: false, reason: "Only two classifiers whose rows are found the same way can be compared row by row." };
  if (result.rows === 0) return { ok: false, reason: "The two evaluations share no rows." };
  for (const [i, j] of result.bIndexOfA) {
    if (a.classes[a.actual[i]] !== b.classes[b.actual[j]]) return { ok: false, reason: "The two evaluations give different true labels for the same row numbers, so they are not the same rows." };
  }
  return { ok: true, result };
}

// ---- Research runs ----------------------------------------------------------------------------------------------------------------------

/** The held-out rows a completed full run predicted, as error analysis reads them; null for a smoke run (synthetic data) or one with no predictions. */
export function researchPredictions(run: ResearchRun): RowPredictions | null {
  if (run.status !== "completed" || run.mode !== "full" || run.predictions.length === 0) return null;
  const classification = run.classes.length > 0;
  const keys = run.predictions.map((row) => Number(row.rowId));
  if (keys.some((key) => !Number.isInteger(key) || key < 0)) return null;
  return (
    tryBuildRowPredictions({
      task: classification ? "classification" : "regression",
      classes: run.classes,
      keys,
      actual: run.predictions.map((row) => row.actual),
      predicted: run.predictions.map((row) => row.predicted),
      scores: classification ? run.predictions.map((row) => row.scores) : null,
    }) ?? null
  );
}

/** The table a run read, from the data file frozen with its generation: JSON rows for the browser, CSV for Python. Null for image folders and files kept outside the project. */
export function researchDataset(generation: Pick<GenerationManifest, "files"> | null | undefined, run: Pick<ResearchRun, "config">): ErrorsDataset | null {
  const path = text(run.config.dataPath);
  const content = path ? generation?.files[path] : undefined;
  if (!path || content === undefined) return null;
  try {
    if (path.endsWith(".json")) {
      const records = JSON.parse(content) as Row[];
      if (!Array.isArray(records) || records.length === 0) return null;
      return { headers: [...new Set(records.flatMap((row) => Object.keys(row)))], records, name: path };
    }
    const table = parseDelimited(content, ",", { inferTypes: false });
    if (table.rows.length === 0) return null;
    return { headers: table.headers, records: table.rows.map((row) => Object.fromEntries(table.headers.map((name, i) => [name, row[i] ?? null]))), name: path };
  } catch {
    return null;
  }
}

/** The analysis of a Research run, in the shape the Errors panels draw. Computed from the run's own record: nothing is stored. */
export function analyseResearchRun(run: ResearchRun, generation: Pick<GenerationManifest, "files"> | null | undefined, title: string, sensitiveInSlices = false): { errors: EvaluationErrors; dataset: ErrorsDataset | null } | null {
  const predictions = researchPredictions(run);
  if (!predictions) return null;
  const dataset = researchDataset(generation, run);
  const label = text(run.config.label) ?? "";
  let features: EvaluationErrors["features"] = [];
  let featureNote: string | null = null;
  if (!dataset) featureNote = "The data this run read is not kept inside the project (image folders and outside files are not), so row values and failure slices are not shown.";
  else {
    features = featureColumns(rowsForKeys(dataset.records, predictions.keys, "position"), dataset.headers, { exclude: [label, text(run.config.splitColumn) ?? "split", "split", "media_ref"] });
    if (features.length === 0) featureNote = "The dataset has no input column a slice could be built from.";
  }
  const asset = { id: run.id, name: title, metadata: { targetColumn: label } };
  // Columns about people are looked through for slices only when the project allows it (M13 §3.4); the caller passes the project's setting.
  const sensitive = sensitiveColumns(features);
  const sliceFeatures = sensitiveInSlices ? features : features.filter((f) => !sensitive.some((s) => s.name === f.name));
  const analysis = { ...analyseErrors(predictions, sliceFeatures), sensitiveSlices: sensitive.length === 0 ? ("none" as const) : sensitiveInSlices ? ("included" as const) : ("left-out" as const) };
  return { errors: { asset, predictions, analysis, features, rowsMatch: !!dataset, featureNote, sensitive, sensitiveInSlices, fromCache: false }, dataset };
}
