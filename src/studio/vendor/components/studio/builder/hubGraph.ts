// A Hugging Face fine-tune drawn as a graph: a text column, a pretrained model, a LoRA adapter and a task
// head, ending in an Output that names the labels. This module is everything about those blocks that
// needs no React — which of them may connect to which, what is wrong with a graph of them, the graph a
// Fine-Tune form's settings amount to, and the Python script a graph is written as.
//
// The blocks are a family of their own: a pretrained transformer is not a stack of the builder's
// layers. A graph of them is one of two kinds. With a LoRA adapter and a Task head it is a fine-tune that
// runs as a Python script elsewhere (a GPU machine, Colab), never in the browser. With ordinary layers
// after the model instead it is a head on the encoder: the model reads each text once, in the browser,
// and the layers are trained on what it reads (`hubFamily`; `headGraphToModelGraph` makes the ordinary
// graph that training runs). A graph is one kind or the other, and `connectionRefusal` says which
// connections are refused, and why; the same rules are checked again on a graph that arrives by import
// or paste.
//
// The script itself is written by hfFineTuneCodeGenerator.ts. This module only reads the blocks'
// settings into that generator's options — the Fine-Tune form builds the same small graph behind its
// settings (`hubGraphFromSettings`) and goes through the same function, so editing a block and changing
// a setting there are one path.

import { csvText } from "@/lib/fineTune/csv";
import { findSplitColumn } from "@/lib/fineTune/plan";
import { generateHFFineTuneNotebook, generateHFFineTuneScript, generateHFRequirementsTxt, suggestMaxLength, type HFFineTuneOptions } from "./hfFineTuneCodeGenerator";
import { getLayerDef } from "./layerRegistry";
import { isAnnotation, nodeTitle } from "./nodeMeta";
import type { BuilderNodeData, ModelGraph, SharedDataset } from "./types";
import type { GraphProblem } from "./validation";

/** The rows a script is written with. A builder dataset and a Data Hub table both fit. */
export interface HubData {
  name: string;
  headers: string[];
  rows: unknown[][];
  records: Record<string, unknown>[];
}

export const HUB_TYPES: ReadonlySet<string> = new Set(["hf_text", "hf_image", "hf_pretrained", "hf_lora", "hf_head"]);

export const isHubType = (type: string): boolean => HUB_TYPES.has(type);

/** What a head on an encoder reads: a text, or a picture. The encoder chosen has to read the same. */
export type HeadInput = "text" | "image";

/** The blocks that start a graph: a column of texts, or a column of pictures. */
export const isHubInput = (type: string): boolean => type === "hf_text" || type === "hf_image";

/** Whether a graph is a Hugging Face fine-tune: it has at least one of the blocks. */
export function isHubGraph(nodes: readonly { type: string }[]): boolean {
  return nodes.some((node) => isHubType(node.type));
}

/** Tasks whose training data has a label column; the rest tune on the text itself. */
const LABELLED_TASKS = new Set(["text-classification"]);
export const hubTaskIsLabelled = (task: string): boolean => LABELLED_TASKS.has(task);

// ─── Which blocks connect ───────────────────────────────────────────────────

/** What each block takes as its input. A block that is not listed takes nothing (a Text input, a Picture input). */
const TAKES: Record<string, string[]> = {
  hf_pretrained: ["hf_text", "hf_image"],
  hf_lora: ["hf_pretrained"],
  hf_head: ["hf_pretrained", "hf_lora"],
};

const label = (type: string) => getLayerDef(type)?.label ?? type;

/** Layers a vector can go through: what may follow a Pretrained model in a head on the encoder. */
const HEAD_LAYERS: ReadonlySet<string> = new Set(["dense", "dropout", "batch_norm", "layer_norm"]);
export const isHeadLayer = (type: string): boolean => HEAD_LAYERS.has(type) || getLayerDef(type)?.category === "Activation";

/** A layer of the builder's own: not one of these blocks, not an Output, not a note. */
const isOrdinaryLayer = (type: string): boolean => !isHubType(type) && type !== "output" && !isAnnotation(type);

const hasAdapter = (nodes: readonly { type: string }[]): boolean => nodes.some((node) => node.type === "hf_lora" || node.type === "hf_head");

export type HubFamily = "lora" | "head";

