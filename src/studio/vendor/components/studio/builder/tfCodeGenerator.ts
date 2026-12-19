// Auto-generates TensorFlow.js code from the node graph

import type { BuilderNodeData, Connection } from "./BuilderCanvas";
import { HEAD_DEFAULTS } from "@/lib/fineTune/head/defaults";
import { inferModality } from "@/lib/ml/modalityHeuristics";
import type { ModelArtifactModality, ModelEncoderRef } from "@/lib/ml/modelArtifact";
import { isClassicalGraph, generateClassicalCode } from "./classicalCodeGenerator";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { nonFeatureColumnNames } from "@/lib/dataHub/schema/mlSchema";
import { WEIGHTED_LAYER_TYPES, isFrozen } from "./layerRegistry";
import { poolStride, tfBatchNormMomentum } from "./layerSettings";
import { asSeed, slotSeed } from "@/lib/repro/seed";
import { XRAY_PROBE_HELPER } from "@/lib/xray/probe";
import { layerName, startingWeightsLines } from "./startingWeights";

export { poolStride, tfBatchNormMomentum };

export interface GenerateTFJSCodeOptions {
  modelName?: string;
  /** Epoch interval to write a rolling checkpoint at. 0/undefined = off. */
  checkpointFrequency?: number;
  /** Resume from the last checkpoint for modelName, if one exists. */
  resume?: boolean;
  /** Number of training epochs. Default 10 (matches the previous hardcoded value). */
  epochs?: number;
  /** model.fit() batch size. Default 32 (matches the previous hardcoded value; image datasets
   *  keep their own smaller default — see IMAGE_DEFAULT_BATCH_SIZE below). */
  batchSize?: number;
  /** Shuffle training rows every epoch. Default true (TF.js's own model.fit() default). */
  shuffle?: boolean;
  /** Only build the model: every layer is named `S_<nodeId>` (a layer with weights keeps its `L_<nodeId>`), and the script prints what TF.js made of each layer, then ends
   *  (shapes/verify.ts reads it, to check the shape engine against the real library). No data is read and nothing trains. */
  buildOnly?: boolean;
  /** Measure what each layer does after every epoch (lib/xray): activations, gradients and how far the weights moved, on a fixed batch, in inference mode, reported as `xray` frames. Applies to a
   *  model whose losses are built in; trained on a table, pictures or pages. Training is unchanged: the same seed gives the same weights with it on and off. */
  xray?: boolean;
  /** With X-ray: probe about four times an epoch, not once (a run of fewer than five epochs does so in its first epoch anyway). */
  xrayDetailed?: boolean;
  /** The run's seed. With one, the starting weights of every layer, dropout and the shuffle all draw from it, so the same code on the same data trains the same way
   *  (lib/repro/seed.ts), and it picks the rows held out for validation. Without one the code is unseeded, as it always was, and the hold-out is seeded with 42. */
  seed?: number;
  /** The seed that draws the hold-out, when not the run's seed: the runs of one group can share a split. */
  splitSeed?: number;
  earlyStopping?: {
    enabled: boolean;
    /** Epochs with no improvement before stopping. Default 3. */
    patience?: number;
  };
  /** Begin from the weights of this saved model: every layer that has a layer of the same name and
   *  weight shapes in it starts from those weights, the rest from their initializers. The run reads the
   *  saved model as dlwayStartModel, which the Run button supplies (startingWeights.ts). */
  startFrom?: { name: string };
  /** The graph is a head on this pretrained encoder (hubGraph.ts's headGraphToModelGraph): its Input is the encoder's vector, and the
   *  dataset it trains on is the table of vectors the encoder made of the person's texts. The model it saves takes a text or a picture
   *  as its input, names the encoder (so Deployment runs it first) and records no feature columns, since the vector's columns are the
   *  encoder's and not the person's. */
  encoder?: ModelEncoderRef;
  /** Train on a table that is NOT in this script: every page of it is asked for with `dlway.pull` (a pipeline's training step answers from the query engine), so only a page is
   *  ever held. The classes of each target come from here (the dataset has no rows to read them from). Needs a "split" column; the rows of "train" train, "val" validate and "test"
   *  are evaluated once at the end. Tabular data only. */
  paged?: {
    labelValues: Record<string, string[]>;
    pageRows: number;
    trainRows: number;
    valRows: number;
    testRows: number;
  };
}

export interface BoundDataset {
  name: string;
  headers: string[];
  rows: (string | number)[][];
  records: Record<string, string | number>[];
  queryBacked?: boolean;
  /** Target column(s)/image shape carried through from PrepFlow — see BuilderCanvas.tsx's
   *  SharedDataset and lib/dataHub/materialize.ts. */
  modelMeta?: {
    targetColumns?: string[];
    imageShape?: [number, number, number];
  };
  /** The Schema Editor's saved ML column roles — see DataSource.mlSchema's own doc comment.
   *  Excludes id/timestamp/group/ignore/unresolved columns from featureHeaders below. */
  mlSchema?: DatasetMLSchema;
  /** The classes of a target the data engine already counted, for a table whose rows are not in the page (see SharedDataset.labelValues). */
  labelValues?: Record<string, string[]>;
  /** How many rows such a table has (see SharedDataset.totalRows). */
  totalRows?: number;
}

// One entry per "output" node with a real target column configured (Inspector.tsx renders
// a dataset-aware dropdown for this field once a dataset is bound). A graph with zero configured
// Output nodes falls back to the historical "last column is the target" convention below, so
// existing graphs/templates built before this field existed keep generating identical code.
export interface OutputHeadConfig {
  /** JS-safe identifier derived from the node's name/target column — used as the tf.model()
   *  output name and as a suffix on generated variable names (labelValues_<name>, ys_<name>, …). */
  name: string;
  targetColumn: string;
  taskType: "classification" | "binary" | "regression";
  lossFn: string;
  lossWeight: number;
}

export function topoSort(nodes: BuilderNodeData[], connections: Connection[]): BuilderNodeData[] {
  const inDeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) { inDeg.set(n.id, 0); adj.set(n.id, []); }
  for (const c of connections) {
    adj.get(c.fromNode)?.push(c.toNode);
    inDeg.set(c.toNode, (inDeg.get(c.toNode) || 0) + 1);
  }
  const queue = nodes.filter(n => (inDeg.get(n.id) || 0) === 0).map(n => n.id);
  const order: string[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of adj.get(cur) || []) {
      const d = (inDeg.get(next) || 1) - 1;
      inDeg.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  return order.map(id => nodeMap.get(id)!).filter(Boolean);
}

// Weight-initializer identifiers are validated against layerRegistry.ts's option lists (they're
// TF.js's own string identifiers, e.g. tf.layers.dense({ kernelInitializer: 'heNormal' })) — safe
// to interpolate directly without JSON.stringify since they're always one of those known values.
const VALID_INITIALIZERS = new Set([
  "glorotUniform", "glorotNormal", "heUniform", "heNormal", "leCunUniform", "leCunNormal",
  "randomNormal", "randomUniform", "zeros", "ones", "orthogonal",
]);
function initField(value: unknown, fallback: string): string {
  const v = String(value ?? "");
  return VALID_INITIALIZERS.has(v) ? v : fallback;
}
/** Builds a `, kernelInitializer: '...', biasInitializer: '...'`-style fragment for a weight-
 *  bearing layer. `pairs` is [configKey, tfPropName, fallback][] — only emits the ones present in
 *  the layer's own field set (see layerRegistry.ts's kernelInitField()/biasInitField() calls). */
function initArgs(c: Record<string, string | number>, pairs: [string, string, string][], seeding?: InitSeeding): string {
  return pairs
    .map(([key, prop, fallback]) => {
      const name = initField(c[key], fallback);
      // A seed of its own for each weight of each layer: adding a layer elsewhere does not change this one's starting weights.
      if (seeding && SEEDABLE_INITIALIZERS.has(name)) return `, ${prop}: tf.initializers.${name}({ seed: ${slotSeed(seeding.seed, seeding.nodeId, `${seeding.prefix ?? ""}${prop}`)} })`;
      return `, ${prop}: '${name}'`;
    })
    .join("");
}

/** What a layer's starting weights are drawn from: the run's seed, mixed with the layer's id and the weight's name. */
interface InitSeeding {
  seed: number;
  nodeId: string;
  /** Tells apart the layers one node is built as (a stack of recurrent layers). */
  prefix?: string;
}
/** The initializers that draw at random; zeros and ones have nothing to seed. */
const SEEDABLE_INITIALIZERS = new Set(["glorotUniform", "glorotNormal", "heUniform", "heNormal", "leCunUniform", "leCunNormal", "randomNormal", "randomUniform", "orthogonal"]);

/** The activation a Dense or Conv layer is built with, under TensorFlow.js's names. The registry's "none" is "linear" and SiLU is "swish". TensorFlow.js has no fused LeakyReLU, so
 *  such a layer is built linear and followed by a LeakyReLU layer of its own (`tfLayers`). */
function fusedActivation(value: unknown): string {
  const chosen = String(value || "relu");
  return chosen === "none" || chosen === "leaky_relu" ? "linear" : chosen === "silu" ? "swish" : chosen;
}
/** The layers whose activation is fused in, and whose LeakyReLU therefore becomes a layer after them. */
const FUSING = new Set(["dense", "conv1d", "conv2d"]);
export const ATTENTION_TYPES = new Set(["multi_head_attention", "self_attention"]);

/** Multi-head self-attention from TensorFlow.js's own layers (it has none): each head projects queries, keys and values of its own, scores every step against every other (scaled by
 *  the square root of the head's size), reads the values by those scores, and the heads are joined and projected. A saved model loads with no extra code. */
export const ATTENTION_HELPER = `
// Multi-head self-attention built from TensorFlow.js's own layers, so a saved model loads anywhere.
function dlwayAttention({ heads, dim, dropout, name, seeds }) {
  const size = dim / heads;
  const made = [];
  const keep = (layer) => { made.push(layer); return layer; };
  const dense = (units, layerName, seed) => keep(tf.layers.dense({ units, name: layerName, ...(seed === undefined ? {} : { kernelInitializer: tf.initializers.glorotUniform({ seed }) }) }));
  return {
    apply(x) {
      const read = [];
      for (let h = 0; h < heads; h++) {
        const q = dense(size, name + "_q" + h, seeds && seeds[3 * h]).apply(x);
        const k = dense(size, name + "_k" + h, seeds && seeds[3 * h + 1]).apply(x);
        const v = dense(size, name + "_v" + h, seeds && seeds[3 * h + 2]).apply(x);
        const scores = keep(tf.layers.rescaling({ scale: 1 / Math.sqrt(size), name: name + "_scale" + h })).apply(keep(tf.layers.dot({ axes: [2, 2], name: name + "_scores" + h })).apply([q, k]));
        let weights = keep(tf.layers.softmax({ axis: -1, name: name + "_weights" + h })).apply(scores);
        if (dropout > 0) weights = keep(tf.layers.dropout({ rate: dropout, name: name + "_drop" + h })).apply(weights);
        read.push(keep(tf.layers.dot({ axes: [2, 1], name: name + "_read" + h })).apply([weights, v]));
      }
      const joined = heads > 1 ? keep(tf.layers.concatenate({ axis: -1, name: name + "_joined" })).apply(read) : read[0];
      return dense(dim, name, seeds && seeds[3 * heads]).apply(joined);
    },
    countParams: () => made.reduce((sum, layer) => sum + layer.countParams(), 0),
    get trainableWeights() { return made.flatMap((layer) => layer.trainableWeights); },
  };
}`.trim();

/** The heads and size an attention node is built with. */
export function attentionSettings(node: Pick<BuilderNodeData, "type" | "config">): { heads: number; dim: number; dropout: number } {
  const heads = Math.max(1, Math.floor(Number(node.config.num_heads ?? (node.type === "multi_head_attention" ? 8 : 4)) || 1));
  const dim = Math.max(1, Math.floor(Number(node.config.embed_dim ?? 64) || 64));
  const dropout = Math.max(0, Number(node.config.dropout ?? 0) || 0);
  return { heads, dim, dropout: dropout < 1 ? dropout : 0 };
}

