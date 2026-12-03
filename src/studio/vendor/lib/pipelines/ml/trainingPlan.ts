// Turns a saved Model Builder graph plus the data it will train on into the exact script the TF.js
// worker runs — and refuses, with a message that says what to change, whenever the graph and the
// data don't fit together. Model Builder itself lets the mismatches through (its Input node defaults
// to a 28×28×1 image, its last Dense layer isn't sized from the data, and with no Output node it
// trains on the last column), because there the user is looking at the result; a pipeline step runs
// unattended, so a graph that would silently train on the wrong thing must fail instead.
//
// Loads the code generator lazily: it is a large module the Studio's boot path shouldn't pay for.

import type { BuilderNodeData, Connection } from "@/components/studio/builder/BuilderCanvas";
import type { BoundDataset, OutputHeadConfig } from "@/components/studio/builder/tfCodeGenerator";

/** The `metadata.graph` Model Builder saves on a `modelGraph` asset. */
export interface SavedModelGraph {
  nodes: BuilderNodeData[];
  connections: Connection[];
  training?: {
    modelName?: string;
    epochs?: number;
    batchSize?: number;
    shuffle?: boolean;
    earlyStoppingEnabled?: boolean;
    earlyStoppingPatience?: number;
    seed?: number;
  };
}

/** One output the model is trained to predict, with the classes its target has in the data. */
export interface PlannedHead {
  name: string;
  targetColumn: string;
  taskType: OutputHeadConfig["taskType"];
  /** Sorted class labels for a classification or binary target; empty for regression. */
  classNames: string[];
}

export interface TrainingPlan {
  /** The complete script: a preamble reading the rows from `dlway.payload`, then the generated training code. */
  code: string;
  modelName: string;
  /** The first output — the only one for a single-output model. */
  head: OutputHeadConfig;
  /** Every output, in the order the model returns them (two or more for a multi-output model). */
  heads: PlannedHead[];
  featureNames: string[];
  /** Sorted class labels for the first output's classification target; empty for regression. */
  classNames: string[];
  epochs: number;
  batchSize: number;
  /** True when the data is a manifest of images: the model is trained on the pictures, not on feature columns. */
  images: boolean;
  warnings: string[];
}

export type TrainingPlanResult = { ok: true; plan: TrainingPlan } | { ok: false; message: string };

const NON_LAYER_TYPES = new Set(["cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box", "input", "output"]);

const PREAMBLE = ["const hubData = dlway.payload.hubData;", "const dataHeaders = dlway.payload.dataHeaders;", ""].join("\n");

/** The generated training code turns every feature value into `Number(value) || 0`: a text column
 *  would silently become a column of zeros, and blanks silently zeros too. Text must fail; blanks warn. */
export function checkNumericFeatures(
  records: Record<string, unknown>[],
  featureNames: string[],
): { ok: true; warnings: string[] } | { ok: false; message: string } {
  const warnings: string[] = [];
  for (const name of featureNames) {
    let missing = 0;
    for (const record of records) {
      const value = record[name];
      if (value === null || value === undefined || value === "") {
        missing++;
      } else if (Number.isNaN(Number(value))) {
        return { ok: false, message: `Feature column "${name}" isn't numeric (it contains "${String(value)}"). Encode it in a PrepFlow step first, or set its role to ignore in the Schema Editor.` };
      }
    }
    if (missing > 0) warnings.push(`Feature column "${name}" has ${missing} blank value(s), which are trained as 0.`);
  }
  return { ok: true, warnings };
}