/** Which kind of fine-tune a graph of these blocks is: a head on the encoder once ordinary layers are drawn and there is no adapter or
 *  Task head, a LoRA fine-tune otherwise (including a graph that has only begun, and one that mixes the two, which says so). A graph that
 *  starts at a Picture input is a head from its first block: there is no LoRA fine-tune of pictures for it to be the beginning of. */
export function hubFamily(nodes: readonly { type: string }[]): HubFamily {
  return (nodes.some((node) => isOrdinaryLayer(node.type)) || nodes.some((node) => node.type === "hf_image")) && !hasAdapter(nodes) ? "head" : "lora";
}

/** Why `from → to` may not be drawn, or null when it may. Only connections that cross between the
 *  Hugging Face blocks and anything else, or skip a step among them, are refused. `connections` are the graph's own, which tell whether
 *  ordinary layers already follow the model: an adapter or a Task head may not then be added (a graph is one kind of fine-tune). */
export function connectionRefusal(nodes: readonly { id: string; type: string }[], from: string, to: string, connections: readonly { fromNode: string; toNode: string }[] = []): string | null {
  const source = nodes.find((node) => node.id === from);
  const target = nodes.find((node) => node.id === to);
  if (!source || !target) return null;
  if (isHubType(target.type)) {
    const accepted = TAKES[target.type] ?? [];
    if (accepted.includes(source.type)) {
      if ((target.type === "hf_lora" || target.type === "hf_head") && nodes.some((node) => node.type === "hf_image")) {
        return `${label(target.type)} belongs to a LoRA fine-tune, which DLWAY writes for text only. A model that reads pictures is a head on the encoder: draw Dense layers after the Pretrained model and an Output after them.`;
      }
      const headStarted = connections.some((link) => {
        const [first, second] = [nodes.find((node) => node.id === link.fromNode), nodes.find((node) => node.id === link.toNode)];
        return first?.type === "hf_pretrained" && !!second && isOrdinaryLayer(second.type);
      });
      if ((target.type === "hf_lora" || target.type === "hf_head") && headStarted) return `${label(target.type)} belongs to a LoRA fine-tune, and this model already has layers of its own after the Pretrained model: a head on the encoder. A graph is one or the other.`;
      return null;
    }
    if (accepted.length === 0) return `${label(target.type)} starts a Hugging Face model; it takes no input.`;
    return `${label(target.type)} takes ${accepted.map((type) => `a ${label(type)}`).join(" or ")}, not ${isHubType(source.type) ? `a ${label(source.type)}` : `${label(source.type)}, an ordinary layer`}.`;
  }
  if (isHubType(source.type)) {
    if (target.type === "output") return source.type === "hf_head" ? null : `Output follows a Task head in a LoRA fine-tune, or a Dense layer in a head on the encoder, not a ${label(source.type)}.`;
    if (source.type === "hf_pretrained") {
      if (!isHeadLayer(target.type)) return `${label(target.type)} cannot follow a Pretrained model: it makes one vector for each text, and ${label(target.type)} does not read a vector. A head on the encoder is made of Dense, Dropout, normalization and activation layers.`;
      if (hasAdapter(nodes)) return `${label(target.type)} cannot follow the Pretrained model while the graph has a LoRA adapter or a Task head. A graph is a LoRA fine-tune or a head on the encoder, not both.`;
      return null;
    }
    return `${label(target.type)} cannot follow a ${label(source.type)}. Only the Pretrained model, whose output is a vector for each text, can be followed by layers of your own.`;
  }
  return null;
}

// ─── Reading a graph ────────────────────────────────────────────────────────

export interface HubParts {
  text: BuilderNodeData[];
  /** Picture inputs: a head on a picture encoder starts at one of these in place of a Text input. */
  image: BuilderNodeData[];
  /** Whichever of the two are drawn, in the order they are on the canvas. */
  input: BuilderNodeData[];
  model: BuilderNodeData[];
  adapter: BuilderNodeData[];
  head: BuilderNodeData[];
  output: BuilderNodeData[];
  /** Layers that belong to the other family, which this graph cannot hold. */
  strangers: BuilderNodeData[];
}