/** One recurrent layer as TF.js builds it. `returnSequences` is whether it hands on every step or only the last. */
function recurrentCore(type: "lstm" | "gru" | "simple_rnn", c: Record<string, string | number>, returnSequences: boolean, shapeStr: string, seeding?: InitSeeding): string {
  const initializers = initArgs(c, [["kernelInitializer", "kernelInitializer", "glorotUniform"], ["recurrentInitializer", "recurrentInitializer", "orthogonal"], ["biasInitializer", "biasInitializer", "zeros"]], seeding);
  if (type === "lstm") return `tf.layers.lstm({ units: ${c.hidden_size || 128}, returnSequences: ${returnSequences}, dropout: ${c.dropout || 0}${shapeStr}${initializers} })`;
  if (type === "gru") return `tf.layers.gru({ units: ${c.hidden_size || 128}, returnSequences: ${returnSequences}${shapeStr}${initializers} })`;
  return `tf.layers.simpleRNN({ units: ${c.hidden_size || 64}, returnSequences: ${returnSequences}${shapeStr}${initializers} })`;
}

function tfLayerCore(node: BuilderNodeData, isFirst: boolean, inputShape?: number[], seed?: number): string {
  const c = node.config;
  const shapeStr = isFirst && inputShape ? `, inputShape: [${inputShape.join(", ")}]` : "";
  const seeding: InitSeeding | undefined = seed === undefined ? undefined : { seed, nodeId: node.id };
  const kernelBias = initArgs(c, [["kernelInitializer", "kernelInitializer", "glorotUniform"], ["biasInitializer", "biasInitializer", "zeros"]], seeding);

  switch (node.type) {
    // ── Dense / Linear ──────────────────────────────────────────────────────
    case "dense":
      return `tf.layers.dense({ units: ${c.units ?? 128}, activation: '${fusedActivation(c.activation)}', useBias: ${c.use_bias !== "false"}${shapeStr}${kernelBias} })`;

    // ── Convolutional ────────────────────────────────────────────────────────
    case "conv2d":
      return `tf.layers.conv2d({ filters: ${c.out_channels || 32}, kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 1}, padding: '${c.padding || "same"}', activation: '${fusedActivation(c.activation)}'${shapeStr}${kernelBias} })`;
    case "conv3d":
      return `tf.layers.conv3d({ filters: ${c.out_channels || 32}, kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 1}, padding: '${c.padding || "same"}'${shapeStr}${kernelBias} })`;
    case "conv1d":
      return `tf.layers.conv1d({ filters: ${c.out_channels || 32}, kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 1}, padding: '${c.padding || "same"}', activation: '${fusedActivation(c.activation)}'${shapeStr}${kernelBias} })`;
    case "conv2d_transpose":
      return `tf.layers.conv2dTranspose({ filters: ${c.out_channels || 32}, kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 2}, padding: '${c.padding || "same"}'${shapeStr}${kernelBias} })`;
    case "depthwise_conv2d":
      return `tf.layers.depthwiseConv2d({ kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 1}, padding: '${c.padding || "same"}'${shapeStr}${initArgs(c, [["depthwiseInitializer", "depthwiseInitializer", "glorotUniform"], ["biasInitializer", "biasInitializer", "zeros"]], seeding)} })`;
    case "separable_conv2d":
      return `tf.layers.separableConv2d({ filters: ${c.out_channels || 32}, kernelSize: ${c.kernel_size || 3}, strides: ${c.stride || 1}, padding: '${c.padding || "same"}'${shapeStr}${initArgs(c, [["depthwiseInitializer", "depthwiseInitializer", "glorotUniform"], ["pointwiseInitializer", "pointwiseInitializer", "glorotUniform"], ["biasInitializer", "biasInitializer", "zeros"]], seeding)} })`;

    // ── Recurrent ────────────────────────────────────────────────────────────
    // One layer; Num Layers and Bidirectional make several of these in `tfLayers` below.
    case "lstm":
    case "gru":
    case "simple_rnn":
      return recurrentCore(node.type, c, c.return_sequences === "true", shapeStr, seeding);

    // ── Embedding ────────────────────────────────────────────────────────────
    case "embedding":
      return `tf.layers.embedding({ inputDim: ${c.num_embeddings || 10000}, outputDim: ${c.embedding_dim || 128}${shapeStr}${initArgs(c, [["embeddingsInitializer", "embeddingsInitializer", "randomUniform"]], seeding)} })`;

    // ── Reshape / Flatten ─────────────────────────────────────────────────────
    case "flatten":
      return `tf.layers.flatten(${isFirst && inputShape ? `{ inputShape: [${inputShape.join(", ")}] }` : "{}"})`;
    case "reshape": {
      const shape = String(c.shape || "").split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
      return `tf.layers.reshape({ targetShape: [${shape.join(", ")}]${shapeStr} })`;
    }

    // ── Dropout ──────────────────────────────────────────────────────────────
    case "dropout":
      return `tf.layers.dropout({ rate: ${c.p ?? 0.5}${shapeStr} })`;
    // Whole channels dropped together: one keep-or-drop draw per channel, shared across the steps or the pixels.
    case "spatial_dropout1d":
      return `tf.layers.dropout({ rate: ${c.p ?? 0.2}, noiseShape: [null, 1, null]${shapeStr} })`;
    case "spatial_dropout2d":
      return `tf.layers.dropout({ rate: ${c.p ?? 0.2}, noiseShape: [null, 1, 1, null]${shapeStr} })`;
    case "alpha_dropout":
      return `tf.layers.alphaDropout({ rate: ${c.p ?? 0.1}${shapeStr} })`;

    // ── Normalization ─────────────────────────────────────────────────────────
    case "batch_norm":
      return `tf.layers.batchNormalization({ momentum: ${tfBatchNormMomentum(c.momentum)}${shapeStr} })`;
    case "layer_norm":
      return `tf.layers.layerNormalization(${shapeStr ? `{ ${shapeStr.slice(2)} }` : "{}"})`;

    // ── Pooling ───────────────────────────────────────────────────────────────
    case "max_pool1d":
      return `tf.layers.maxPooling1d({ poolSize: ${c.kernel_size || 2}, strides: ${poolStride(c)}${shapeStr} })`;
    case "max_pool2d":
      return `tf.layers.maxPooling2d({ poolSize: [${c.kernel_size || 2}, ${c.kernel_size || 2}], strides: [${poolStride(c)}, ${poolStride(c)}]${shapeStr} })`;
    case "avg_pool1d":
      return `tf.layers.averagePooling1d({ poolSize: ${c.kernel_size || 2}, strides: ${poolStride(c)}${shapeStr} })`;
    case "avg_pool2d":
      return `tf.layers.averagePooling2d({ poolSize: [${c.kernel_size || 2}, ${c.kernel_size || 2}], strides: [${poolStride(c)}, ${poolStride(c)}]${shapeStr} })`;
    case "global_avg_pool2d":
      return `tf.layers.globalAveragePooling2d(${isFirst && inputShape ? `{ inputShape: [${inputShape.join(", ")}] }` : "{}"})`;
    case "global_max_pool2d":
      return `tf.layers.globalMaxPooling2d(${isFirst && inputShape ? `{ inputShape: [${inputShape.join(", ")}] }` : "{}"})`;

    // ── Activations (standalone) ──────────────────────────────────────────────
    case "relu":       return `tf.layers.reLU(${shapeStr ? `{ ${shapeStr.slice(2)} }` : "{}"})`;
    case "leaky_relu": return `tf.layers.leakyReLU({ alpha: ${c.negative_slope || 0.01}${shapeStr} })`;
    case "softmax":    return `tf.layers.softmax({ axis: ${c.dim || -1}${shapeStr} })`;
    case "sigmoid":    return `tf.layers.activation({ activation: 'sigmoid'${shapeStr} })`;
    case "tanh_act":   return `tf.layers.activation({ activation: 'tanh'${shapeStr} })`;
    case "gelu":       return `tf.layers.activation({ activation: 'gelu'${shapeStr} })`;
    case "silu":       return `tf.layers.activation({ activation: 'swish'${shapeStr} })`;

    // ── Attention / Transformer ────────────────────────────────────────────────
    case "multi_head_attention":
    case "self_attention": {
      // Not one layer: ATTENTION_HELPER builds it from several, and the model is wired with tensors (never a tf.sequential list).
      const { heads, dim, dropout } = attentionSettings(node);
      const seeds = seed === undefined ? "" : `, seeds: [${Array.from({ length: 3 * heads + 1 }, (_, i) => slotSeed(seed, node.id, `attention.${i}`)).join(", ")}]`;
      return `dlwayAttention({ heads: ${heads}, dim: ${dim}, dropout: ${dropout}, name: ${JSON.stringify(layerName(node))}${seeds} })`;
    }

    // ── Merge layers ───────────────────────────────────────────────────────────
    case "add":      return `tf.layers.add()`;
    case "multiply": return `tf.layers.multiply()`;
    case "average":  return `tf.layers.average()`;
    case "concatenate": return `tf.layers.concatenate({ axis: ${c.axis ?? -1} })`;

    // ── Skip / meta ────────────────────────────────────────────────────────────
    case "input":
    case "output":
    case "comment":
    case "group_box":
      return "";

    default:
      return `/* ${node.type}, no TF.js mapping */`;
  }
}

/** A layer as written in the code. A layer with weights is given its node's name — what a later run
 *  matches saved weights by — and `trainable: false` when it is frozen. */
export function tfLayer(node: BuilderNodeData, isFirst: boolean, inputShape?: number[], nameAll = false, seed?: number): string {
  const layer = tfLayerCore(node, isFirst, inputShape, seed);
  // Attention names its own layers.
  if (ATTENTION_TYPES.has(node.type)) return layer;
  if (!WEIGHTED_LAYER_TYPES.has(node.type)) return nameAll && layer.endsWith(" })") || nameAll && layer.endsWith("({})") ? named(layer, unweightedName(node), false) : layer;
  return named(layer, layerName(node), isFrozen(node));
}