/** What the saved graph says without any data: is it something this step can train at all. `head` is the first output; `heads` is all of them. */
export async function checkGraphTrainable(graph: SavedModelGraph | undefined): Promise<{ ok: true; head: OutputHeadConfig; heads: OutputHeadConfig[] } | { ok: false; message: string }> {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections) || graph.nodes.length === 0) {
    return { ok: false, message: "The model graph is empty, build it in Model Builder and save it." };
  }
  const [{ collectOutputHeads, topoSort }, { isClassicalGraph }] = await Promise.all([
    import("@/components/studio/builder/tfCodeGenerator"),
    import("@/components/studio/builder/classicalCodeGenerator"),
  ]);
  if (isClassicalGraph(graph.nodes)) {
    return { ok: false, message: "This graph uses a classical-ML node, which trains a different kind of model; only neural-network graphs can be trained here." };
  }
  // In the order the generated model returns its outputs (it collects them from the graph in topological order), so what is recorded
  // about the heads lines up with the model's outputs whichever order the nodes were drawn in.
  const heads = collectOutputHeads(topoSort(graph.nodes, graph.connections));
  if (heads.length === 0) {
    return { ok: false, message: "Set the target column on the graph's Output node in Model Builder, without one it would train on the last column of the data." };
  }
  if (new Set(heads.map((h) => h.name)).size !== heads.length) {
    return { ok: false, message: "Two Output nodes have the same name, give each Output node its own name in Model Builder." };
  }
  if (new Set(heads.map((h) => h.targetColumn)).size !== heads.length) {
    return { ok: false, message: "Two Output nodes predict the same column. Each Output node needs its own target column." };
  }
  return { ok: true, head: heads[0], heads };
}

/** A dataset of images is a manifest table: one row per image, `media_ref` naming the file (the same test the code generator makes). */
export function isImageManifest(headers: string[]): boolean {
  return headers.includes("media_ref") && headers.includes("sample_id");
}

/** Sets the worker's project, which is how it finds an image's file from a `media_ref` (see the worker's dlwayResolveMediaBlob). */
const projectPreamble = (projectId: string) => `globalThis.__dlwayProjectId = ${JSON.stringify(projectId)};\n`;

/** What a table that stays in the engine has told the planner, in place of the rows the planner would otherwise read: the classes of each target, and how many rows each partition has. */
export interface PagedPlanFacts {
  labelValues: Record<string, string[]>;
  pageRows: number;
  trainRows: number;
  valRows: number;
  testRows: number;
}