export function hubParts(graph: ModelGraph): HubParts {
  const of = (type: string) => graph.nodes.filter((node) => node.type === type);
  return {
    text: of("hf_text"),
    image: of("hf_image"),
    input: graph.nodes.filter((node) => isHubInput(node.type)),
    model: of("hf_pretrained"),
    adapter: of("hf_lora"),
    head: of("hf_head"),
    output: of("output"),
    strangers: graph.nodes.filter((node) => !isHubType(node.type) && node.type !== "output" && !isAnnotation(node.type)),
  };
}

const text = (value: unknown) => String(value ?? "").trim();

/** The task a graph is tuned for: its Task head's, or classification while it has none. */
export function hubTask(graph: ModelGraph): string {
  return text(hubParts(graph).head[0]?.config.task) || "text-classification";
}

/** What a graph's first input reads: pictures when it starts at a Picture input and no Text input, text otherwise. */
export function headInputKind(graph: Pick<ModelGraph, "nodes">): HeadInput {
  const first = graph.nodes.find((node) => isHubInput(node.type));
  return first?.type === "hf_image" ? "image" : "text";
}

/** The column a Picture input names when none was set: what a table of pictures calls the column of its files. The inspector shows it as the value
 *  of an input that has none (a field shows its default), so it counts as chosen: a graph from a template, or pasted without the setting, is not
 *  told it has no picture column while its inspector says it has one. A Text input has no such default; a text column is always chosen. */
export const PICTURE_COLUMN = "media_ref";

/** The column a Text input or a Picture input reads: what it was set to, or for a Picture input, the default. Empty when it is neither. */
export function inputColumnOf(node: { type: string; config: Record<string, unknown> } | undefined): string {
  if (!node) return "";
  return text(node.config.column) || (node.type === "hf_image" ? PICTURE_COLUMN : "");
}

/** The columns of the dataset the graph reads: the one that holds its texts (or names its pictures), and the labels its Output names (none for a
 *  task without labels). */
export function hubColumns(graph: ModelGraph): { inputColumn: string; labelColumn: string | null } {
  const parts = hubParts(graph);
  const label = text(parts.output[0]?.config.targetColumn);
  return { inputColumn: inputColumnOf(parts.input[0]), labelColumn: hubTaskIsLabelled(hubTask(graph)) && label ? label : null };
}

/** The classes of a label column, as the script is told them: its distinct values, sorted. */
export function hubClassNames(dataset: Pick<HubData, "records">, column: string): string[] {
  return [...new Set(dataset.records.map((record) => record[column]).filter((value) => value !== null && value !== undefined && value !== "").map(String))].sort();
}

// ─── What is wrong with it ──────────────────────────────────────────────────

/** A head graph trains on a table of vectors that goes into the generated code as text (about 8 characters a number), so it takes fewer rows
 *  than Fine-Tune's head tuner, which hands the vectors over as arrays. */
export const HEAD_GRAPH_MAX_ROWS = 5_000;

/** What the problems of a graph may be told about the world outside it. */
export interface HubContext {
  /** Whether the chosen model can be an encoder here, once the Hub has said (lib/fineTune/head/encoderSupport.ts); null when it could not. */
  encoder?: { usable: boolean; reason: string; kind: "text" | "image" | null } | null;
}

