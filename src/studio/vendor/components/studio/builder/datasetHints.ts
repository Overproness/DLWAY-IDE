// What a bound dataset tells the builder: which task a target column looks like, the Input shape
// its features need, the Output heads its marked target columns call for, and the feature columns
// the generated code cannot read as numbers. Feature columns are resolved by the code generator's
// own resolveFeatureHeaders, so a suggestion made here cannot disagree with the tensor the
// generated code builds.

import { CLASSICAL_ALGORITHM_TYPES } from "./classicalCodeGenerator";
import { collectOutputHeads, resolveFeatureHeaders, type OutputHeadConfig } from "./tfCodeGenerator";
import type { BuilderNodeData, RuntimeTarget, SharedDataset } from "./types";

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

/** What the generated code does with a feature value that is not a number: reads it as 0, leaves its
 *  whole column out, or puts the number of its category in its place. */
export type TextReading = "zero" | "left-out" | "category-number";

const READS_TEXT_AS_ZERO = new Set(["linear_regression", "logistic_regression", "svm"]);
const LEAVES_TEXT_OUT = new Set(["naive_bayes", "kmeans", "density_estimation"]);
const UNSUPERVISED = new Set(["kmeans", "density_estimation"]);

/** Null when the code uses categories as they are: the trees, forests, boosting and k nearest
 *  neighbours in the browser, and every classical algorithm in Python (one-hot encoded there). */
export function textReading(nodes: BuilderNodeData[], runtime: RuntimeTarget): TextReading | null {
  const classical = nodes.find((node) => CLASSICAL_ALGORITHM_TYPES.has(node.type));
  if (!classical) return runtime === "remote" ? "category-number" : "zero";
  if (runtime === "remote") return null;
  return READS_TEXT_AS_ZERO.has(classical.type) ? "zero" : LEAVES_TEXT_OUT.has(classical.type) ? "left-out" : null;
}

export interface TextColumn {
  column: string;
  /** One of its values that is not a number. */
  example: string;
}

/** Remembered for a set of rows: the canvas checks the graph on every edit. */
const textValues = new WeakMap<object, Map<string, string | null>>();

function textValueOf(records: SharedDataset["records"], column: string): string | null {
  let known = textValues.get(records);
  if (!known) textValues.set(records, (known = new Map()));
  let found = known.get(column);
  if (found === undefined) {
    const record = records.find((r) => {
      const value: unknown = r[column];
      if (value === undefined || value === null || (typeof value === "number" && Number.isNaN(value))) return false;
      return String(value).trim() !== "" && Number.isNaN(Number(value));
    });
    found = record ? String(record[column]) : null;
    known.set(column, found);
  }
  return found;
}

/** The feature columns holding a value that is not a number. Blank cells do not count, and a dataset
 *  of pictures has none: its columns name the pictures. */
export function nonNumericInputs(dataset: SharedDataset, nodes: BuilderNodeData[]): TextColumn[] {
  if (isImageManifest(dataset) || !dataset.records?.length) return [];
  const classical = nodes.find((node) => CLASSICAL_ALGORITHM_TYPES.has(node.type));
  let columns: string[];
  if (!classical) columns = fedFeatureColumns(dataset, nodes);
  // Clustering has no target; a last column of text is kept aside as the known labels.
  else if (UNSUPERVISED.has(classical.type)) columns = resolveFeatureHeaders(dataset, []);
  else {
    // A classical algorithm takes one target: the Output's, else the schema's, else the last column.
    const target = collectOutputHeads(nodes)[0]?.targetColumn ?? dataset.mlSchema?.roles.find((role) => role.role === "target")?.name ?? dataset.headers[dataset.headers.length - 1];
    columns = resolveFeatureHeaders(dataset, [headFor(target)]);
  }
  return columns.flatMap((column) => {
    const example = textValueOf(dataset.records, column);
    return example === null ? [] : [{ column, example }];
  });
}

const shortened = (value: string) => (value.length > 24 ? `${value.slice(0, 23)}…` : value);

/** What to say before training: which columns, what happens to them, and how to mend it. */
export function textColumnsMessage(found: TextColumn[], reading: TextReading): string {
  const one = found.length === 1;
  const named = found.slice(0, 3).map((entry) => `“${entry.column}” (“${shortened(entry.example)}”)`).join(", ");
  const which = one
    ? `The input column “${found[0].column}” is not numeric (it holds “${shortened(found[0].example)}”).`
    : `${found.length} input columns are not numeric: ${named}${found.length > 3 ? ` and ${found.length - 3} more` : ""}.`;
  const effect =
    reading === "zero"
      ? "Training reads each such value as 0."
      : reading === "left-out"
        ? `This algorithm trains without ${one ? "that column" : "those columns"}.`
        : "The Python code replaces each value with the number of its category, which the network reads as a quantity.";
  return `${which} ${effect} Encode ${one ? "it" : "them"} in a PrepFlow step first, or set ${one ? "its" : "their"} role to ignore in the Schema Editor.`;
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
