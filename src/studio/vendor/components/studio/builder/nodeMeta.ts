// How a layer reads on the canvas, in the layer rail and in the inspector: its short badge code,
// its category hue, and the one-line summary of its configuration. All of it is derived from
// layerRegistry.ts — nothing here changes what a layer is or how its code is generated.

import { getLayerDef } from "./layerRegistry";
import type { BuilderNodeData } from "./types";

type Config = BuilderNodeData["config"];

/** The drag payload a layer carries from the rail to the canvas. */
export const LAYER_DRAG_TYPE = "layer-type";

/** How the model is brought into view: never enlarged past full size, and clear of the toolbar
 *  and status line that float over the bottom of the canvas. */
export const FIT_VIEW = { padding: { top: "36px", bottom: "76px", x: "40px" }, maxZoom: 1 } as const;

/** The canvas grid layers snap to. Rows and columns below are multiples of it. */
export const GRID = 20;

/** Card footprint on the canvas, and the spacing auto-layout and "add after" placement use. */
export const NODE_WIDTH = 224;
export const ROW_GAP = 80;
export const COLUMN_GAP = 280;

// One hue per category, shared by the badge, the minimap and the template sketches. `null` is the
// neutral tone for canvas annotations, which are not layers.
const CATEGORY_HUE: Record<string, number | null> = {
  "Input/Output": 160,
  "Core": 252,
  "Convolutional": 276,
  "Recurrent": 40,
  "Attention / Transformer": 338,
  "Normalization": 212,
  "Regularization": 22,
  "Pooling": 190,
  "Activation": 88,
  "Merge/Split": 232,
  "Loss": 2,
  "Optimizer": 146,
  "Classical ML": 174,
  "Hugging Face": 48,
  "Utility": null,
};

export function categoryHue(category: string | undefined): number | null {
  if (!category || !(category in CATEGORY_HUE)) return 252;
  return CATEGORY_HUE[category];
}

/** A solid colour for places that cannot take the themed badge classes (the minimap, SVG fills). */
export function categoryColor(category: string | undefined): string {
  const hue = categoryHue(category);
  return hue === null ? "hsl(240 5% 55%)" : `hsl(${hue} 68% 62%)`;
}

const CODES: Record<string, string> = {
  input: "IN",
  output: "OUT",
  lambda: "FN",
  dense: "DN",
  embedding: "EM",
  flatten: "FL",
  reshape: "RS",
  permute: "PM",
  repeat_vector: "RV",
  conv1d: "C1",
  conv2d: "C2",
  conv3d: "C3",
  depthwise_conv2d: "DW",
  separable_conv2d: "SP",
  conv2d_transpose: "T2",
  conv1d_transpose: "T1",
  lstm: "LS",
  gru: "GR",
  simple_rnn: "RN",
  bidirectional: "BI",
  time_distributed: "TD",
  multi_head_attention: "MH",
  self_attention: "SA",
  cross_attention: "XA",
  positional_encoding: "PE",
  transformer_encoder: "EN",
  transformer_decoder: "DE",
  feed_forward: "FF",
  batch_norm: "BN",
  layer_norm: "LN",
  group_norm: "GN",
  instance_norm: "NI",
  rms_norm: "RM",
  dropout: "DO",
  spatial_dropout1d: "D1",
  spatial_dropout2d: "D2",
  alpha_dropout: "AD",
  max_pool1d: "M1",
  max_pool2d: "MP",
  avg_pool1d: "A1",
  avg_pool2d: "AP",
  global_avg_pool2d: "GA",
  global_max_pool2d: "GM",
  adaptive_avg_pool2d: "AA",
  relu: "RE",
  leaky_relu: "LK",
  gelu: "GE",
  silu: "SI",
  softmax: "SM",
  sigmoid: "SG",
  tanh_act: "TH",
  mish: "MI",
  add: "ADD",
  concatenate: "CAT",
  multiply: "MUL",
  average: "AVG",
  subtract: "SUB",
  split: "SPL",
  cross_entropy: "CE",
  mse_loss: "MSE",
  bce_loss: "BCE",
  adam: "ADM",
  adamw: "ADW",
  sgd: "SGD",
  rmsprop: "RMS",
  linear_regression: "LIN",
  logistic_regression: "LOG",
  decision_tree: "DT",
  random_forest: "RF",
  adaboost: "ADA",
  gradient_boosting: "GB",
  knn: "KNN",
  kmeans: "KM",
  naive_bayes: "NB",
  svm: "SVM",
  density_estimation: "DEN",
  hf_text: "TX",
  hf_image: "PX",
  hf_pretrained: "HF",
  hf_lora: "LR",
  hf_head: "HD",
  comment: "//",
  group_box: "GRP",
};

export function layerCode(type: string): string {
  return CODES[type] ?? type.slice(0, 2).toUpperCase();
}

/** Comments and group boxes: drawn on the canvas, never part of the model. */
export function isAnnotation(type: string): boolean {
  return getLayerDef(type)?.category === "Utility";
}