export async function planTraining(input: { graph: SavedModelGraph; dataset: BoundDataset; modelName?: string; /** The table is read a page at a time: its rows are not in `dataset`. */ paged?: PagedPlanFacts; /** Needed to train on images: the project their files are in. */ projectId?: string }): Promise<TrainingPlanResult> {
  const trainable = await checkGraphTrainable(input.graph);
  if (!trainable.ok) return trainable;
  const { head, heads } = trainable;
  const { dataset } = input;
  const multiOutput = heads.length > 1;

  for (const h of heads) {
    if (!dataset.headers.includes(h.targetColumn)) {
      return { ok: false, message: `The graph's target column "${h.targetColumn}" isn't in the training data (columns: ${dataset.headers.slice(0, 12).join(", ")}${dataset.headers.length > 12 ? ", …" : ""}).` };
    }
  }

  const { generateTFJSCode, resolveFeatureHeaders, computeLabelValues, topoSort } = await import("@/components/studio/builder/tfCodeGenerator");
  const images = isImageManifest(dataset.headers);
  let featureNames: string[] = [];
  const warnings: string[] = [];
  if (images) {
    // The training loop reads every image's file from `media_ref`; what each output predicts is any other column of the manifest.
    if (!input.projectId) return { ok: false, message: "Training on images needs to know which project their files are in." };
    for (const h of heads) {
      if (h.targetColumn === "media_ref" || h.targetColumn === "sample_id") {
        return { ok: false, message: `"${h.targetColumn}" names each image, so it can't be what the model predicts, set the Output node's target to a column that describes the image, such as "label".` };
      }
    }
  } else {
    featureNames = resolveFeatureHeaders(dataset, heads);
    if (featureNames.length === 0) return { ok: false, message: "There are no feature columns left once the target and split columns are set aside." };
    // A table that stays in the engine was checked there (pagedRows.ts gatherPagedFacts): it has no rows here to read.
    if (!input.paged) {
      const numeric = checkNumericFeatures(dataset.records, featureNames);
      if (!numeric.ok) return numeric;
      warnings.push(...numeric.warnings);
    }
  }

  const planned: PlannedHead[] = [];
  for (const h of heads) {
    if (h.taskType === "regression" && !input.paged) {
      // The generated code turns a target into `Number(value) || 0`: text would silently train as zeros.
      const bad = dataset.records.find((r) => r[h.targetColumn] !== null && r[h.targetColumn] !== undefined && r[h.targetColumn] !== "" && Number.isNaN(Number(r[h.targetColumn])));
      if (bad) return { ok: false, message: `The regression target "${h.targetColumn}" isn't numeric (it contains "${String(bad[h.targetColumn])}"). Set the Output node to classification, or encode the column first.` };
    }
    const labels = h.taskType === "regression" ? [] : input.paged ? (input.paged.labelValues[h.targetColumn] ?? []) : computeLabelValues(dataset, h.targetColumn);
    if (h.taskType === "classification" && labels.length < 2) {
      return { ok: false, message: `The target "${h.targetColumn}" has ${labels.length} distinct value(s); classification needs at least 2.` };
    }
    if (h.taskType === "binary" && labels.length !== 2) {
      return { ok: false, message: `The target "${h.targetColumn}" is set to binary but has ${labels.length} distinct values.` };
    }
    planned.push({ name: h.name, targetColumn: h.targetColumn, taskType: h.taskType, classNames: labels });
  }
  const classNames = planned[0].classNames;

  // Applied to a copy: the saved graph is never modified.
  const nodes: BuilderNodeData[] = input.graph.nodes.map((n) => ({ ...n, config: { ...n.config } }));

  const inputNode = nodes.find((n) => n.type === "input");
  if (inputNode && !images) inputNode.config.shape = String(featureNames.length);
  if (inputNode && images) {
    // Images are resized to the Input node's height, width and channels; a shape that isn't those three is set from the images.
    const dims = String(inputNode.config.shape ?? "").split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => !Number.isNaN(n) && n > 0);
    if (dims.length !== 3) {
      const first = dataset.records[0] ?? {};
      const fallback = [Number(first.height) || 224, Number(first.width) || 224, 3];
      inputNode.config.shape = fallback.join(",");
      warnings.push(`The Input node's shape isn't height, width, channels, so the images are resized to ${fallback.join("×")}.`);
    }
  }

  const layers = topoSort(nodes, input.graph.connections).filter((n) => !NON_LAYER_TYPES.has(n.type));
  const last = layers[layers.length - 1];
  if (!last && !multiOutput) return { ok: false, message: "The graph has no layers between its Input and Output." };
  if (multiOutput) {
    // Each output gets its own Dense layer, sized from its target when the model is built, so there is no last layer to check.
    if (!last) warnings.push("The graph has no layers between its Input and Outputs, so every output reads the inputs directly.");
  } else if (last.type === "dense") {
    const expectedUnits = head.taskType === "classification" ? classNames.length : 1;
    const expectedActivation = head.taskType === "regression" ? "linear" : head.taskType === "binary" ? "sigmoid" : "softmax";
    const units = Number(last.config.units || 128);
    if (units !== expectedUnits) {
      return {
        ok: false,
        message: `The last Dense layer has ${units} units, but the target "${head.targetColumn}" needs ${expectedUnits} (${head.taskType === "classification" ? `${classNames.length} classes, softmax` : head.taskType === "binary" ? "sigmoid" : "one linear output"}). Set its Units to ${expectedUnits} in Model Builder.`,
      };
    }
    const activation = String(last.config.activation || "relu");
    if (activation !== expectedActivation) {
      warnings.push(`The last Dense layer uses "${activation}" activation; a ${head.taskType} target normally uses "${expectedActivation}".`);
    }
  } else {
    warnings.push(`The last layer is "${last.type}", not Dense, so its output size couldn't be checked against the target.`);
  }

  const training = input.graph.training ?? {};
  const modelName = input.modelName?.trim() || training.modelName?.trim() || "model";
  const epochs = Math.max(1, Math.floor(training.epochs ?? 10));
  const batchSize = Math.max(1, Math.floor(training.batchSize ?? 32));
  const script = generateTFJSCode(nodes, input.graph.connections, dataset, {
    modelName,
    // Checkpoints and resume write to / read from a project folder, which a pipeline step doesn't use.
    checkpointFrequency: 0,
    resume: false,
    epochs,
    batchSize,
    shuffle: training.shuffle ?? true,
    ...(training.seed !== undefined ? { seed: training.seed } : {}),
    earlyStopping: { enabled: training.earlyStoppingEnabled ?? false, patience: training.earlyStoppingPatience ?? 3 },
    ...(input.paged ? { paged: input.paged } : {}),
  });

  return { ok: true, plan: { code: (images ? projectPreamble(input.projectId!) : "") + (input.paged ? "" : PREAMBLE) + script, modelName, head, heads: planned, featureNames, classNames, epochs, batchSize, images, warnings } };
}