/** Problems of a graph of Hugging Face blocks. Errors stop a script being written (or a head being trained); warnings do not. */
export function hubGraphProblems(graph: ModelGraph, dataset?: HubData | null, context: HubContext = {}): GraphProblem[] {
  if (!isHubGraph(graph.nodes)) return [];
  if (hubFamily(graph.nodes) === "head") return headGraphProblems(graph, dataset, context);
  const problems: GraphProblem[] = [];
  const parts = hubParts(graph);
  const error = (id: string, message: string, nodeId?: string) => problems.push({ id, severity: "error", message, ...(nodeId ? { nodeId } : null) });

  for (const connection of graph.connections) {
    const reason = connectionRefusal(graph.nodes, connection.fromNode, connection.toNode, graph.connections);
    if (reason) error(`refused:${connection.id}`, reason, connection.toNode);
  }
  for (const stranger of parts.strangers) {
    error(`stranger:${stranger.id}`, `${nodeTitle(stranger)} is an ordinary layer, and cannot be part of a Hugging Face model. Remove it, or build it in a graph of its own.`, stranger.id);
  }

  const exactly = (nodes: BuilderNodeData[], type: string, what: string, advice: string) => {
    if (nodes.length === 0) error(`missing:${type}`, `The model has no ${what}. ${advice}`);
    else if (nodes.length > 1) error(`several:${type}`, `The model has ${nodes.length} ${what}s; a Hugging Face fine-tune has one.`, nodes[1].id);
  };
  // A LoRA script reads text. A Picture input is a head's: it is said, once, and is not also reported as a missing Text input.
  if (parts.image.length > 0) error(`picture-script:${parts.image[0].id}`, "A LoRA fine-tune reads text: DLWAY writes no script for tuning a model on pictures. A picture encoder is used as a head instead: take the LoRA adapter and Task head out, then draw Dense layers after the Pretrained model and an Output after them.", parts.image[0].id);
  else exactly(parts.text, "hf_text", "Text input", "Add one and choose the column that holds the text.");
  exactly(parts.model, "hf_pretrained", "Pretrained model", "Add one and choose a model from the Hub.");
  exactly(parts.adapter, "hf_lora", "LoRA adapter", "DLWAY tunes a pretrained model through an adapter; add one after the model.");
  exactly(parts.head, "hf_head", "Task head", "Add one to say what the model is tuned to do.");

  if (parts.model[0] && !text(parts.model[0].config.modelId)) error(`no-model:${parts.model[0].id}`, "No Hub model is chosen. Search the Hub in the layer's settings, or type a model id.", parts.model[0].id);
  const labelled = hubTaskIsLabelled(hubTask(graph));
  if (labelled) {
    if (parts.output.length === 0) error("missing:output", "A classifier needs an Output layer naming the column that holds the labels.");
    else if (parts.output.length > 1) error("several:output", "A Hugging Face classifier has one Output layer.", parts.output[1].id);
  }

  // Which columns are chosen is a question for a graph with data bound, as it is for any other model: a graph
  // with none yet — a template — is not wrong for not having picked them.
  if (dataset) {
    if (parts.text[0] && !text(parts.text[0].config.column)) error(`no-column:${parts.text[0].id}`, "No text column is chosen.", parts.text[0].id);
    if (labelled && parts.output.length === 1 && !text(parts.output[0].config.targetColumn)) error(`no-label:${parts.output[0].id}`, "The Output layer has no target column. Choose the column that holds the labels.", parts.output[0].id);
    const { inputColumn: textColumn, labelColumn } = hubColumns(graph);
    if (textColumn && !dataset.headers.includes(textColumn)) error(`text-missing:${parts.input[0].id}`, `${dataset.name} has no column “${textColumn}”.`, parts.input[0].id);
    if (labelColumn && !dataset.headers.includes(labelColumn)) error(`label-missing:${parts.output[0].id}`, `${dataset.name} has no column “${labelColumn}”.`, parts.output[0].id);
    if (labelColumn && labelColumn === textColumn) error(`same-column:${parts.output[0].id}`, "The labels cannot be the text column.", parts.output[0].id);
  }
  return problems;
}

/** A table is one of pictures when it is the manifest the Data Hub's image import leaves: `media_ref` naming each file, `sample_id` each row. */
export const isPictureTable = (headers: readonly string[]): boolean => headers.includes("media_ref") && headers.includes("sample_id");

/** Problems of a head on the encoder: a Text input or a Picture input, a Pretrained model, and layers of the builder's own that end in an Output
 *  naming the classes. What the layers themselves get wrong (units against classes, an unconnected layer) is said by the ordinary checks,
 *  run on `headGraphToModelGraph`'s graph; these are what is wrong with the blocks and with how they meet the data. */
