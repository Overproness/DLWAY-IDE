// "Save these rows as a dataset": the rows a count opens (a confusion pair, a failure slice, the confident mistakes) as a table of their own in the Data Hub, with what the
// model said about each next to the values, so a person can look for a wrong label, fix them, or train on them. Module plan M13 §3.3.
//
// The table has every column the dataset had, then the model's side of the row: `predicted`, and for a classifier `confidence` (how sure it was of what it predicted) and
// `correct`; for a regression `error` (predicted minus actual). A name that is already a column of the dataset gets "_model" after it, so nothing of the person's data is overwritten.

import type { CellValue, Column, ColumnType, DataFrame } from "../preprocessing/types";
import { rowsForKeys } from "./features";
import type { RowPredictions } from "./types";

type Row = Record<string, unknown>;

export interface ErrorRowsSource {
  headers: readonly string[];
  records: readonly Row[];
}

export interface ErrorRowsFrame {
  df: DataFrame;
  /** Rows asked for whose values could not be found in the dataset (it changed since the evaluation). They are not in the table. */
  missing: number;
  /** The columns the model's side was written to, as named in the table. */
  added: string[];
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function cellOf(value: unknown): CellValue {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  return String(value);
}

/** A column's type from its values: numbers that are all whole are integers, all numbers are floats, anything else text. */
function typeOf(values: CellValue[]): ColumnType {
  let numbers = 0;
  let whole = true;
  let booleans = 0;
  let present = 0;
  for (const v of values) {
    if (v === null) continue;
    present++;
    if (isNumber(v)) {
      numbers++;
      if (!Number.isInteger(v)) whole = false;
    } else if (typeof v === "boolean") booleans++;
  }
  if (present === 0) return "string";
  if (numbers === present) return whole ? "int64" : "float64";
  if (booleans === present) return "boolean";
  return "string";
}

function uniqueName(wanted: string, taken: Set<string>): string {
  let name = taken.has(wanted) ? `${wanted}_model` : wanted;
  for (let n = 2; taken.has(name); n++) name = `${wanted}_model${n}`;
  taken.add(name);
  return name;
}

/**
 * The table of the rows at `at` (positions in the predictions): the dataset's own columns, then what the model said. Pure.
 */
export function buildErrorRowsFrame(predictions: RowPredictions, at: readonly number[], dataset: ErrorRowsSource): ErrorRowsFrame {
  const found = rowsForKeys(dataset.records, at.map((i) => predictions.keys[i]), predictions.keyKind);
  const kept: { row: Row; at: number }[] = [];
  let missing = 0;
  found.forEach((row, index) => {
    if (row) kept.push({ row, at: at[index] });
    else missing++;
  });

  const taken = new Set(dataset.headers);
  const columns: Column[] = dataset.headers.map((name) => {
    const values = kept.map((k) => cellOf(k.row[name]));
    return { name, type: typeOf(values), values };
  });

  const classification = predictions.task === "classification";
  const label = (value: number): CellValue => (classification ? (predictions.classes[value] ?? String(value)) : value);
  const predicted = uniqueName("predicted", taken);
  const added = [predicted];
  columns.push({ name: predicted, type: classification ? "string" : "float64", values: kept.map((k) => label(predictions.predicted[k.at])) });
  if (classification) {
    const confidence = uniqueName("confidence", taken);
    const correct = uniqueName("correct", taken);
    added.push(confidence, correct);
    columns.push({ name: confidence, type: "float64", values: kept.map((k) => predictions.scores?.[k.at]?.[predictions.predicted[k.at]] ?? null) });
    columns.push({ name: correct, type: "boolean", values: kept.map((k) => predictions.predicted[k.at] === predictions.actual[k.at]) });
  } else {
    const error = uniqueName("error", taken);
    added.push(error);
    columns.push({ name: error, type: "float64", values: kept.map((k) => predictions.predicted[k.at] - predictions.actual[k.at]) });
  }
  return { df: { columns, rowCount: kept.length }, missing, added };
}

// ---- saving ---------------------------------------------------------------------------------------------------------------------------------

export interface SaveErrorRowsInput {
  projectId: string;
  predictions: RowPredictions;
  at: readonly number[];
  dataset: ErrorRowsSource & { datasetId?: string; versionId?: string };
  /** The dataset's name for the new one, which the person typed. */
  name: string;
  /** What the rows are ("versicolor → virginica"), written in the version's history. */
  title: string;
  /** The column the model predicts, so the new dataset opens in the Model Builder with its target already chosen. */
  targetColumn?: string;
}

export interface SavedErrorRows {
  datasetId: string;
  datasetName: string;
  rowCount: number;
  columnCount: number;
  missing: number;
}

/** Writes the table as a new dataset in the Data Hub (typed Parquet, with a profile and a version history, like everything else saved there). */
export async function saveErrorRowsAsDataset(input: SaveErrorRowsInput): Promise<SavedErrorRows> {
  const { df, missing } = buildErrorRowsFrame(input.predictions, input.at, input.dataset);
  if (df.rowCount === 0) throw new Error("None of these rows can be found in the open dataset any more, so there is nothing to save. Open the dataset the model was evaluated on.");
  // Loaded on demand: the Data Hub's store and the engine are not needed to analyse errors, only to save them.
  const { saveFlowResult } = await import("../preprocessing/saveFlowResult");
  const saved = await saveFlowResult({
    projectId: input.projectId,
    df,
    target: { kind: "dataset", name: input.name },
    inputs: input.dataset.datasetId ? [{ datasetId: input.dataset.datasetId, versionId: input.dataset.versionId }] : [],
    targetColumns: input.targetColumn ? [input.targetColumn] : undefined,
    label: `Error analysis: ${input.title}`,
  });
  return { datasetId: saved.datasetId, datasetName: saved.datasetName, rowCount: saved.rowCount, columnCount: saved.columnCount, missing };
}
