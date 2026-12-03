// What a bound dataset tells the builder: which task a target column looks like, the Input shape
// its features need, and the Output heads its marked target columns call for. Feature columns are
// resolved by the code generator's own resolveFeatureHeaders, so a suggestion made here cannot
// disagree with the tensor the generated code builds.

import { collectOutputHeads, resolveFeatureHeaders, type OutputHeadConfig } from "./tfCodeGenerator";
import type { BuilderNodeData, SharedDataset } from "./types";

export const LOSS_OPTIONS_BY_TASK_TYPE: Record<string, string[]> = {
  classification: ["categorical_crossentropy", "sparse_categorical_crossentropy"],
  binary: ["binary_crossentropy"],
  regression: ["mse", "mae", "huber"],
};

/** The loss a freshly created or re-targeted Output head starts with. */
export const DEFAULT_LOSS_BY_TASK_TYPE: Record<string, string> = {
  classification: "categorical_crossentropy",
  binary: "binary_crossentropy",
  regression: "mse",
};

/** Guesses classification vs. binary vs. regression from the bound dataset's own values for this
 *  column — a convenience default only; the task type and loss stay editable afterwards. */
export function inferTaskType(dataset: SharedDataset | null | undefined, column: string): string {
  const records = dataset?.records;
  if (!records?.length || !column) return "classification";
  const values = records.map((r) => r[column]).filter((v) => v !== undefined && v !== null && v !== "");
  if (!values.length) return "classification";
  const uniqueCount = new Set(values.map(String)).size;
  if (uniqueCount === 2) return "binary";
  const allNumeric = values.every((v) => typeof v === "number" || (String(v).trim() !== "" && !isNaN(Number(v))));
  if (allNumeric && uniqueCount > Math.min(20, values.length * 0.5)) return "regression";
  return "classification";
}

/** Image-manifest datasets (folder/media imports) carry sample_id/media_ref/width/height columns
 *  rather than flat numeric features. */
export function isImageManifest(dataset: SharedDataset): boolean {
  return dataset.headers.includes("media_ref") && dataset.headers.includes("sample_id");
}

export interface TargetSuggestion {
  columns: string[];
  /** Where the marking came from, as a sentence subject. */
  source: "PrepFlow" | "The Schema Editor";
}

/** Target columns marked upstream: PrepFlow's own marking first, else the Schema Editor's roles. */
export function suggestTargets(dataset: SharedDataset): TargetSuggestion | null {
  const fromPrepFlow = dataset.modelMeta?.targetColumns ?? [];
  if (fromPrepFlow.length > 0) return { columns: fromPrepFlow, source: "PrepFlow" };
  const fromSchema = (dataset.mlSchema?.roles ?? []).filter((role) => role.role === "target").map((role) => role.name);
  return fromSchema.length > 0 ? { columns: fromSchema, source: "The Schema Editor" } : null;
}

/** True when nothing says what this dataset's target is: no Output head names one, nothing upstream
 *  marked one, and the last column — the fallback the generated code uses — is the split column. */
export function needsTarget(dataset: SharedDataset, nodes: BuilderNodeData[]): boolean {
  return !isImageManifest(dataset) && dataset.headers[dataset.headers.length - 1] === "split" && collectOutputHeads(nodes).length === 0;
}

/** The configuration of an Output head for one target column. */
export function outputHeadConfig(dataset: SharedDataset | null | undefined, column: string): Record<string, string | number> {
  const taskType = inferTaskType(dataset, column);
  return { name: column, targetColumn: column, taskType, lossFn: DEFAULT_LOSS_BY_TASK_TYPE[taskType] };
}

function headFor(column: string): OutputHeadConfig {
  return { name: column, targetColumn: column, taskType: "classification", lossFn: DEFAULT_LOSS_BY_TASK_TYPE.classification, lossWeight: 1 };
}

/** The columns the generated code feeds the model as features, for the graph as it stands. */
export function fedFeatureColumns(dataset: SharedDataset, nodes: BuilderNodeData[]): string[] {
  return resolveFeatureHeaders(dataset, collectOutputHeads(nodes));
}

export interface InputSuggestion {
  shape: number[];
  image: boolean;
  /** Tabular only: the feature columns, and the column(s) held back as the target. */
  features: string[];
  targets: string[];
}

/** The Input shape this dataset trains with. Before any Output head exists, the target columns
 *  marked upstream are assumed to become heads (that is what the Output suggestion adds); with
 *  none marked, the last column is the target, as in the generated code. An image manifest uses
 *  the shape a PrepFlow Image Resize step recorded, before a row's raw width/height. */
export function suggestInput(dataset: SharedDataset, nodes: BuilderNodeData[]): InputSuggestion {
  const configured = collectOutputHeads(nodes);
  const heads = configured.length > 0 ? configured : (suggestTargets(dataset)?.columns ?? []).map(headFor);
  const features = resolveFeatureHeaders(dataset, heads);
  const targets = heads.length > 0 ? heads.map((head) => head.targetColumn) : dataset.headers.slice(-1);
  if (isImageManifest(dataset)) {
    const first = dataset.records?.[0];
    return { shape: dataset.modelMeta?.imageShape ?? [Number(first?.height) || 224, Number(first?.width) || 224, 3], image: true, features, targets };
  }
  return { shape: [features.length], image: false, features, targets };
}