function headGraphProblems(graph: ModelGraph, dataset: HubData | null | undefined, context: HubContext): GraphProblem[] {
  const problems: GraphProblem[] = [];
  const parts = hubParts(graph);
  const kind = headInputKind(graph);
  const inputName = kind === "image" ? "Picture input" : "Text input";
  const thing = kind === "image" ? "picture" : "text";
  const error = (id: string, message: string, nodeId?: string) => problems.push({ id, severity: "error", message, ...(nodeId ? { nodeId } : null) });

  for (const connection of graph.connections) {
    const reason = connectionRefusal(graph.nodes, connection.fromNode, connection.toNode, graph.connections);
    if (reason) error(`refused:${connection.id}`, reason, connection.toNode);
  }
  for (const layer of graph.nodes.filter((node) => isOrdinaryLayer(node.type) && !isHeadLayer(node.type))) {
    error(`stranger:${layer.id}`, `${nodeTitle(layer)} does not read a vector. After a pretrained model, a head is made of Dense, Dropout, normalization and activation layers.`, layer.id);
  }
  const exactly = (nodes: BuilderNodeData[], what: string, advice: string) => {
    if (nodes.length === 0) error(`missing:${what}`, `The model has no ${what}. ${advice}`);
    else if (nodes.length > 1) error(`several:${what}`, `The model has ${nodes.length} ${what}s; a head on an encoder has one.`, nodes[1].id);
  };
  // One block reads the data: a Text input or a Picture input, not both and not neither.
  if (parts.input.length === 0) error("missing:Text input", "The model has no Text input or Picture input. Add one and choose the column that holds the texts, or the pictures' files.");
  else if (parts.input.length > 1) error("several:input", `The model has ${parts.input.length} inputs; a head on an encoder reads one: a Text input or a Picture input.`, parts.input[1].id);
  exactly(parts.model, "Pretrained model", "Add one and choose an encoder from the Hub.");
  exactly(parts.output, "Output layer", "Add one and choose the column that holds the classes.");

  if (parts.model[0] && !text(parts.model[0].config.modelId)) error(`no-model:${parts.model[0].id}`, "No Hub model is chosen. Search the Hub in the layer's settings, or type a model id.", parts.model[0].id);
  const context_ = context.encoder;
  if (parts.model[0] && text(parts.model[0].config.modelId) && context_) {
    if (!context_.usable) error(`encoder:${parts.model[0].id}`, `${text(parts.model[0].config.modelId)} cannot be an encoder here. ${context_.reason}`, parts.model[0].id);
    else if (context_.kind !== kind) {
      error(
        `encoder-kind:${parts.model[0].id}`,
        kind === "text"
          ? `${text(parts.model[0].config.modelId)} reads pictures, and the Text input reads text. Choose a text encoder, such as Xenova/all-MiniLM-L6-v2.`
          : `${text(parts.model[0].config.modelId)} reads text, and the Picture input reads pictures. Choose a picture encoder, such as Xenova/dinov2-small.`,
        parts.model[0].id,
      );
    }
  }
  if (parts.model[0] && !graph.connections.some((link) => link.toNode === parts.model[0].id)) {
    error(`unconnected:${parts.model[0].id}`, `The Pretrained model has no input. Connect the ${inputName} into it.`, parts.model[0].id);
  }
  // An Output that says nothing about its task is read as a classifier, as the generator reads it; one that says it is something else is refused.
  if (parts.output[0] && text(parts.output[0].config.taskType) && !["classification", "binary"].includes(text(parts.output[0].config.taskType))) {
    error(`regression:${parts.output[0].id}`, "A head on an encoder classifies: set the Output's task type to classification. Predicting a number from an encoder's vector is not available yet.", parts.output[0].id);
  }

  if (dataset) {
    const input = parts.input[0];
    if (input && !inputColumnOf(input)) error(`no-column:${input.id}`, `No ${thing} column is chosen.`, input.id);
    if (parts.output.length === 1 && !text(parts.output[0].config.targetColumn)) error(`no-label:${parts.output[0].id}`, "The Output layer has no target column. Choose the column that holds the classes.", parts.output[0].id);
    const { inputColumn, labelColumn } = hubColumns(graph);
    if (inputColumn && input && !dataset.headers.includes(inputColumn)) error(`text-missing:${input.id}`, `${dataset.name} has no column “${inputColumn}”.`, input.id);
    if (labelColumn && !dataset.headers.includes(labelColumn)) error(`label-missing:${parts.output[0].id}`, `${dataset.name} has no column “${labelColumn}”.`, parts.output[0].id);
    if (labelColumn && labelColumn === inputColumn) error(`same-column:${parts.output[0].id}`, `The classes cannot be the ${thing} column.`, parts.output[0].id);
    // Pictures are read from the files the Data Hub's image import keeps, named by the table's media_ref. A table that is not that manifest has
    // nothing to read them from, which is better said now than when Train finds no picture it can open.
    if (kind === "image" && input && inputColumn && dataset.headers.includes(inputColumn) && !isPictureTable(dataset.headers)) {
      problems.push({ id: `not-pictures:${input.id}`, severity: "warning", message: `${dataset.name} does not look like a table of pictures: a folder of pictures dropped on the Data Hub's library makes one, with a media_ref column naming each file. Each value in “${inputColumn}” is read as the name of a stored picture, and a row whose file is not found is left out.`, nodeId: input.id });
    }
    if (dataset.records.length > HEAD_GRAPH_MAX_ROWS) error("too-many-rows", `${dataset.name} has ${dataset.records.length.toLocaleString()} rows; a head drawn as a graph reads up to ${HEAD_GRAPH_MAX_ROWS.toLocaleString()} (Fine-Tune tunes a head on up to 20,000). Take a sample in PrepFlow first.`);
  }
  return problems;
}

