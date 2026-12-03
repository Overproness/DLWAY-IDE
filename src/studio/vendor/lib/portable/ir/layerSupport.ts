// Which canvas layer types can be handed to another runtime, and why the others cannot. This is the whole answer for a layer *type*; whether a particular
// graph is portable also depends on its settings and wiring, which fromBuilderGraph.ts decides. The layer rail filters by this table, the compiler reports
// from it, and a test holds it to the layer registry so a new layer cannot be added without being classified.
//
// No imports from the Builder: the table is read by the rail as well as by the compiler.

/** Canvas layer types the v1 portable IR carries (a node of this type may still be refused for its settings: a frozen layer, an unsupported activation). */
export const PORTABLE_LAYER_TYPES: ReadonlySet<string> = new Set([
  "input", "output",
  "dense", "flatten", "reshape",
  "conv2d", "max_pool2d", "avg_pool2d", "global_avg_pool2d",
  "batch_norm", "layer_norm", "dropout",
  "relu", "leaky_relu", "gelu", "silu", "softmax", "sigmoid", "tanh_act",
  "add", "concatenate",
  "lstm", "gru", "simple_rnn",
  // Become the IR's `training` section rather than ops.
  "cross_entropy", "mse_loss", "bce_loss",
  "adam", "adamw", "sgd", "rmsprop",
  // Annotations that are not part of the model.
  "comment", "group_box",
]);

const RECURRENT = "This recurrent wrapper is not in the portable subset yet. LSTM, GRU and SimpleRNN (with Num Layers and Bidirectional) are.";
const ATTENTION = "Attention and transformer blocks are not in the portable subset yet. (The browser does not build real attention for this layer either: it puts a plain Dense layer in its place.)";
const CONV_OTHER = "This kind of convolution is not in the portable subset yet. Only Conv2D is.";
const NO_BROWSER_LAYER = "The browser has no layer for this, so there is nothing to match on the other side.";
const SHAPE_OPS = "This reshaping layer is not in the portable subset yet. Flatten, Reshape (of a vector or sequence) and global pooling are.";
const POOL_OTHER = "This pooling layer is not in the portable subset yet. MaxPool2D, AvgPool2D and GlobalAvgPool2D are.";
const CLASSICAL = "Classical ML algorithms are trained by code of their own in the browser. There is no neural network to hand to another runtime.";
const HUB = "Hugging Face blocks are written out as a Python fine-tuning script already. They are not part of the portable model format.";

const REASONS: Record<string, string> = {
  bidirectional: RECURRENT, time_distributed: RECURRENT,
  multi_head_attention: ATTENTION, self_attention: ATTENTION, cross_attention: ATTENTION, positional_encoding: ATTENTION,
  transformer_encoder: ATTENTION, transformer_decoder: ATTENTION, feed_forward: ATTENTION,
  conv1d: CONV_OTHER, conv3d: CONV_OTHER, depthwise_conv2d: CONV_OTHER, separable_conv2d: CONV_OTHER, conv2d_transpose: CONV_OTHER, conv1d_transpose: CONV_OTHER,
  embedding: "Not in the portable subset yet.",
  lambda: "A Lambda layer holds an arbitrary expression, which cannot be carried to another runtime.",
  permute: SHAPE_OPS, repeat_vector: SHAPE_OPS,
  group_norm: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  instance_norm: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  rms_norm: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  spatial_dropout1d: "Not in the portable subset yet. Dropout is.",
  spatial_dropout2d: "Not in the portable subset yet. Dropout is.",
  alpha_dropout: "Not in the portable subset yet. Dropout is.",
  max_pool1d: POOL_OTHER, avg_pool1d: POOL_OTHER, global_max_pool2d: POOL_OTHER,
  adaptive_avg_pool2d: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  mish: "Not in the portable subset yet.",
  multiply: "Not in the portable subset yet. Add and Concatenate are.",
  average: "Not in the portable subset yet. Add and Concatenate are.",
  subtract: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  split: `Not in the portable subset yet. ${NO_BROWSER_LAYER}`,
  linear_regression: CLASSICAL, logistic_regression: CLASSICAL, decision_tree: CLASSICAL, random_forest: CLASSICAL, adaboost: CLASSICAL,
  gradient_boosting: CLASSICAL, knn: CLASSICAL, kmeans: CLASSICAL, naive_bayes: CLASSICAL, svm: CLASSICAL, density_estimation: CLASSICAL,
  hf_text: HUB, hf_image: HUB, hf_pretrained: HUB, hf_lora: HUB, hf_head: HUB,
};

/** Why a layer type is not portable, or null when the type is one the IR carries. An unknown type is not portable either. */
export function notPortableReason(type: string): string | null {
  if (PORTABLE_LAYER_TYPES.has(type)) return null;
  return REASONS[type] ?? `“${type}” is not a layer this builder knows.`;
}

/** Whether a layer type can be part of a portable design. */
export function isPortableLayerType(type: string): boolean {
  return PORTABLE_LAYER_TYPES.has(type);
}

/** The layer types the table gives a reason for, so a test can hold the table to the registry. */
export const NOT_PORTABLE_LAYER_TYPES: readonly string[] = Object.keys(REASONS);