/** Nodes that end a branch without passing a tensor on — Output heads, losses, optimizers. */
export function isTerminal(type: string): boolean {
  const def = getLayerDef(type);
  return !!def && def.outputs === 0 && def.category !== "Utility";
}

// ─── Formatting ─────────────────────────────────────────────────────────────

/** "28,28,1" → "28×28×1". Anything that is not a list of numbers is shown as typed. */
export function formatShapeText(value: unknown): string {
  const parts = String(value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts.join("×") : "-";
}

export function formatShape(shape: number[] | undefined | null): string {
  if (!shape || shape.length === 0) return "-";
  return shape.join("×");
}

const ACTIVATION_LABEL: Record<string, string> = { none: "linear", leaky_relu: "leaky relu", silu: "swish" };

function activation(value: unknown): string {
  const key = String(value ?? "");
  return ACTIVATION_LABEL[key] ?? key;
}

const TASK_LABEL: Record<string, string> = { classification: "multi-class", binary: "binary", regression: "regression" };

/** A node's value for a field, falling back to the registry default (older graphs omit new fields). */
function read(type: string, config: Config, key: string): string | number {
  const value = config[key];
  if (value !== undefined && value !== "") return value;
  return getLayerDef(type)?.fields.find((field) => field.key === key)?.default ?? "";
}

function joined(...parts: (string | number | false | null | undefined)[]): string {
  return parts.filter((part) => part !== false && part !== null && part !== undefined && part !== "").join(" · ");
}

function kernel(size: string | number, dims: number): string {
  return Array.from({ length: dims }, () => size).join("×");
}

function conv(dims: number, withActivation: boolean) {
  return (type: string, config: Config) => {
    const stride = Number(read(type, config, "stride"));
    return joined(
      read(type, config, "out_channels"),
      kernel(read(type, config, "kernel_size"), dims),
      stride > 1 && `stride ${stride}`,
      withActivation && activation(read(type, config, "activation")),
    );
  };
}

function pool(dims: number) {
  return (type: string, config: Config) => {
    const size = read(type, config, "kernel_size");
    const stride = config.stride === undefined ? size : read(type, config, "stride");
    return joined(kernel(size, dims), String(stride) !== String(size) && `stride ${stride}`);
  };
}

const rate = (type: string, config: Config) => `rate ${read(type, config, "p")}`;

function recurrent(type: string, config: Config): string {
  const layers = Number(read(type, config, "num_layers"));
  return joined(read(type, config, "hidden_size"), layers > 1 && `${layers} layers`, config.bidirectional === "true" && "bidirectional");
}

function transformer(type: string, config: Config): string {
  return joined(`d ${read(type, config, "d_model")}`, `${read(type, config, "nhead")} heads`, `${read(type, config, "num_layers")} layers`);
}

const attention = (type: string, config: Config) => joined(read(type, config, "embed_dim"), `${read(type, config, "num_heads")} heads`);
const learningRate = (type: string, config: Config) => `lr ${read(type, config, "lr")}`;

const SUMMARY: Record<string, (type: string, config: Config) => string> = {
  input: (type, config) => formatShapeText(read(type, config, "shape")),
  output: (type, config) => {
    const column = String(config.targetColumn ?? "").trim();
    if (!column) return "no target column";
    return joined(TASK_LABEL[String(read(type, config, "taskType"))] ?? String(config.taskType), String(read(type, config, "lossFn")));
  },
  lambda: (type, config) => String(read(type, config, "expression")),
  dense: (type, config) => joined(read(type, config, "units"), activation(read(type, config, "activation")), config.use_bias === "false" && "no bias"),
  embedding: (type, config) => `${Number(read(type, config, "num_embeddings")).toLocaleString()} → ${read(type, config, "embedding_dim")}`,
  reshape: (type, config) => formatShapeText(read(type, config, "shape")),
  permute: (type, config) => `dims ${read(type, config, "dims")}`,
  repeat_vector: (type, config) => `× ${read(type, config, "n")}`,
  conv1d: conv(1, true),
  conv2d: conv(2, true),
  conv3d: conv(3, false),
  depthwise_conv2d: (type, config) => joined(kernel(read(type, config, "kernel_size"), 2), `stride ${read(type, config, "stride")}`, read(type, config, "padding")),
  separable_conv2d: (type, config) => joined(read(type, config, "out_channels"), kernel(read(type, config, "kernel_size"), 2), read(type, config, "padding")),
  conv2d_transpose: conv(2, false),
  conv1d_transpose: conv(1, false),
  lstm: recurrent,
  gru: recurrent,
  simple_rnn: recurrent,
  bidirectional: (type, config) => joined(read(type, config, "hidden_size"), String(read(type, config, "rnn_type")).toUpperCase()),
  time_distributed: (type, config) => `dense ${read(type, config, "units")}`,
  multi_head_attention: attention,
  self_attention: attention,
  cross_attention: attention,
  positional_encoding: (type, config) => joined(`len ${read(type, config, "max_len")}`, `d ${read(type, config, "d_model")}`),
  transformer_encoder: transformer,
  transformer_decoder: transformer,
  feed_forward: (type, config) => joined(`${read(type, config, "d_model")} → ${read(type, config, "d_ff")}`, activation(read(type, config, "activation"))),
  batch_norm: (type, config) => `momentum ${read(type, config, "momentum")}`,
  layer_norm: (type, config) => formatShapeText(read(type, config, "normalized_shape")),
  group_norm: (type, config) => `${read(type, config, "num_groups")} groups`,
  instance_norm: (type, config) => `${read(type, config, "num_features")} features`,
  rms_norm: (type, config) => formatShapeText(read(type, config, "normalized_shape")),
  dropout: rate,
  spatial_dropout1d: rate,
  spatial_dropout2d: rate,
  alpha_dropout: rate,
  max_pool1d: pool(1),
  max_pool2d: pool(2),
  avg_pool1d: pool(1),
  avg_pool2d: pool(2),
  adaptive_avg_pool2d: (type, config) => `to ${formatShapeText(read(type, config, "output_size"))}`,
  leaky_relu: (type, config) => `slope ${read(type, config, "negative_slope")}`,
  softmax: (type, config) => `dim ${read(type, config, "dim")}`,
  concatenate: (type, config) => `dim ${read(type, config, "dim")}`,
  split: (type, config) => joined(`${read(type, config, "num_splits")} parts`, `dim ${read(type, config, "dim")}`),
  cross_entropy: (type, config) => (Number(read(type, config, "label_smoothing")) > 0 ? `smoothing ${read(type, config, "label_smoothing")}` : "loss"),
  mse_loss: () => "loss",
  bce_loss: () => "loss",
  adam: learningRate,
  adamw: (type, config) => joined(learningRate(type, config), `decay ${read(type, config, "weight_decay")}`),
  sgd: (type, config) => joined(learningRate(type, config), `momentum ${read(type, config, "momentum")}`),
  rmsprop: learningRate,
  hf_text: (type, config) => joined(String(config.column ?? "").trim() || "no column chosen", Number(read(type, config, "maxTokens")) > 0 && `${read(type, config, "maxTokens")} tokens`),
  hf_image: (type, config) => String(config.column ?? "").trim() || "no column chosen",
  hf_pretrained: (type, config) => String(config.modelId ?? "").trim() || "no model chosen",
  hf_lora: (type, config) => joined(`r ${read(type, config, "r")}`, `α ${read(type, config, "alpha")}`, String(config.targetModules ?? "").trim().replace(/\s*,\s*/g, ",")),
  hf_head: (type, config) => joined(String(read(type, config, "task")), `lr ${read(type, config, "learningRate")}`),
  comment: (type, config) => String(read(type, config, "text")),
  group_box: (type, config) => `${read(type, config, "width")} × ${read(type, config, "height")}`,
};

/** The mono line under a layer's name — "64 · 3×3 · relu". Layers without a hand-written form show
 *  their first two fields; a layer with no fields shows what it does. */
export function nodeSummary(type: string, config: Config): string {
  const def = getLayerDef(type);
  if (!def) return "unknown layer type";
  const custom = SUMMARY[type];
  if (custom) return custom(type, config);
  if (def.fields.length === 0) return def.description.toLowerCase();
  return def.fields
    .slice(0, 2)
    .map((field) => {
      const value = read(type, config, field.key);
      // A select's value already says what it is ("gini", "kmeans++"); a bare number does not.
      return field.type === "select" ? String(value) : `${field.label.toLowerCase()} ${value}`;
    })
    .join(" · ");
}

/** "Output · species" for a named head, the layer's label otherwise. */
export function nodeTitle(node: Pick<BuilderNodeData, "type" | "config">): string {
  const def = getLayerDef(node.type);
  if (!def) return node.type;
  if (node.type === "output") {
    const name = String(node.config.name ?? "").trim();
    return name && name !== "output" ? `Output · ${name}` : "Output";
  }
  if (node.type === "group_box") return String(node.config.label ?? def.label) || def.label;
  return def.label;
}

/** A name for every layer that tells it from the others: its title, numbered from the top of the canvas when several layers share one ("Dense 1", "Dense 2"). */
export function layerNames(nodes: readonly BuilderNodeData[]): Map<string, string> {
  const byTitle = new Map<string, BuilderNodeData[]>();
  for (const node of nodes) {
    const title = nodeTitle(node);
    byTitle.set(title, [...(byTitle.get(title) ?? []), node]);
  }
  const names = new Map<string, string>();
  for (const [title, group] of byTitle) {
    if (group.length === 1) names.set(group[0].id, title);
    else [...group].sort((a, b) => a.y - b.y || a.x - b.x).forEach((node, index) => names.set(node.id, `${title} ${index + 1}`));
  }
  return names;
}