// ─── A head on the encoder, as an ordinary graph ────────────────────────────

/** The Input that stands in for a Text input (or a Picture input) and a Pretrained model once they have turned each text or picture into a vector. */
export const HEAD_VECTOR_ID = "hf_vector";

/** How many numbers an encoder makes of one text, as its `config.json` says; null when it does not. Used until the encoder has run and
 *  has said for itself. */
export function headDimensionFromConfig(config: Record<string, unknown> | null | undefined): number | null {
  for (const key of ["hidden_size", "dim", "d_model", "n_embd"]) {
    const value = config?.[key];
    if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  }
  return null;
}

/** The ordinary graph a head on the encoder trains as: one Input of the encoder's vector size where the Text input and the Pretrained
 *  model were, and every other layer as drawn. The memory check, the validation and the code generator all run on it. */
export function headGraphToModelGraph(graph: ModelGraph, dimension: number): ModelGraph {
  const model = graph.nodes.find((node) => node.type === "hf_pretrained");
  const dropped = new Set(graph.nodes.filter((node) => isHubInput(node.type) || node.type === "hf_pretrained").map((node) => node.id));
  const input: BuilderNodeData = { id: HEAD_VECTOR_ID, type: "input", x: model?.x ?? 0, y: model?.y ?? 0, config: { ...defaultsOf("input"), shape: String(dimension) } };
  const connections = graph.connections.flatMap((link) => {
    if (link.fromNode === model?.id) return dropped.has(link.toNode) ? [] : [{ ...link, fromNode: HEAD_VECTOR_ID, fromPort: 0 }];
    return dropped.has(link.fromNode) || dropped.has(link.toNode) ? [] : [link];
  });
  return { nodes: [input, ...graph.nodes.filter((node) => !dropped.has(node.id))], connections };
}

/** The columns an embedded table has for each vector: e0, e1… (emb_0… when the classes' column is itself called like that). */
export function headVectorColumns(dimension: number, labelColumn: string): string[] {
  const prefix = /^e\d+$/.test(labelColumn) ? "emb_" : "e";
  return Array.from({ length: dimension }, (_, index) => `${prefix}${index}`);
}

/** A table with the headers and the classes of the embedded one, and zeros for vectors, so the code a head graph generates, and the
 *  checks made on it, are the ones the run will have, before the encoder has read a single text. One row for each class (and each
 *  split value, when the data has a split column). Null while the data has no columns for the graph. */
export function headDatasetShell(dataset: HubData | null | undefined, graph: ModelGraph, dimension: number): SharedDataset | null {
  if (!dataset) return null;
  const { inputColumn, labelColumn } = hubColumns(graph);
  if (!labelColumn || !inputColumn || !dataset.headers.includes(labelColumn) || !dataset.headers.includes(inputColumn)) return null;
  const vectors = headVectorColumns(dimension, labelColumn);
  const splitColumn = dataset.headers.find((header) => header.trim().toLowerCase() === "split") ?? null;
  const splits = splitColumn ? [...new Set(dataset.records.map((record) => String(record[splitColumn] ?? "")))] : [null];
  const headers = [...vectors, labelColumn, ...(splitColumn ? [splitColumn] : [])];
  const zeros = Object.fromEntries(vectors.map((column) => [column, 0]));
  const records = hubClassNames(dataset, labelColumn).flatMap((name) => splits.map((split) => ({ ...zeros, [labelColumn]: name, ...(splitColumn ? { [splitColumn]: split ?? "" } : null) })));
  return { name: dataset.name, headers, rows: records.map((record) => headers.map((header) => record[header])), records };
}