/** The name an unweighted layer is given when the model is only built, so the report can say which layer is which. */
export function unweightedName(node: Pick<BuilderNodeData, "id">): string {
  return `S_${node.id.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

/** The line a build-only script prints its report after. */
export const BUILD_REPORT_MARK = "__dlway_layer_shapes__:";

/** The layer text with a name (and `trainable: false`) added to its options. */
function named(layer: string, name: string, frozen: boolean): string {
  const extra = `name: ${JSON.stringify(name)}${frozen ? ", trainable: false" : ""}`;
  if (layer.endsWith("({})")) return `${layer.slice(0, -3)}{ ${extra} })`;
  return layer.endsWith(" })") ? `${layer.slice(0, -3)}, ${extra} })` : layer;
}

/** How many layers a node builds, and whether each is wrapped to read the steps both ways. Only a recurrent node has more than one layer or a direction. */
export function recurrentPlan(node: BuilderNodeData): { stacked: number; bidirectional: boolean } | null {
  if (node.type !== "lstm" && node.type !== "gru" && node.type !== "simple_rnn") return null;
  const count = Math.floor(Number(node.config.num_layers ?? 1));
  return { stacked: Number.isFinite(count) && count > 1 ? Math.min(count, 16) : 1, bidirectional: node.type !== "simple_rnn" && node.config.bidirectional === "true" };
}

/** Every layer a node is built as, in order. One for nearly every node; a recurrent node with Num Layers above 1 is a stack (each layer but the last hands its steps
 *  on), and with Bidirectional each layer reads the steps both ways and joins the two. The first layer keeps the node's name, so a saved model's weights find it; the
 *  others are `<name>_2`, `<name>_3`. */
export function tfLayers(node: BuilderNodeData, isFirst: boolean, inputShape?: number[], nameAll = false, seed?: number): string[] {
  const plan = recurrentPlan(node);
  if (FUSING.has(node.type) && node.config.activation === "leaky_relu") return [tfLayer(node, isFirst, inputShape, nameAll, seed), named(`tf.layers.leakyReLU({ alpha: 0.01 })`, `${layerName(node)}_2`, false)];
  if (!plan || (plan.stacked === 1 && !plan.bidirectional)) return [tfLayer(node, isFirst, inputShape, nameAll, seed)];
  const type = node.type as "lstm" | "gru" | "simple_rnn";
  const c = node.config;
  const frozen = isFrozen(node);
  const shape = isFirst && inputShape ? `, inputShape: [${inputShape.join(", ")}]` : "";
  const layers: string[] = [];
  for (let step = 0; step < plan.stacked; step++) {
    const last = step === plan.stacked - 1;
    const returnSequences = last ? c.return_sequences === "true" : true;
    const name = step === 0 ? layerName(node) : `${layerName(node)}_${step + 1}`;
    if (plan.bidirectional) {
      // TF.js builds the backward layer from the forward layer's own settings, so a seed given here would start both directions from the same weights: they draw from the run's generator instead.
      const inner = recurrentCore(type, c, returnSequences, "");
      layers.push(named(`tf.layers.bidirectional({ layer: ${inner}, mergeMode: 'concat'${step === 0 ? shape : ""} })`, name, frozen));
    } else {
      layers.push(named(recurrentCore(type, c, returnSequences, step === 0 ? shape : "", seed === undefined ? undefined : { seed, nodeId: node.id, prefix: `${step}.` }), name, frozen));
    }
  }
  return layers;
}

// TF.js has no native AdamW — its `adamax` isn't AdamW (different second-moment formula, no
// decoupled weight decay), so a real AdamW (Loshchilov & Hutter's decoupled weight decay: the
// weight-decay term is subtracted directly from the parameter, not folded into the gradient
// before the Adam moment updates) needs its own class. Verified extendable and drop-in
// compatible with model.compile({ optimizer }) — `tf.Optimizer` is public API, and
// `tf.engine().registeredVariables` (also public) is how TF.js's own built-in optimizers look up
// a trainable variable by name inside applyGradients().
export const ADAMW_OPTIMIZER_HELPER = `
class AdamW extends tf.Optimizer {
  static get className() { return 'AdamW'; }
  constructor(learningRate, beta1, beta2, epsilon, weightDecay) {
    super();
    this.learningRate = learningRate;
    this.beta1 = beta1;
    this.beta2 = beta2;
    this.epsilon = epsilon;
    this.weightDecay = weightDecay;
    this.accumulatedFirstMoment = [];
    this.accumulatedSecondMoment = [];
    tf.tidy(() => {
      this.accBeta1 = tf.scalar(beta1).variable();
      this.accBeta2 = tf.scalar(beta2).variable();
    });
  }
  applyGradients(variableGradients) {
    const varNames = Array.isArray(variableGradients)
      ? variableGradients.map((v) => v.name)
      : Object.keys(variableGradients);
    tf.tidy(() => {
      const oneMinusAccBeta1 = tf.sub(1, this.accBeta1);
      const oneMinusAccBeta2 = tf.sub(1, this.accBeta2);
      varNames.forEach((name, i) => {
        const value = tf.engine().registeredVariables[name];
        if (this.accumulatedFirstMoment[i] == null) {
          this.accumulatedFirstMoment[i] = { originalName: \`\${name}/m\`, variable: tf.tidy(() => tf.zerosLike(value).variable(false)) };
        }
        if (this.accumulatedSecondMoment[i] == null) {
          this.accumulatedSecondMoment[i] = { originalName: \`\${name}/v\`, variable: tf.tidy(() => tf.zerosLike(value).variable(false)) };
        }
        const gradient = Array.isArray(variableGradients) ? variableGradients[i].tensor : variableGradients[name];
        if (gradient == null) return;
        const firstMoment = this.accumulatedFirstMoment[i].variable;
        const secondMoment = this.accumulatedSecondMoment[i].variable;
        const newFirstMoment = tf.add(tf.mul(firstMoment, this.beta1), tf.mul(gradient, 1 - this.beta1));
        const newSecondMoment = tf.add(tf.mul(secondMoment, this.beta2), tf.mul(tf.square(gradient), 1 - this.beta2));
        const biasCorrectedFirstMoment = tf.div(newFirstMoment, oneMinusAccBeta1);
        const biasCorrectedSecondMoment = tf.div(newSecondMoment, oneMinusAccBeta2);
        firstMoment.assign(newFirstMoment);
        secondMoment.assign(newSecondMoment);
        // Decoupled weight decay, subtracted directly from the parameter, separate from the
        // Adam gradient step. This is what distinguishes AdamW from Adam + L2-regularized grads.
        const adamStep = tf.div(biasCorrectedFirstMoment, tf.add(tf.sqrt(biasCorrectedSecondMoment), this.epsilon));
        const decay = tf.mul(value, this.learningRate * this.weightDecay);
        const newValue = tf.sub(tf.sub(value, tf.mul(adamStep, this.learningRate)), decay);
        value.assign(newValue);
      });
      this.accBeta1.assign(tf.mul(this.accBeta1, this.beta1));
      this.accBeta2.assign(tf.mul(this.accBeta2, this.beta2));
    });
    this.incrementIterations();
  }
  dispose() {
    this.accBeta1.dispose();
    this.accBeta2.dispose();
    if (this.accumulatedFirstMoment != null) tf.dispose(this.accumulatedFirstMoment.map((v) => v.variable));
    if (this.accumulatedSecondMoment != null) tf.dispose(this.accumulatedSecondMoment.map((v) => v.variable));
  }
  getConfig() {
    return { learningRate: this.learningRate, beta1: this.beta1, beta2: this.beta2, epsilon: this.epsilon, weightDecay: this.weightDecay };
  }
}`.trim();

function parseBetas(raw: unknown): [number, number] {
  const parts = String(raw ?? "0.9,0.999").split(",").map((s) => Number(s.trim()));
  const beta1 = Number.isFinite(parts[0]) ? parts[0] : 0.9;
  const beta2 = Number.isFinite(parts[1]) ? parts[1] : 0.999;
  return [beta1, beta2];
}

/** Builds the exact `tf.train.xxx(...)`/`new AdamW(...)` expression for whichever optimizer node
 *  is on the canvas (last one wins, matching the historical single-optimizer-per-graph
 *  convention), plus whether ADAMW_OPTIMIZER_HELPER needs to be emitted. Also returns the legacy
 *  fallback loss for graphs with no configured Output node (see collectOutputHeads()). */
export function getLossAndOptimizer(nodes: BuilderNodeData[], defaultLearningRate = 0.001): { loss: string; optimizerExpr: string; needsAdamW: boolean } {
  let loss = "categoricalCrossentropy";
  let optimizerExpr = `tf.train.adam(${defaultLearningRate}, 0.9, 0.999, 1e-7)`;
  let needsAdamW = false;

  for (const n of nodes) {
    switch (n.type) {
      case "cross_entropy": loss = "categoricalCrossentropy"; break;
      case "mse_loss":      loss = "meanSquaredError"; break;
      case "bce_loss":      loss = "binaryCrossentropy"; break;
      case "adam": {
        const lr = Number(n.config.lr) || 0.001;
        const [beta1, beta2] = parseBetas(n.config.betas);
        const epsilon = Number(n.config.epsilon) || 1e-7;
        optimizerExpr = `tf.train.adam(${lr}, ${beta1}, ${beta2}, ${epsilon})`;
        needsAdamW = false;
        break;
      }
      case "adamw": {
        const lr = Number(n.config.lr) || 0.001;
        const [beta1, beta2] = parseBetas(n.config.betas);
        const epsilon = Number(n.config.epsilon) || 1e-7;
        const weightDecay = Number(n.config.weight_decay) || 0;
        optimizerExpr = `new AdamW(${lr}, ${beta1}, ${beta2}, ${epsilon}, ${weightDecay})`;
        needsAdamW = true;
        break;
      }
      case "sgd": {
        const lr = Number(n.config.lr) || 0.01;
        const momentum = Number(n.config.momentum) || 0;
        optimizerExpr = momentum > 0 ? `tf.train.momentum(${lr}, ${momentum})` : `tf.train.sgd(${lr})`;
        needsAdamW = false;
        break;
      }
      case "rmsprop": {
        const lr = Number(n.config.lr) || 0.001;
        const decay = n.config.decay !== undefined ? Number(n.config.decay) : 0.9;
        const momentum = Number(n.config.momentum) || 0;
        const epsilon = Number(n.config.epsilon) || 1e-7;
        const centered = n.config.centered === "true";
        optimizerExpr = `tf.train.rmsprop(${lr}, ${decay}, ${momentum}, ${epsilon}, ${centered})`;
        needsAdamW = false;
        break;
      }
    }
  }
  return { loss, optimizerExpr, needsAdamW };
}

function sanitizeIdentifier(name: string): string {
  const cleaned = name.trim().replace(/[^a-zA-Z0-9_]/g, "_").replace(/^([0-9])/, "_$1");
  return cleaned || "output";
}

// TF.js's model.compile({ loss }) accepts either a built-in string identifier or a function
// reference — unlike Keras, it has no built-in string for Huber, so that one is special-cased to
// an inline helper function (HUBER_LOSS_HELPER below) referenced by identity instead of by name.
const TFJS_LOSS_NAMES: Record<string, string> = {
  categorical_crossentropy: "categoricalCrossentropy",
  sparse_categorical_crossentropy: "sparseCategoricalCrossentropy",
  binary_crossentropy: "binaryCrossentropy",
  mse: "meanSquaredError",
  mae: "meanAbsoluteError",
  huber: "huberLoss",
};

export const HUBER_LOSS_HELPER = `
// TF.js has no built-in string identifier for Huber loss (unlike Keras), standard smooth-L1
// formulation (delta=1), referenced by function identity in model.compile() below.
function huberLoss(yTrue, yPred) {
  return tf.tidy(() => {
    const delta = 1.0;
    const absError = tf.abs(tf.sub(yPred, yTrue));
    const quadratic = tf.minimum(absError, delta);
    const linear = tf.sub(absError, quadratic);
    return tf.mean(tf.add(tf.mul(0.5, tf.square(quadratic)), tf.mul(delta, linear)));
  });
}`.trim();

/** Returns the exact text to place after `loss: ` in a compile() call — quoted string for a
 *  built-in TF.js loss, or the bare `huberLoss` identifier for the one loss TF.js has no string
 *  for. */
function lossReference(lossFn: string): string {
  const name = TFJS_LOSS_NAMES[lossFn] ?? "categoricalCrossentropy";
  return name === "huberLoss" ? "huberLoss" : `'${name}'`;
}

/** Collects every "output" node with a real target column configured — see Inspector.tsx's
 *  dataset-aware dropdown for that field. Zero heads means "no Output node has been configured
 *  yet"; callers fall back to the historical last-column convention in that case so existing
 *  graphs built before this field existed keep generating identical code. */
export function collectOutputHeads(nodes: BuilderNodeData[]): OutputHeadConfig[] {
  return nodes
    .filter((n) => n.type === "output" && String(n.config.targetColumn ?? "").trim().length > 0)
    .map((n) => {
      const targetColumn = String(n.config.targetColumn).trim();
      const taskType = (["classification", "binary", "regression"].includes(String(n.config.taskType))
        ? n.config.taskType
        : "classification") as OutputHeadConfig["taskType"];
      const lossFn = String(
        n.config.lossFn || (taskType === "regression" ? "mse" : taskType === "binary" ? "binary_crossentropy" : "categorical_crossentropy"),
      );
      const lossWeight = Number(n.config.lossWeight ?? 1) || 1;
      return { name: sanitizeIdentifier(String(n.config.name || targetColumn)), targetColumn, taskType, lossFn, lossWeight };
    });
}

export function computeLabelValues(dataset: BoundDataset, column: string): string[] {
  if (dataset.labelValues?.[column]) return dataset.labelValues[column];
  if (!dataset.records?.length) return [];
  return Array.from(new Set(dataset.records.map((r) => String(r[column])))).sort();
}

/** Builds the `ys` (or one head's `ys_<name>`) tensor-construction expression against a given
 *  rows-array variable name, matching `head.taskType`/`lossFn`: one-hot for categorical
 *  crossentropy, a plain class-index column for sparse categorical or binary, a numeric column for
 *  regression. `labelValuesVar` is only read for classification/binary. */
function ysExpr(head: OutputHeadConfig, rowsVar: string, labelValuesVar: string): string {
  const col = JSON.stringify(head.targetColumn);
  if (head.taskType === "regression") {
    return `tf.tensor2d(${rowsVar}.map((r) => [Number(r[${col}]) || 0]))`;
  }
  if (head.taskType === "binary" || head.lossFn === "sparse_categorical_crossentropy") {
    return `tf.tensor2d(${rowsVar}.map((r) => [${labelValuesVar}.indexOf(String(r[${col}]))]))`;
  }
  return `tf.oneHot(tf.tensor1d(${rowsVar}.map((r) => ${labelValuesVar}.indexOf(String(r[${col}]))), 'int32'), ${labelValuesVar}.length)`;
}

export function headUnitsAndActivation(head: OutputHeadConfig, labelValuesVar: string): { units: string; activation: string } {
  if (head.taskType === "regression") return { units: "1", activation: "linear" };
  if (head.taskType === "binary") return { units: "1", activation: "sigmoid" };
  return { units: `${labelValuesVar}.length`, activation: "softmax" };
}

/** The per-epoch structured metrics line emitted inside every fit() onEpochEnd callback (the
 *  console text above it is for people; this is for callers that chart or record training, e.g. a
 *  pipeline's training step). `logs.acc` is TF.js's key for the "accuracy" metric. */
const EPOCH_METRICS_LINE =
  '        dlway.reportMetrics({ kind: "epoch", epoch: epoch + 1, totalEpochs: TOTAL_EPOCHS, loss: logs.loss, valLoss: logs.val_loss, accuracy: logs.acc ?? logs.accuracy, valAccuracy: logs.val_acc ?? logs.val_accuracy });';

/** Progress within an epoch, for the Model Builder's progress bar (lib/studio/runConsole.ts): which batch of how many, a few
 *  times a second at most, and always the last one. Between two epoch reports a long epoch otherwise shows nothing moving. */
export const PROGRESS_HELPER = [
  "let __progressAt = 0;",
  "function __progress(epoch, done, total) {",
  "  const now = Date.now();",
  "  if (done < total && now - __progressAt < 200) return;",
  "  __progressAt = now;",
  "  dlway.reportMetrics({ kind: 'batch', epoch: epoch + 1, totalEpochs: TOTAL_EPOCHS, batch: done, totalBatches: total });",
  "}",
];

/** Chooses the validation rows when the data does not say which they are: a fraction of the rows, at
 *  random, from every class — so a file sorted by class is not validated on its last class only — and the
 *  same rows on every run, so two runs' validation numbers can be compared. Rows keep their order in both
 *  halves (a run that does not shuffle must not find them sorted by class). A class with one row stays in
 *  training. `column` is the label column, or null for a regression target, where the rows are drawn
 *  from one pool. This is the code the generated script carries; the same text is what the tests run. */
export const HOLD_OUT_HELPER = [
  "function __holdOut(rows, column, fraction, seedValue) {",
  "  let seed = seedValue === undefined ? 42 : seedValue | 0;",
  "  const random = () => {",
  "    seed = (seed + 0x6D2B79F5) | 0;",
  "    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);",
  "    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;",
  "    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;",
  "  };",
  "  const groups = new Map();",
  "  rows.forEach((row, index) => {",
  "    const key = column ? String(row[column]) : '';",
  "    if (!groups.has(key)) groups.set(key, []);",
  "    groups.get(key).push(index);",
  "  });",
  "  const held = new Set();",
  "  for (const indices of groups.values()) {",
  "    if (indices.length < 2) continue;",
  "    for (let i = indices.length - 1; i > 0; i--) {",
  "      const j = Math.floor(random() * (i + 1));",
  "      [indices[i], indices[j]] = [indices[j], indices[i]];",
  "    }",
  "    const count = Math.min(indices.length - 1, Math.max(1, Math.round(indices.length * fraction)));",
  "    for (const index of indices.slice(0, count)) held.add(index);",
  "  }",
  "  return { train: rows.filter((_, index) => !held.has(index)), val: rows.filter((_, index) => held.has(index)) };",
  "}",
].join("\n");

/** The dataset columns fed to the model as features: every column except the configured target
 *  column(s), a PrepFlow "split" column, and any column the Schema Editor's ML roles mark as not a
 *  real feature. With no configured Output node, the historical "last column is the target"
 *  convention applies. Exported so a caller that has to describe or validate the model's inputs
 *  (feature count, feature names) uses exactly the columns the generated code will. */
export function resolveFeatureHeaders(dataset: BoundDataset | null | undefined, outputHeads: OutputHeadConfig[]): string[] {
  if (!dataset) return [];
  const targetColumnNames = outputHeads.map((h) => h.targetColumn);
  const nonFeatureNames = nonFeatureColumnNames(dataset.mlSchema);
  return outputHeads.length > 0
    ? dataset.headers.filter((h) => !targetColumnNames.includes(h) && h !== "split" && !nonFeatureNames.includes(h))
    : dataset.headers.slice(0, -1).filter((h) => h !== "split" && !nonFeatureNames.includes(h));
}

export function generateTFJSCode(
  nodes: BuilderNodeData[],
  connections: Connection[],
  dataset?: BoundDataset | null,
  options?: GenerateTFJSCodeOptions,
): string {
  // A "Classical ML" node (Linear/Logistic Regression, …) isn't a layer that stitches into a
  // tf.sequential() stack — it's a complete, self-contained training algorithm. Route the whole
  // graph to classicalCodeGenerator.ts instead of falling through to the NN-layer path below.
  // Every call site of generateTFJSCode gets this for free with no changes on their end.
  if (isClassicalGraph(nodes)) {
    return generateClassicalCode(nodes, dataset, options?.seed !== undefined && Number.isFinite(options.seed) ? { seed: options.seed } : {});
  }

  const sorted = topoSort(nodes, connections);
  if (sorted.length !== nodes.length) throw new Error('The model graph contains a cycle or invalid connection.');

  const skipTypes = new Set(["cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box"]);
  const inputNodes = sorted.filter(n => n.type === "input");
  const moduleNodes = sorted.filter(n => !skipTypes.has(n.type) && n.type !== "input" && n.type !== "output");
  const outputHeads = collectOutputHeads(sorted);
  // A head on an encoder starts at the rate calibrated for one (lib/fineTune/head/defaults.ts): Adam's usual 0.001 is too slow for the few hundred
  // steps a head takes on vectors of length 1. An Adam layer on the canvas still decides it.
  const { loss: legacyLoss, optimizerExpr, needsAdamW } = getLossAndOptimizer(sorted, options?.encoder ? HEAD_DEFAULTS.learningRate : undefined);

  // Image-manifest datasets (from folder/media imports — see DataHub.tsx's
  // buildMediaManifestRow) carry sample_id/media_ref/width/height/label columns rather than flat
  // numeric features.
  const isImageManifest =
    !!dataset && dataset.headers.includes("media_ref") && dataset.headers.includes("sample_id");

  // Feature columns exclude every configured target column. Falls back to the historical "last
  // column is the target" convention when no Output node has been configured yet, so existing
  // graphs/templates keep generating identical code. Also excludes any column the Schema Editor's
  // saved ML roles marked as not a real feature (id/timestamp/group/ignore/unresolved) — a no-op
  // when the dataset was never run through that editor.
  const featureHeaders = resolveFeatureHeaders(dataset, outputHeads);

  // Determine input shape from dataset or input node config. The "input" layer's only declared
  // field is `shape` (a comma-separated dims string — see layerRegistry.ts), not `units`; reading
  // `units` here meant editing the visible Shape field in the UI had no effect on generated code.
  let inputShape: number[] = [];
  if (inputNodes.length > 0) {
    const inp = inputNodes[0];
    const parsedShape = String(inp.config.shape ?? "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0);
    if (parsedShape.length > 0) inputShape = parsedShape;
  } else if (isImageManifest && dataset) {
    // Prefer the deterministic shape from a PrepFlow Image Resize step (lib/ml/preprocessing/
    // transforms/imaging/imageResize.ts writes it into df.metadata.imageShape, threaded through
    // materialize.ts) over guessing from a row's raw, pre-resize width/height.
    const firstRow = dataset.records?.[0];
    inputShape = dataset.modelMeta?.imageShape ?? [Number(firstRow?.height) || 224, Number(firstRow?.width) || 224, 3];
  } else if (dataset) {
    inputShape = [featureHeaders.length];
  }

  // A table may feed a model that reads pictures or sequences (8 × 8 × 1 from 64 columns): the model reshapes each row itself, so everything that feeds it keeps giving flat rows.
  const reshapeRows = !!dataset && !isImageManifest && !options?.encoder && inputNodes.length > 0 && inputShape.length > 1 && inputShape.reduce((a, b) => a * b, 1) === featureHeaders.length ? inputShape : null;
  if (reshapeRows) inputShape = [featureHeaders.length];

  const buildOnly = options?.buildOnly === true;
  // X-ray (lib/xray): layers are named from their nodes so a finding lands on the right one, and a probe runs after each epoch.
  const xrayLoss = (() => {
    if (options?.xray !== true || buildOnly) return null;
    const known = (name: string) => ["categoricalCrossentropy", "binaryCrossentropy", "meanSquaredError"].includes(name);
    // Several outputs: each with its own loss, summed.
    if (outputHeads.length >= 2) {
      const heads = outputHeads.map((head) => ({ output: head.name, loss: TFJS_LOSS_NAMES[head.lossFn] ?? "categoricalCrossentropy" }));
      return heads.every((head) => known(head.loss)) ? heads : null;
    }
    const name = outputHeads.length === 1 ? (TFJS_LOSS_NAMES[outputHeads[0].lossFn] ?? "categoricalCrossentropy") : legacyLoss;
    return known(name) ? name : null;
  })();
  /** The probes around a fit() on tensors: after each epoch, and (detailed, or the first epoch of a short run) about four times within it. */
  const xrayFit = (xs: string, ys: string) => (xrayLoss === null ? [] : [
    `const __xraySteps = Math.max(1, Math.ceil(${xs}.shape[0] / ${batchSize}));`,
    "const __xrayEvery = Math.max(1, Math.round(__xraySteps / 4));",
    "let __xrayEpoch = 0, __xraySince = 0;",
    `async function __xrayNow(epoch) { const __frame = await __xray.probe(model, ${xs}, ${ys}, ${JSON.stringify(xrayLoss)}, epoch, __xraySince); __xraySince = 0; if (__frame) dlway.reportMetrics(__frame); }`,
  ]);
  /** Batches in one epoch of a fit() on `xs`, `heldOut` of its rows going to validation. */
  const progressFit = (xs: string, heldOut = 0) => [`const __progressSteps = Math.max(1, Math.ceil(${xs}.shape[0] * ${1 - heldOut} / ${batchSize}));`];
  /** Reports where the epoch is. TF.js calls onYield on its own timer, so the loss is not read back after every batch for it. */
  const progressCallback = () => ["      onYield: async (epoch, batch) => { __progress(epoch, batch + 1, __progressSteps); },"];
  const xrayCallbacks = () => (xrayLoss === null ? [] : [
    "      onEpochBegin: async (epoch) => { __xrayEpoch = epoch; },",
    `      onBatchEnd: async (batch) => { __xraySince++; if ((${options?.xrayDetailed === true} || (TOTAL_EPOCHS < 5 && __xrayEpoch === 0)) && (batch + 1) % __xrayEvery === 0 && batch + 1 < __xraySteps) await __xrayNow(__xrayEpoch + (batch + 1) / __xraySteps); },`,
  ]);
  // The seed the weights, dropout and shuffle draw from (a build-only script draws nothing).
  const runSeed = buildOnly ? undefined : asSeed(options?.seed);
  const modelName = options?.modelName?.trim() || "my-model";
  const checkpointFrequency = options?.checkpointFrequency ?? 0;
  const resume = options?.resume ?? false;
  const epochs = Math.max(1, Math.floor(options?.epochs ?? 10));
  const batchSize = Math.max(1, Math.floor(options?.batchSize ?? 32));
  const shuffle = options?.shuffle ?? true;
  const earlyStoppingEnabled = options?.earlyStopping?.enabled ?? false;
  const earlyStoppingPatience = Math.max(1, Math.floor(options?.earlyStopping?.patience ?? 3));
  // Only ever used as a last resort when the bound dataset has no PrepFlow "split" column —
  // PrepFlow's Dataset Split step is the one place train/val/test fractions are configured;
  // this is not user-configurable here to avoid two competing split controls.
  const FALLBACK_VALIDATION_SPLIT = 0.2;
  /** `callbacks: {` opens a bare onEpochEnd object (unchanged from before) unless early stopping
   *  is enabled, in which case it opens an array so tf.callbacks.earlyStopping() (a real Callback
   *  instance) can sit alongside it. The plain onEpochEnd object must be explicitly wrapped in
   *  `new tf.CustomCallback(...)` in that array form — verified that mixing a raw object literal
   *  with a real Callback instance in the same callbacks array throws
   *  "this.getMonitorValue is not a function" inside tfjs-layers' callback-list handling; wrapping
   *  it in tf.CustomCallback fixes it regardless of array order. `indent` matches the block's
   *  existing nesting. */
  function callbacksOpen(indent: string): string {
    return earlyStoppingEnabled ? `${indent}callbacks: [new tf.CustomCallback({` : `${indent}callbacks: {`;
  }
  /** Closes whatever callbacksOpen() opened. `hasVal` picks the monitored metric — val_loss only
   *  exists when this branch's model.fit() call received validationData/validationSplit. */
  function callbacksClose(indent: string, hasVal: boolean): string {
    if (!earlyStoppingEnabled) return `${indent}},`;
    const monitor = hasVal ? "val_loss" : "loss";
    return `${indent}}), tf.callbacks.earlyStopping({ monitor: ${JSON.stringify(monitor)}, patience: ${earlyStoppingPatience} })],`;
  }
  const modality: ModelArtifactModality = options?.encoder ? { input: options.encoder.kind, output: "classification" } : reshapeRows ? { ...inferModality(nodes, connections), input: "tabular" } : inferModality(nodes, connections);
  const modalityLiteral = JSON.stringify(modality);
  const modelNameLiteral = JSON.stringify(modelName);
  const multiOutput = outputHeads.length >= 2;

  const lines: string[] = [];

  lines.push("// ─── Auto-generated TensorFlow.js Model ──────────────────────────────────────");
  lines.push("// This file is regenerated automatically from Model Builder.");
  lines.push("// Edit the graph in the Model Builder tab to update this code.");
  if (!buildOnly) lines.push(...PROGRESS_HELPER);
  if (options?.encoder) {
    lines.push(`// A head on ${options.encoder.modelId}: each row's inputs are that encoder's ${options.encoder.dimension} numbers for its ${options.encoder.kind === "text" ? "text" : "picture"}, which the Model Builder`);
    lines.push(`// made before this ran (the columns of the table below), and the layers after the encoder are what is trained. Training starts at a learning rate`);
    lines.push(`// of ${HEAD_DEFAULTS.learningRate}, not Adam's usual 0.001, which is too slow for a head; an Adam layer on the canvas sets another.`);
  }
  lines.push("");

  if (dataset) {
    const rowCount = dataset.totalRows ?? (dataset.records ? dataset.records.length : 0);
    lines.push(`// Active dataset: ${dataset.name} (${rowCount} rows × ${dataset.headers.length} cols)`);
    lines.push(`// Columns: ${dataset.headers.slice(0, 8).join(", ")}${dataset.headers.length > 8 ? ` … +${dataset.headers.length - 8} more` : ""}`);
    lines.push("");
  }

  lines.push("const tf = require('@tensorflow/tfjs');");
  lines.push("");
  if (xrayLoss !== null) {
    lines.push(XRAY_PROBE_HELPER);
    lines.push("");
  }
  if (runSeed !== undefined) {
    lines.push(`// Seeded run (seed ${runSeed}): the starting weights, dropout and the shuffle of the rows draw from this seed, so this code on the same data trains the same way.`);
    lines.push(`if (typeof dlway !== "undefined" && dlway.seedRandom) dlway.seedRandom(${runSeed});`);
    lines.push("");
  }

  const attention = moduleNodes.some((node) => ATTENTION_TYPES.has(node.type));
  if (attention) {
    lines.push(ATTENTION_HELPER);
    lines.push("");
  }

  if (needsAdamW) {
    lines.push(ADAMW_OPTIMIZER_HELPER);
    lines.push("");
  }

  const needsHuber = outputHeads.some((h) => h.lossFn === "huber") || (outputHeads.length === 0 && legacyLoss === "huberLoss");
  if (needsHuber) {
    lines.push(HUBER_LOSS_HELPER);
    lines.push("");
  }

  // `model` must be reassignable when resuming — a loaded checkpoint replaces
  // the freshly-built architecture below with its own trained weights.
  const modelDecl = resume ? "let" : "const";

  // Attention is wired with tensors, so it takes the functional form even in a single chain.
  const branched = attention || moduleNodes.some(node => connections.filter(edge => edge.toNode === node.id).length > 1) ||
    [...inputNodes, ...moduleNodes].some(node => connections.filter(edge => edge.fromNode === node.id).length > 1);
  if (branched && !multiOutput) {
    if (inputNodes.length !== 1) throw new Error(attention ? 'Attention reads a sequence: give the design one Input of steps × features.' : 'Branched models require exactly one explicit input.');
    const tensors = new Map<string, string>([[inputNodes[0].id, reshapeRows ? '__rows' : '__input']]);
    lines.push(`const __input = tf.input({ shape: [${inputShape.join(", ")}] });`);
    if (reshapeRows) lines.push(`const __rows = tf.layers.reshape({ targetShape: [${reshapeRows.join(", ")}] }).apply(__input);`);
    for (const [index, node] of moduleNodes.entries()) {
      const inputs = connections.filter(edge => edge.toNode === node.id).sort((a, b) => a.toPort - b.toPort).map(edge => tensors.get(edge.fromNode));
      if (!inputs.length || inputs.some(input => !input)) throw new Error('Graph input is missing or cyclic for ' + node.id);
      const merge = ['add', 'multiply', 'average', 'concatenate'].includes(node.type), stack = tfLayers(node, false, undefined, buildOnly || xrayLoss !== null, runSeed);
      if (!stack.length || stack.some(layer => !layer || layer.startsWith('//') || layer.startsWith('/*'))) throw new Error('No faithful functional mapping for ' + node.type);
      if (!merge && inputs.length !== 1) throw new Error(node.id + ' needs one input tensor.');
      const variable = '__node_' + index; tensors.set(node.id, variable);
      lines.push(`const ${variable} = ${stack.reduce((applied, layer) => `${layer}.apply(${applied})`, merge ? '[' + inputs.join(', ') + ']' : inputs[0]!)};`);
    }
    const outputNode = sorted.find(node => node.type === 'output'), outputEdge = outputNode && connections.find(edge => edge.toNode === outputNode.id);
    const output = outputEdge ? tensors.get(outputEdge.fromNode) : tensors.get(moduleNodes.at(-1)!.id);
    if (!output) throw new Error('Branched model output is missing.');
    lines.push(`${modelDecl} model = tf.model({ inputs: __input, outputs: ${output} });`);
  } else if (multiOutput) {
    // ─── Multi-output model: shared trunk + one head per target column ─────────────────────
    // The same mechanism Faster R-CNN/Mask R-CNN use — one shared backbone (everything the user
    // placed on the canvas between Input and the Output nodes), multiple task-specific heads
    // (one auto-sized Dense projection per Output node), each with its own loss, combined into a
    // single weighted training objective via model.compile()'s lossWeights. Unlike the
    // single-output tf.sequential() path below, the user doesn't hand-place each head's final
    // layer — with 2+ Output nodes there's no single linear stack to draw a distinct final layer
    // onto per head, so codegen adds one Dense(units, activation) per head automatically, sized
    // from that head's task type.
    lines.push("// ─── Multi-output model (Functional API): shared trunk + one head per target ────");
    lines.push(`${modelDecl} __input = tf.input({ shape: [${inputShape.join(", ")}] });`);
    lines.push(reshapeRows ? `let __x = tf.layers.reshape({ targetShape: [${reshapeRows.join(", ")}] }).apply(__input);` : "let __x = __input;");
    moduleNodes.forEach((node) => {
      for (const layer of tfLayers(node, false, undefined, buildOnly || xrayLoss !== null, runSeed)) {
        if (!layer) continue;
        if (layer.startsWith("//") || layer.startsWith("/*")) lines.push(layer);
        else lines.push(`__x = ${layer}.apply(__x);`);
      }
    });
    lines.push("");

    outputHeads.forEach((head) => {
      if (head.taskType !== "regression") {
        const labelValues = options?.paged ? (options.paged.labelValues[head.targetColumn] ?? []) : dataset ? computeLabelValues(dataset, head.targetColumn) : [];
        lines.push(`const labelValues_${head.name} = ${JSON.stringify(labelValues)};`);
      }
      const { units, activation } = headUnitsAndActivation(head, `labelValues_${head.name}`);
      const headInit = initArgs({}, [["kernelInitializer", "kernelInitializer", "glorotUniform"]], runSeed === undefined ? undefined : { seed: runSeed, nodeId: head.name });
      lines.push(`const __out_${head.name} = tf.layers.dense({ units: ${units}, activation: '${activation}', name: ${JSON.stringify(head.name)}${headInit} }).apply(__x);`);
    });
    lines.push("");
    lines.push(`${modelDecl} model = tf.model({ inputs: __input, outputs: [${outputHeads.map((h) => `__out_${h.name}`).join(", ")}] });`);
    lines.push("");
  } else if (moduleNodes.length === 0) {
    lines.push("// ─── Empty model, drag layers onto the canvas to generate code ─────────────");
    lines.push(`${modelDecl} model = tf.sequential();`);
  } else {
    lines.push(`${modelDecl} model = tf.sequential({`);
    lines.push("  layers: [");

    if (reshapeRows) lines.push(`    tf.layers.reshape({ targetShape: [${reshapeRows.join(", ")}], inputShape: [${inputShape.join(", ")}] }),`);
    moduleNodes.forEach((node, i) => {
      tfLayers(node, i === 0 && !reshapeRows, inputShape, buildOnly || xrayLoss !== null, runSeed).forEach((layer) => {
        if (!layer) return;
        const isComment = layer.startsWith("//") || layer.startsWith("/*");
        if (isComment) {
          lines.push(`    ${layer}`);
        } else {
          lines.push(`    ${layer},`);
        }
      });
    });

    lines.push("  ],");
    lines.push("});");
  }

  if (buildOnly) {
    lines.push("");
    lines.push("// Build only: say what TF.js made of each layer, then stop.");
    lines.push("const __built = model.layers.map((layer) => ({ name: layer.name, shape: layer.outputShape, params: layer.countParams() }));");
    lines.push(`console.log(${JSON.stringify(BUILD_REPORT_MARK)} + JSON.stringify(__built));`);
    return lines.join("\n");
  }

  lines.push("");
  if (options?.startFrom) lines.push(...startingWeightsLines(options.startFrom.name));
  lines.push("// dlway.saveModel/saveCheckpoint/loadCheckpoint are available to any TF.js");
  lines.push("// run, not just Model Builder. They no-op with a warning if no project");
  lines.push("// folder is open (saving requires real disk access, not browser storage).");
  lines.push("let __startEpoch = 0;");
  if (resume) {
    lines.push(`// Resume from the last checkpoint saved for ${modelNameLiteral}, if one exists.`);
    lines.push("// Only weights + topology are restored. The optimizer (Adam/SGD moments)");
    lines.push("// always starts fresh on resume, so this is a warm start, not a bit-exact one.");
    lines.push(`const __resumed = await dlway.loadCheckpoint(${modelNameLiteral});`);
    lines.push("if (__resumed) {");
    lines.push("  model = __resumed.model;");
    lines.push("  __startEpoch = __resumed.epoch;");
    lines.push(`  console.log(\`Resumed ${modelName} from epoch \${__resumed.epoch}\`);`);
    lines.push("}");
  }
  lines.push("");
  lines.push("model.compile({");
  lines.push(`  optimizer: ${optimizerExpr},`);
  if (multiOutput) {
    lines.push("  loss: {");
    outputHeads.forEach((h) => lines.push(`    ${h.name}: ${lossReference(h.lossFn)},`));
    lines.push("  },");
    lines.push("  lossWeights: {");
    outputHeads.forEach((h) => lines.push(`    ${h.name}: ${h.lossWeight},`));
    lines.push("  },");
  } else {
    lines.push(`  loss: ${outputHeads.length === 1 ? lossReference(outputHeads[0].lossFn) : `'${legacyLoss}'`},`);
  }
  lines.push("  metrics: ['accuracy'],");
  lines.push("});");
  lines.push("");
  lines.push("model.summary();");
  lines.push(`console.log('Parameters:', model.countParams().toLocaleString());`);
  lines.push("");

  // Single configured head (or none — legacy convention) drives labelHeader/taskType/loss for the
  // tf.sequential() path above; multi-output already built its own per-head labelValues above.
  const singleHead: OutputHeadConfig | null = outputHeads.length === 1 ? outputHeads[0] : null;
  const labelHeader = singleHead ? singleHead.targetColumn : dataset?.headers[dataset.headers.length - 1];

  if (dataset) {
    lines.push("// ─── Training with Data Hub dataset ─────────────────────────────────────────");
    lines.push("// hubData/dataHeaders are auto-injected when you click Run while a dataset is loaded.");

    if (isImageManifest) {
      // Image datasets keep the single-tensor-per-batch shape even for multi-output (ysObj below)
      // — see the module comment on the multi-output branch above for why heads are auto-sized
      // Dense projections rather than user-drawn layers.
      if (!multiOutput && singleHead?.taskType !== "regression") {
        const labelValues = singleHead
          ? computeLabelValues(dataset, singleHead.targetColumn)
          : dataset.records?.length
            ? Array.from(new Set(dataset.records.map((r) => String(r[labelHeader!])))).sort()
            : [];
        lines.push(`const labelValues = ${JSON.stringify(labelValues)};`);
        lines.push("const numClasses = labelValues.length;");
      }
      // Multi-output: labelValues_<head.name> was already declared once above, right after the
      // shared trunk (see the outputHeads.forEach() building __out_<name> Dense heads) — redeclaring
      // it here would throw "Identifier has already been declared" (both are top-level `const` in
      // the same generated script scope).
      lines.push("");
      lines.push("// Image dataset, each row's media_ref is an OPFS key; dlway.loadImageTensor decodes");
      lines.push("// + resizes it to the configured input shape inside this worker.");
      lines.push(`const IMG_HEIGHT = ${inputShape[0] || 224};`);
      lines.push(`const IMG_WIDTH = ${inputShape[1] || 224};`);
      lines.push(`const IMG_CHANNELS = ${inputShape[2] || 3};`);
      lines.push(`const BATCH_SIZE = ${batchSize};`);
      lines.push(`const TOTAL_EPOCHS = ${epochs};`);
      lines.push("");
      // Split-column honoring — only train on "train" rows when PrepFlow's Dataset Split step
      // produced one; val/test rows are still present in hubData for a manual eval pass, same as
      // the tabular path below.
      lines.push('const __trainRows = dataHeaders.includes("split") ? hubData.filter((r) => String(r.split) === "train") : hubData;');
      lines.push("");
      lines.push("async function loadImageBatch(rows) {");
      lines.push("  const tensors = await Promise.all(");
      lines.push("    rows.map((r) => dlway.loadImageTensor(r.media_ref, IMG_HEIGHT, IMG_WIDTH, IMG_CHANNELS)),");
      lines.push("  );");
      lines.push("  const xs = tf.stack(tensors);");
      lines.push("  tensors.forEach((t) => t.dispose());");
      if (multiOutput) {
        lines.push("  const ys = {");
        outputHeads.forEach((head) => {
          lines.push(`    ${head.name}: ${ysExpr(head, "rows", `labelValues_${head.name}`)},`);
        });
        lines.push("  };");
      } else if (singleHead) {
        // The configured target and task decide the tensor, exactly as for tabular data: a class per image, or a number.
        lines.push(`  const ys = ${ysExpr(singleHead, "rows", "labelValues")};`);
      } else {
        lines.push("  const ys = tf.oneHot(tf.tensor1d(rows.map((r) => labelValues.indexOf(String(r.label))), 'int32'), numClasses);");
      }
      lines.push("  return { xs, ys };");
      lines.push("}");
      lines.push("");
      if (earlyStoppingEnabled) {
        lines.push(`let __bestLoss = Infinity, __patienceCount = 0;`);
      }
      if (xrayLoss !== null) lines.push("const __probeBatch = await loadImageBatch(__trainRows.slice(0, 64));");
      lines.push("for (let epoch = __startEpoch; epoch < TOTAL_EPOCHS; epoch++) {");
      if (shuffle) {
        lines.push("  for (let i = __trainRows.length - 1; i > 0; i--) {");
        lines.push("    const j = Math.floor(Math.random() * (i + 1));");
        lines.push("    [__trainRows[i], __trainRows[j]] = [__trainRows[j], __trainRows[i]];");
        lines.push("  }");
      }
      lines.push("  let epochLoss = 0, batches = 0;");
      lines.push("  for (let i = 0; i < __trainRows.length; i += BATCH_SIZE) {");
      lines.push("    const rows = __trainRows.slice(i, i + BATCH_SIZE);");
      lines.push("    const { xs, ys } = await loadImageBatch(rows);");
      lines.push("    const history = await model.fit(xs, ys, { epochs: 1, batchSize: rows.length });");
      lines.push("    xs.dispose();");
      if (multiOutput) lines.push("    Object.values(ys).forEach((t) => t.dispose());");
      else lines.push("    ys.dispose();");
      lines.push("    epochLoss += history.history.loss?.[0] ?? 0;");
      lines.push("    batches++;");
      lines.push("    __progress(epoch, batches, Math.ceil(__trainRows.length / BATCH_SIZE));");
      lines.push("  }");
      lines.push("  const __avgLoss = epochLoss / Math.max(1, batches);");
      lines.push("  console.log(`Epoch ${epoch + 1}: loss=${__avgLoss.toFixed(4)}`);");
      lines.push('  dlway.reportMetrics({ kind: "epoch", epoch: epoch + 1, totalEpochs: TOTAL_EPOCHS, loss: __avgLoss });');
      if (xrayLoss !== null) lines.push(`  { const __frame = await __xray.probe(model, __probeBatch.xs, __probeBatch.ys, ${JSON.stringify(xrayLoss)}, epoch + 1, batches); if (__frame) dlway.reportMetrics(__frame); }`);
      if (checkpointFrequency > 0) {
        lines.push(`  if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
        lines.push(`    await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, {});`);
        lines.push("  }");
      }
      if (earlyStoppingEnabled) {
        lines.push("  if (__avgLoss < __bestLoss) { __bestLoss = __avgLoss; __patienceCount = 0; }");
        lines.push(`  else if (++__patienceCount >= ${earlyStoppingPatience}) {`);
        lines.push(`    console.log(\`Early stopping at epoch \${epoch + 1} (no improvement for ${earlyStoppingPatience} epochs)\`);`);
        lines.push("    break;");
        lines.push("  }");
      }
      lines.push("}");
      if (xrayLoss !== null) lines.push("__xray.done();\n__probeBatch.xs.dispose();\nif (__probeBatch.ys instanceof tf.Tensor) __probeBatch.ys.dispose(); else Object.values(__probeBatch.ys).forEach((t) => t.dispose());");
    } else if (options?.paged) {
      const paged = options.paged;
      lines.push("// Paged training: the table is not in this worker. Each page of rows is asked for with dlway.pull(),");
      lines.push("// so only one page is held at a time. Pages come in the table's own order (a Split step that wrote the");
      lines.push("// table shuffled makes every page a fair sample); the page order is shuffled each epoch, and the rows");
      lines.push("// of a page are shuffled by fit().");
      lines.push(`const TOTAL_EPOCHS = ${epochs};`);
      lines.push(`const featureHeaders = ${JSON.stringify(featureHeaders)};`);
      lines.push(`const __PAGE_ROWS = ${paged.pageRows};`);
      lines.push(`const __TRAIN_PAGES = Math.ceil(${paged.trainRows} / __PAGE_ROWS);`);
      const heads: OutputHeadConfig[] = outputHeads.length > 0 ? outputHeads : [];
      if (heads.length === 0) throw new Error("Paged training needs an Output node with a target column.");
      if (!multiOutput) {
        const head = heads[0];
        if (head.taskType !== "regression") {
          lines.push(`const labelValues = ${JSON.stringify(paged.labelValues[head.targetColumn] ?? [])};`);
        }
      }
      const labelsVar = (h: OutputHeadConfig) => (multiOutput ? `labelValues_${h.name}` : "labelValues");
      // The page's tensors: the features, and each head's target the way the in-memory code builds it (ysExpr above).
      lines.push("async function __page(split, offset) {");
      lines.push("  const reply = await dlway.pull({ kind: 'page', split, offset, limit: __PAGE_ROWS });");
      lines.push("  if (!reply || !reply.rows) return null;");
      lines.push("  const xs = tf.tensor2d(reply.features, [reply.rows, featureHeaders.length]);");
      heads.forEach((h, i) => {
        const target = `reply.targets[${i}]`;
        if (h.taskType === "regression") lines.push(`  const y${i} = tf.tensor2d(${target}, [reply.rows, 1]);`);
        else if (h.taskType === "binary" || h.lossFn === "sparse_categorical_crossentropy") lines.push(`  const y${i} = tf.tensor2d(${target}, [reply.rows, 1]);`);
        else lines.push(`  const y${i} = tf.oneHot(tf.tensor1d(Int32Array.from(${target}), 'int32'), ${labelsVar(h)}.length);`);
      });
      const ysObject = multiOutput ? `{ ${heads.map((h, i) => `${h.name}: y${i}`).join(", ")} }` : "y0";
      lines.push(`  return { xs, ys: ${ysObject}, rows: reply.rows, tensors: [${heads.map((_, i) => `y${i}`).join(", ")}] };`);
      lines.push("}");
      lines.push("function __free(page) { page.xs.dispose(); page.tensors.forEach((t) => t.dispose()); }");
      lines.push("function __shuffled(n) {");
      lines.push("  const order = Array.from({ length: n }, (_, i) => i);");
      lines.push(`  if (${shuffle}) for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }`);
      lines.push("  return order;");
      lines.push("}");
      // The loss and accuracy of a model over every page of one partition, weighted by the rows of each page.
      lines.push("async function __evaluate(split, rowsInSplit) {");
      lines.push("  let loss = 0, accuracy = 0, rows = 0, hasAccuracy = false;");
      lines.push("  for (let offset = 0; offset < rowsInSplit; offset += __PAGE_ROWS) {");
      lines.push("    const page = await __page(split, offset);");
      lines.push("    if (!page) break;");
      lines.push(`    const result = await model.evaluate(page.xs, page.ys, { batchSize: ${batchSize} });`);
      lines.push("    const values = await Promise.all((Array.isArray(result) ? result : [result]).map(async (t) => { const v = (await t.data())[0]; t.dispose(); return v; }));");
      lines.push("    loss += values[0] * page.rows;");
      lines.push("    if (values.length === 2 && Number.isFinite(values[1])) { accuracy += values[1] * page.rows; hasAccuracy = true; }");
      lines.push("    rows += page.rows;");
      lines.push("    __free(page);");
      lines.push("  }");
      lines.push("  return rows ? { loss: loss / rows, accuracy: hasAccuracy ? accuracy / rows : undefined, rows } : null;");
      lines.push("}");
      lines.push("");
      if (earlyStoppingEnabled) lines.push("let __bestLoss = Infinity, __patienceCount = 0;");
      if (xrayLoss !== null) lines.push("const __probePage = await __page('train', 0);");
      lines.push("for (let epoch = __startEpoch; epoch < TOTAL_EPOCHS; epoch++) {");
      lines.push("  let epochLoss = 0, epochAccuracy = 0, seen = 0, hasAccuracy = false, __pagesDone = 0;");
      lines.push("  for (const pageIndex of __shuffled(__TRAIN_PAGES)) {");
      lines.push("    const page = await __page('train', pageIndex * __PAGE_ROWS);");
      lines.push("    if (!page) continue;");
      lines.push(`    const history = await model.fit(page.xs, page.ys, { epochs: 1, batchSize: ${batchSize}, shuffle: ${shuffle} });`);
      lines.push("    epochLoss += (history.history.loss?.[0] ?? 0) * page.rows;");
      lines.push("    const acc = history.history.acc?.[0] ?? history.history.accuracy?.[0];");
      lines.push("    if (typeof acc === 'number') { epochAccuracy += acc * page.rows; hasAccuracy = true; }");
      lines.push("    seen += page.rows;");
      lines.push("    __free(page);");
      lines.push("    __progress(epoch, ++__pagesDone, __TRAIN_PAGES);");
      lines.push("  }");
      lines.push("  const __avgLoss = epochLoss / Math.max(1, seen);");
      lines.push(`  const __val = ${paged.valRows > 0 ? `await __evaluate('val', ${paged.valRows})` : "null"};`);
      lines.push("  console.log(`Epoch ${epoch + 1}: loss=${__avgLoss.toFixed(4)}${__val ? ` val_loss=${__val.loss.toFixed(4)}` : ''}`);");
      lines.push("  dlway.reportMetrics({ kind: 'epoch', epoch: epoch + 1, totalEpochs: TOTAL_EPOCHS, loss: __avgLoss, valLoss: __val ? __val.loss : undefined, accuracy: hasAccuracy ? epochAccuracy / Math.max(1, seen) : undefined, valAccuracy: __val ? __val.accuracy : undefined });");
      if (xrayLoss !== null) lines.push(`  if (__probePage) { const __frame = await __xray.probe(model, __probePage.xs, __probePage.ys, ${JSON.stringify(xrayLoss)}, epoch + 1, Math.ceil(seen / ${batchSize})); if (__frame) dlway.reportMetrics(__frame); }`);
      if (earlyStoppingEnabled) {
        lines.push("  const __watched = __val ? __val.loss : __avgLoss;");
        lines.push("  if (__watched < __bestLoss) { __bestLoss = __watched; __patienceCount = 0; }");
        lines.push(`  else if (++__patienceCount >= ${earlyStoppingPatience}) {`);
        lines.push(`    console.log(\`Early stopping at epoch \${epoch + 1} (no improvement for ${earlyStoppingPatience} epochs)\`);`);
        lines.push("    break;");
        lines.push("  }");
      }
      lines.push("}");
      if (xrayLoss !== null) lines.push("__xray.done();\nif (__probePage) __free(__probePage);");
      // The held-out test rows are evaluated once, after training, as in the in-memory code.
      if (paged.testRows > 0) {
        lines.push(`const __test = await __evaluate('test', ${paged.testRows});`);
        lines.push("if (__test) {");
        lines.push("  console.log(`Test evaluation (${__test.rows} held-out rows): ${__test.loss.toFixed(4)}${__test.accuracy !== undefined ? ', ' + __test.accuracy.toFixed(4) : ''}`);");
        lines.push("  dlway.reportMetrics({ kind: 'test', rows: __test.rows, loss: __test.loss, accuracy: __test.accuracy });");
        lines.push("}");
      }
    } else if (dataset.queryBacked) {
      lines.push("// Query-backed database dataset, streams pages via dlway.datasetBatches() rather");
      lines.push("// than relying on hubData (which only holds the preview, not the full table).");
      if (multiOutput) {
        lines.push("// Multi-output isn't supported for query-backed streaming yet, training on the");
        lines.push(`// first configured target ("${outputHeads[0].targetColumn}") only. Materialize this`);
        lines.push("// dataset via PrepFlow first if you need the full multi-head model.");
      }
      const head = singleHead ?? outputHeads[0] ?? null;
      const labelValues = head ? computeLabelValues(dataset, head.targetColumn) : [];
      lines.push(`const TOTAL_EPOCHS = ${epochs};`);
      lines.push(`const featureHeaders = ${JSON.stringify(featureHeaders)};`);
      lines.push(`const labelHeader = ${JSON.stringify(head ? head.targetColumn : labelHeader)};`);
      lines.push(`const labelValues = ${JSON.stringify(labelValues)};`);
      lines.push("const numClasses = labelValues.length;");
      lines.push("");
      if (earlyStoppingEnabled) {
        lines.push(`let __bestLoss = Infinity, __patienceCount = 0;`);
      }
      lines.push("for (let epoch = __startEpoch; epoch < TOTAL_EPOCHS; epoch++) {");
      lines.push("  let epochLoss = 0, batches = 0;");
      lines.push("  for await (const batch of dlway.datasetBatches({ limit: 1000 })) {");
      lines.push("    const features = batch.records.map((r) => featureHeaders.map((h) => Number(r[h]) || 0));");
      lines.push("    const labels = batch.records.map((r) => labelValues.indexOf(String(r[labelHeader])));");
      lines.push("    const xs = tf.tensor2d(features);");
      lines.push("    const ys = tf.oneHot(tf.tensor1d(labels, 'int32'), numClasses);");
      lines.push(`    const history = await model.fit(xs, ys, { epochs: 1, batchSize: ${batchSize}, shuffle: ${shuffle} });`);
      lines.push("    xs.dispose(); ys.dispose();");
      lines.push("    epochLoss += history.history.loss?.[0] ?? 0;");
      lines.push("    batches++;");
      lines.push("  }");
      lines.push("  const __avgLoss = epochLoss / Math.max(1, batches);");
      lines.push("  console.log(`Epoch ${epoch + 1}: loss=${__avgLoss.toFixed(4)}`);");
      if (checkpointFrequency > 0) {
        lines.push(`  if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
        lines.push(`    await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, {});`);
        lines.push("  }");
      }
      if (earlyStoppingEnabled) {
        lines.push("  if (__avgLoss < __bestLoss) { __bestLoss = __avgLoss; __patienceCount = 0; }");
        lines.push(`  else if (++__patienceCount >= ${earlyStoppingPatience}) {`);
        lines.push(`    console.log(\`Early stopping at epoch \${epoch + 1} (no improvement for ${earlyStoppingPatience} epochs)\`);`);
        lines.push("    break;");
        lines.push("  }");
      }
      lines.push("}");
    } else {
      lines.push(`const TOTAL_EPOCHS = ${epochs};`);
      lines.push(`const featureHeaders = ${JSON.stringify(featureHeaders)};`);
      lines.push("");
      lines.push("// Honors a \"split\" column (from PrepFlow's Dataset Split step, or a Structure Manager");
      lines.push("// manifest export's own split assignment. Both use the same \"train\"/\"val\"/\"test\"");
      lines.push("// string values) when present: trains on \"train\" rows, validates on \"val\" rows during");
      lines.push("// fit(), and holds \"test\" rows out entirely for the one-time evaluate() call below:");
      lines.push("// otherwise holds out 20% of the rows (below), so training never silently uses 100% of the");
      lines.push("// data with nothing held out for a final check.");
      lines.push(HOLD_OUT_HELPER);
      lines.push("");
      lines.push('const __hasSplit = dataHeaders.includes("split");');
      lines.push('let trainRows = __hasSplit ? hubData.filter((r) => String(r.split) === "train") : hubData;');
      lines.push('let valRows = __hasSplit ? hubData.filter((r) => String(r.split) === "val") : [];');
      lines.push('const testRows = __hasSplit ? hubData.filter((r) => String(r.split) === "test") : [];');
      // Rows the data did not set aside for validation are split here: at random, from every class. The
      // column is the label of the head that has classes; a regression target has none to balance.
      const holdOutColumn = multiOutput
        ? (outputHeads.find((h) => h.taskType !== "regression")?.targetColumn ?? null)
        : singleHead
          ? (singleHead.taskType === "regression" ? null : singleHead.targetColumn)
          : (legacyLoss === "meanSquaredError" || legacyLoss === "huberLoss" ? null : (labelHeader ?? null));
      lines.push("if (valRows.length === 0) {");
      const splitSeed = options?.splitSeed ?? options?.seed;
      const holdOutSeed = splitSeed !== undefined && Number.isFinite(splitSeed) && Math.trunc(splitSeed) !== 42 ? `, ${Math.trunc(splitSeed)}` : "";
      lines.push(`  const __held = __holdOut(trainRows, ${JSON.stringify(holdOutColumn)}, ${FALLBACK_VALIDATION_SPLIT}${holdOutSeed});`);
      lines.push("  trainRows = __held.train;");
      lines.push("  valRows = __held.val;");
      lines.push(`  if (valRows.length) console.log(\`Validating on \${valRows.length} of \${hubData.length} rows, held out at random${holdOutColumn ? " from every class" : ""} (the same rows every run); training on \${trainRows.length}.\`);`);
      lines.push("}");
      lines.push("");
      lines.push("const xs = tf.tensor2d(trainRows.map((r) => featureHeaders.map((h) => Number(r[h]) || 0)));");

      if (multiOutput) {
        // labelValues_<head.name> was already declared once above (right after the shared trunk,
        // building __out_<name> Dense heads) — reused here, not redeclared.
        outputHeads.forEach((head) => {
          lines.push(`const ys_${head.name} = ${ysExpr(head, "trainRows", `labelValues_${head.name}`)};`);
        });
      } else {
        const head = singleHead;
        const labelValues = head ? computeLabelValues(dataset, head.targetColumn) : computeLabelValues(dataset, labelHeader!);
        if (!head || head.taskType !== "regression") {
          lines.push(`const labelValues = ${JSON.stringify(labelValues)};`);
        }
        const effectiveHead: OutputHeadConfig = head ?? { name: "output", targetColumn: labelHeader!, taskType: "classification", lossFn: legacyLoss === "meanSquaredError" ? "mse" : legacyLoss === "binaryCrossentropy" ? "binary_crossentropy" : "categorical_crossentropy", lossWeight: 1 };
        lines.push(`const ys = ${ysExpr(effectiveHead, "trainRows", "labelValues")};`);
      }
      lines.push("");

      if (multiOutput) {
        lines.push("if (valRows.length) {");
        lines.push("  const valXs = tf.tensor2d(valRows.map((r) => featureHeaders.map((h) => Number(r[h]) || 0)));");
        outputHeads.forEach((head) => {
          lines.push(`  const valYs_${head.name} = ${ysExpr(head, "valRows", `labelValues_${head.name}`)};`);
        });
        lines.push(...xrayFit("xs", `{ ${outputHeads.map((h) => `${h.name}: ys_${h.name}`).join(", ")} }`).map((line) => `  ${line}`));
        lines.push(...progressFit("xs").map((line) => `  ${line}`));
        lines.push(`  await model.fit(xs, { ${outputHeads.map((h) => `${h.name}: ys_${h.name}`).join(", ")} }, {`);
        lines.push("    epochs: TOTAL_EPOCHS,");
        lines.push("    initialEpoch: __startEpoch,");
        lines.push(`    batchSize: ${batchSize},`);
        lines.push(`    shuffle: ${shuffle},`);
        lines.push(`    validationData: [valXs, { ${outputHeads.map((h) => `${h.name}: valYs_${h.name}`).join(", ")} }],`);
        lines.push(callbacksOpen("    "));
        lines.push(...xrayCallbacks());
        lines.push(...progressCallback());
        lines.push("      onEpochEnd: async (epoch, logs) => {");
        lines.push("        console.log(`Epoch ${epoch + 1}: loss=${logs.loss.toFixed(4)} val_loss=${logs.val_loss?.toFixed(4)}`);");
        lines.push(EPOCH_METRICS_LINE);
        if (xrayLoss !== null) lines.push("        await __xrayNow(epoch + 1);");
        if (checkpointFrequency > 0) {
          lines.push(`        if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
          lines.push(`          await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, { loss: logs.loss });`);
          lines.push("        }");
        }
        lines.push("      },");
        lines.push(callbacksClose("    ", true));
        lines.push("  });");
        lines.push(`  valXs.dispose(); ${outputHeads.map((h) => `valYs_${h.name}.dispose();`).join(" ")}`);
        lines.push("} else {");
        lines.push(...xrayFit("xs", `{ ${outputHeads.map((h) => `${h.name}: ys_${h.name}`).join(", ")} }`).map((line) => `  ${line}`));
        lines.push(...progressFit("xs", FALLBACK_VALIDATION_SPLIT).map((line) => `  ${line}`));
        lines.push(`  await model.fit(xs, { ${outputHeads.map((h) => `${h.name}: ys_${h.name}`).join(", ")} }, {`);
        lines.push("    epochs: TOTAL_EPOCHS,");
        lines.push("    initialEpoch: __startEpoch,");
        lines.push(`    batchSize: ${batchSize},`);
        lines.push(`    shuffle: ${shuffle},`);
        lines.push(`    validationSplit: ${FALLBACK_VALIDATION_SPLIT},`);
        lines.push(callbacksOpen("    "));
        lines.push(...xrayCallbacks());
        lines.push(...progressCallback());
        lines.push("      onEpochEnd: async (epoch, logs) => {");
        lines.push("        console.log(`Epoch ${epoch + 1}: loss=${logs.loss.toFixed(4)} val_loss=${logs.val_loss?.toFixed(4)}`);");
        lines.push(EPOCH_METRICS_LINE);
        if (xrayLoss !== null) lines.push("        await __xrayNow(epoch + 1);");
        if (checkpointFrequency > 0) {
          lines.push(`        if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
          lines.push(`          await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, { loss: logs.loss });`);
          lines.push("        }");
        }
        lines.push("      },");
        lines.push(callbacksClose("    ", true));
        lines.push("  });");
        lines.push("}");
        if (xrayLoss !== null) lines.push("__xray.done();");
        lines.push(`xs.dispose(); ${outputHeads.map((h) => `ys_${h.name}.dispose();`).join(" ")}`);
      } else {
        lines.push("if (valRows.length) {");
        lines.push("  const valXs = tf.tensor2d(valRows.map((r) => featureHeaders.map((h) => Number(r[h]) || 0)));");
        lines.push(`  const valYs = ${ysExpr(singleHead ?? { name: "output", targetColumn: labelHeader!, taskType: "classification", lossFn: "categorical_crossentropy", lossWeight: 1 }, "valRows", "labelValues")};`);
        lines.push(...xrayFit("xs", "ys").map((line) => `  ${line}`));
        lines.push(...progressFit("xs").map((line) => `  ${line}`));
        lines.push("  await model.fit(xs, ys, {");
        lines.push("    epochs: TOTAL_EPOCHS,");
        lines.push("    initialEpoch: __startEpoch,");
        lines.push(`    batchSize: ${batchSize},`);
        lines.push(`    shuffle: ${shuffle},`);
        lines.push("    validationData: [valXs, valYs],");
        lines.push(callbacksOpen("    "));
        lines.push(...xrayCallbacks());
        lines.push(...progressCallback());
        lines.push("      onEpochEnd: async (epoch, logs) => {");
        lines.push("        console.log(`Epoch ${epoch + 1}: loss=${logs.loss.toFixed(4)} val_loss=${logs.val_loss?.toFixed(4)}`);");
        lines.push(EPOCH_METRICS_LINE);
        if (xrayLoss !== null) lines.push("        await __xrayNow(epoch + 1);");
        if (checkpointFrequency > 0) {
          lines.push(`        if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
          lines.push(`          await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, { loss: logs.loss, accuracy: logs.acc });`);
          lines.push("        }");
        }
        lines.push("      },");
        lines.push(callbacksClose("    ", true));
        lines.push("  });");
        lines.push("  valXs.dispose(); valYs.dispose();");
        lines.push("} else {");
        lines.push(...xrayFit("xs", "ys").map((line) => `  ${line}`));
        lines.push(...progressFit("xs", FALLBACK_VALIDATION_SPLIT).map((line) => `  ${line}`));
        lines.push("  await model.fit(xs, ys, {");
        lines.push("    epochs: TOTAL_EPOCHS,");
        lines.push("    initialEpoch: __startEpoch,");
        lines.push(`    batchSize: ${batchSize},`);
        lines.push(`    shuffle: ${shuffle},`);
        lines.push(`    validationSplit: ${FALLBACK_VALIDATION_SPLIT},`);
        lines.push(callbacksOpen("    "));
        lines.push(...xrayCallbacks());
        lines.push(...progressCallback());
        lines.push("      onEpochEnd: async (epoch, logs) => {");
        lines.push("        console.log(`Epoch ${epoch + 1}: loss=${logs.loss.toFixed(4)} val_loss=${logs.val_loss?.toFixed(4)}`);");
        lines.push(EPOCH_METRICS_LINE);
        if (xrayLoss !== null) lines.push("        await __xrayNow(epoch + 1);");
        if (checkpointFrequency > 0) {
          lines.push(`        if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
          lines.push(`          await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, { loss: logs.loss, accuracy: logs.acc });`);
          lines.push("        }");
        }
        lines.push("      },");
        lines.push(callbacksClose("    ", true));
        lines.push("  });");
        lines.push("}");
        if (xrayLoss !== null) lines.push("__xray.done();");
        lines.push("xs.dispose(); ys.dispose();");
      }
      // A held-out "test" split is evaluated exactly once, after training finishes — never seen
      // during fit() (unlike "val" rows, which the model's own early-stopping/checkpointing can
      // indirectly react to across epochs), so this is the honest, final "how does this model
      // actually do" number the split was for. Silently skipped when the dataset has no
      // "test"-labeled rows, since there's nothing to hold out in that case.
      // The model's answers on the rows held out for validation, kept with the run so a repeat can be compared row by row.
      const firstHead = outputHeads[0] ?? null;
      const answer = firstHead?.taskType === "regression" || (!firstHead && (legacyLoss === "meanSquaredError" || legacyLoss === "huberLoss")) ? "Math.round(row[0] * 1000) / 1000" : "row.length > 1 ? row.indexOf(Math.max(...row)) : row[0] > 0.5 ? 1 : 0";
      lines.push("if (typeof dlway !== \"undefined\" && typeof dlway.reportHeldOut === \"function\" && valRows.length) {");
      lines.push("  const __rows = tf.tensor2d(valRows.slice(0, 20000).map((r) => featureHeaders.map((h) => Number(r[h]) || 0)));");
      lines.push("  const __out = model.predict(__rows, { batchSize: 256 });");
      lines.push("  const __answers = await (Array.isArray(__out) ? __out[0] : __out).array();");
      lines.push(`  dlway.reportHeldOut(__answers.map((row) => ${answer}));`);
      lines.push("  tf.dispose([__rows, __out]);");
      lines.push("}");
      lines.push("if (testRows.length) {");
      lines.push("  const testXs = tf.tensor2d(testRows.map((r) => featureHeaders.map((h) => Number(r[h]) || 0)));");
      if (multiOutput) {
        outputHeads.forEach((head) => {
          lines.push(`  const testYs_${head.name} = ${ysExpr(head, "testRows", `labelValues_${head.name}`)};`);
        });
        lines.push(`  const __testResult = await model.evaluate(testXs, { ${outputHeads.map((h) => `${h.name}: testYs_${h.name}`).join(", ")} });`);
        lines.push(`  ${outputHeads.map((h) => `testYs_${h.name}.dispose();`).join(" ")}`);
      } else {
        const evalHead = singleHead ?? { name: "output", targetColumn: labelHeader!, taskType: "classification" as const, lossFn: "categorical_crossentropy", lossWeight: 1 };
        lines.push(`  const testYs = ${ysExpr(evalHead, "testRows", "labelValues")};`);
        lines.push("  const __testResult = await model.evaluate(testXs, testYs);");
        lines.push("  testYs.dispose();");
      }
      // A single output.evaluate() call returns one Tensor (loss); a multi-output model returns
      // an array, one per metric — normalizing to an array here lets one generic log line + one
      // generic dispose loop cover both shapes instead of duplicating this again per branch.
      lines.push("  const __testMetrics = Array.isArray(__testResult) ? __testResult : [__testResult];");
      // Read back without blocking (dataSync stalls the GPU, and WebGPU warns about it in the run's output).
      lines.push("  const __testValues = await Promise.all(__testMetrics.map(async (t) => (await t.data())[0]));");
      lines.push("  console.log(`Test evaluation (${testRows.length} held-out rows): ${__testValues.map((v) => v.toFixed(4)).join(', ')}`);");
      // Reported as well as logged, so a tuning search can read the number: [0] is the loss, [1] the accuracy the model is compiled with.
      lines.push('  dlway.reportMetrics({ kind: "test", rows: testRows.length, loss: __testValues[0], accuracy: __testValues[1] });');
      lines.push("  __testMetrics.forEach((t) => t.dispose());");
      lines.push("  testXs.dispose();");
      lines.push("}");
    }
    lines.push("");
    // What the saved artifact records about its inputs/outputs, so a consumer (Fine-Tune, a
    // pipeline's Evaluate step, Deploy) can label features and classes without re-deriving them.
    // Regression heads and multi-output models declare no `labelValues`, so they never reference it.
    const saveMeta: string[] = [];
    if (!isImageManifest && !options?.encoder) saveMeta.push("featureNames: featureHeaders");
    if (options?.encoder) saveMeta.push(`encoder: ${JSON.stringify(options.encoder)}`);
    const hasSingleClassNames = !multiOutput && (!singleHead || singleHead.taskType !== "regression");
    if (hasSingleClassNames) saveMeta.push("classNames: labelValues");
    // A multi-output model records each head — its target, task and classes — in output order, since one classNames can't say it.
    if (multiOutput) {
      const heads = outputHeads.map(
        (h) => `{ name: ${JSON.stringify(h.name)}, targetColumn: ${JSON.stringify(h.targetColumn)}, taskType: ${JSON.stringify(h.taskType)}${h.taskType !== "regression" ? `, classNames: labelValues_${h.name}` : ""} }`,
      );
      saveMeta.push(`heads: [${heads.join(", ")}]`);
    }
    const saveMetaArg = saveMeta.length > 0 ? `, { ${saveMeta.join(", ")} }` : "";
    lines.push(`await dlway.saveModel(model, ${modelNameLiteral}, ${modalityLiteral}${saveMetaArg});`);
    lines.push(`console.log('Training complete: model "' + ${modelNameLiteral} + '" saved.');`);
  } else {
    lines.push("// ─── Quick training demo (synthetic data) ────────────────────────────────────");
    if (inputShape.length > 0) {
      lines.push(`const SAMPLES = 500;`);
      lines.push(`const TOTAL_EPOCHS = ${epochs};`);
      lines.push(`const xs = tf.randomUniform([SAMPLES, ${inputShape[0]}]);`);
      lines.push(`const ys = tf.oneHot(tf.floor(tf.mul(tf.randomUniform([SAMPLES]), 2)).toInt(), 2);`);
      lines.push("");
      lines.push("await model.fit(xs, ys, {");
      lines.push("  epochs: TOTAL_EPOCHS,");
      lines.push("  initialEpoch: __startEpoch,");
      lines.push(`  batchSize: ${batchSize},`);
      lines.push(`  shuffle: ${shuffle},`);
      lines.push("  validationSplit: 0.1,");
      lines.push(callbacksOpen("  "));
      lines.push("    onEpochEnd: async (epoch, logs) => {");
      lines.push("      console.log(`Epoch ${epoch + 1}: loss=${logs.loss.toFixed(4)} acc=${(logs.acc * 100).toFixed(1)}%`);");
      if (checkpointFrequency > 0) {
        lines.push(`      if ((epoch + 1) % ${checkpointFrequency} === 0) {`);
        lines.push(`        await dlway.saveCheckpoint(model, ${modelNameLiteral}, epoch + 1, TOTAL_EPOCHS, { loss: logs.loss, accuracy: logs.acc });`);
        lines.push("      }");
      }
      lines.push("    },");
      lines.push(callbacksClose("  ", true));
      lines.push("});");
      lines.push("");
      lines.push(`await dlway.saveModel(model, ${modelNameLiteral}, ${modalityLiteral});`);
      lines.push(`console.log('Training complete: model "' + ${modelNameLiteral} + '" saved.');`);
    }
  }

  return lines.join("\n");
}