// ─── The script a graph is written as ───────────────────────────────────────

export const HUB_DATASET_FILE = "dataset.csv";

export interface HubBundle {
  script: string;
  requirementsTxt: string;
  datasetCsv: string;
  datasetFileName: string;
  notebook: string;
  modelId: string;
  task: string;
  textColumn: string;
  labelColumn: string | null;
  maxLength: number;
  /** The names of the classes, for a classifier. */
  classNames: string[];
}

export type HubScript = { ok: true; bundle: HubBundle } | { ok: false; error: string };

export interface HubRunSettings {
  epochs: number;
  batchSize: number;
  /** The folder the script writes the tuned adapter to. */
  outputDir: string;
  /** Write the script that DLWAY runs as a background job on a kernel: it reports to a file, stops when asked, and saves into `output`. */
  kernel?: boolean;
  /** What a kernel run does when the GPU runs out of memory (hfFineTuneCodeGenerator.ts). */
  oomRecovery?: "same-numbers" | "allow-precision-change" | "off";
  /** Rows in each pass to start with: the split an earlier run on this GPU finished at. */
  microBatch?: number;
}

/** The script, requirements, notebook and rows for a graph. Refused, with the first thing that is wrong, while it is incomplete. */
export function hubScriptFromGraph(graph: ModelGraph, run: HubRunSettings, dataset: HubData | null, detail: { modelType?: string | null } | null): HubScript {
  const errors = hubGraphProblems(graph, dataset).filter((problem) => problem.severity === "error");
  if (errors.length > 0) return { ok: false, error: errors[0].message };
  if (!dataset) return { ok: false, error: "Bind a dataset: the script is written together with its rows." };

  const parts = hubParts(graph);
  const [model, adapter, head] = [parts.model[0], parts.adapter[0], parts.head[0]];
  const { inputColumn: textColumn, labelColumn } = hubColumns(graph);
  const task = hubTask(graph);
  const maxTokens = Number(parts.text[0].config.maxTokens);
  const maxLength = maxTokens > 0 ? Math.floor(maxTokens) : suggestMaxLength(dataset.records.map((record) => record[textColumn]));
  const classNames = labelColumn ? hubClassNames(dataset, labelColumn) : [];
  const targets = text(adapter.config.targetModules)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  const options: HFFineTuneOptions = {
    epochs: run.epochs,
    batchSize: run.batchSize,
    learningRate: Number(head.config.learningRate) || 0.0002,
    loraR: Number(adapter.config.r) || 8,
    loraAlpha: Number(adapter.config.alpha) || 16,
    loraDropout: Number(adapter.config.dropout) || 0,
    datasetFileName: HUB_DATASET_FILE,
    textColumn,
    labelColumn: labelColumn ?? undefined,
    classNames: labelColumn ? classNames : undefined,
    outputDir: run.kernel ? "output" : run.outputDir || "finetuned-model",
    ...(run.kernel ? { kernel: true, ...(run.oomRecovery ? { oomRecovery: run.oomRecovery } : null), ...(run.microBatch ? { microBatch: run.microBatch } : null) } : null),
    modelType: detail?.modelType,
    maxLength,
    splitColumn: findSplitColumn({ name: dataset.name, headers: dataset.headers, records: dataset.records }) ?? undefined,
    ...(targets.length > 0 ? { targetModules: targets } : null),
  };
  const modelId = text(model.config.modelId);
  const script = generateHFFineTuneScript({ modelId, task }, options);
  return {
    ok: true,
    bundle: {
      script,
      requirementsTxt: generateHFRequirementsTxt(),
      datasetCsv: csvText(dataset.headers, dataset.rows),
      datasetFileName: HUB_DATASET_FILE,
      notebook: generateHFFineTuneNotebook(script, { modelId, task, datasetFileName: HUB_DATASET_FILE }),
      modelId,
      task,
      textColumn,
      labelColumn,
      maxLength,
      classNames,
    },
  };
}

// ─── The graph behind a form ────────────────────────────────────────────────

export interface HubSettings {
  modelId: string;
  task: string;
  textColumn: string;
  /** The column of labels; null for a task without them. */
  labelColumn: string | null;
  learningRate: number;
  loraR: number;
  loraAlpha: number;
  loraDropout: number;
  /** Tokens, or 0 to fit the data. */
  maxTokens?: number;
  targetModules?: string;
}

const STEP = 100;

/** The graph a Hugging Face fine-tune form's settings amount to: the same blocks a person would draw. */
export function hubGraphFromSettings(settings: HubSettings): ModelGraph {
  const at = (index: number) => ({ x: 400, y: 40 + index * STEP });
  const node = (id: string, type: string, index: number, config: BuilderNodeData["config"]): BuilderNodeData => ({ id, type, ...at(index), config: { ...defaultsOf(type), ...config } });
  const nodes: BuilderNodeData[] = [
    node("hf_text", "hf_text", 0, { column: settings.textColumn, maxTokens: settings.maxTokens ?? 0 }),
    node("hf_model", "hf_pretrained", 1, { modelId: settings.modelId }),
    node("hf_adapter", "hf_lora", 2, { r: settings.loraR, alpha: settings.loraAlpha, dropout: settings.loraDropout, targetModules: settings.targetModules ?? "" }),
    node("hf_head", "hf_head", 3, { task: settings.task, learningRate: settings.learningRate }),
  ];
  if (settings.labelColumn) nodes.push(node("hf_output", "output", 4, { name: settings.labelColumn, targetColumn: settings.labelColumn, taskType: "classification", lossFn: "categorical_crossentropy" }));
  const ids = nodes.map((candidate) => candidate.id);
  const connections = ids.slice(1).map((to, index) => ({ id: `hf_link_${index + 1}`, fromNode: ids[index], fromPort: 0, toNode: to, toPort: 0 }));
  return { nodes, connections };
}

export interface HeadGraphSettings {
  modelId: string;
  /** What the encoder reads; text when omitted. */
  kind?: HeadInput;
  /** The column that holds each text, or names each picture's file (`media_ref`). */
  textColumn: string;
  /** The column of classes. */
  labelColumn: string;
  /** How many classes the label column has: the units of the last layer. */
  classes: number;
  /** A hidden layer of this many units between the encoder and the classes; 0 is a linear probe. */
  hidden?: number;
  dropout?: number;
}

/** The graph a head tuned in Fine-Tune amounts to: the same blocks a person would draw, to be opened on the canvas and edited there. */
export function headGraphFromSettings(settings: HeadGraphSettings): ModelGraph {
  const at = (index: number) => ({ x: 400, y: 40 + index * STEP });
  const node = (id: string, type: string, index: number, config: BuilderNodeData["config"]): BuilderNodeData => ({ id, type, ...at(index), config: { ...defaultsOf(type), ...config } });
  const inputType = settings.kind === "image" ? "hf_image" : "hf_text";
  const nodes: BuilderNodeData[] = [node(inputType, inputType, 0, { column: settings.textColumn }), node("hf_model", "hf_pretrained", 1, { modelId: settings.modelId })];
  if (settings.hidden && settings.hidden > 0) {
    nodes.push(node("head_hidden", "dense", nodes.length, { units: settings.hidden, activation: "relu" }));
    if (settings.dropout && settings.dropout > 0) nodes.push(node("head_dropout", "dropout", nodes.length, { p: settings.dropout }));
  }
  // Two classes are one sigmoid unit and a binary Output, as the builder draws them; more are a unit for each, softmax, and categorical loss.
  const binary = settings.classes <= 2;
  nodes.push(node("head_classes", "dense", nodes.length, binary ? { units: 1, activation: "sigmoid" } : { units: settings.classes, activation: "softmax" }));
  nodes.push(node("hf_output", "output", nodes.length, { name: settings.labelColumn, targetColumn: settings.labelColumn, taskType: binary ? "binary" : "classification", lossFn: binary ? "binary_crossentropy" : "categorical_crossentropy" }));
  const ids = nodes.map((candidate) => candidate.id);
  return { nodes, connections: ids.slice(1).map((to, index) => ({ id: `hf_link_${index + 1}`, fromNode: ids[index], fromPort: 0, toNode: to, toPort: 0 })) };
}

function defaultsOf(type: string): BuilderNodeData["config"] {
  const config: BuilderNodeData["config"] = {};
  for (const field of getLayerDef(type)?.fields ?? []) config[field.key] = field.default;
  return config;
}
