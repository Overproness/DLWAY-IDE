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
  "embedding", "conv1d", "max_pool1d", "avg_pool1d", "global_max_pool2d", "spatial_dropout1d", "alpha_dropout",
  "depthwise_conv2d", "separable_conv2d", "conv2d_transpose",
  "batch_norm", "layer_norm", "dropout",
  "relu", "leaky_relu", "gelu", "silu", "softmax", "sigmoid", "tanh_act",
  "add", "concatenate", "multiply", "average",
  "lstm", "gru", "simple_rnn",
  // The browser builds attention from its own layers (tfCodeGenerator's ATTENTION_HELPER), so these have a TF.js twin.
  "multi_head_attention", "self_attention",
  // The layers below have no TF.js layer at all: the browser leaves them out (shapes/rules.ts SKIPPED_TYPES). They are carried because PyTorch can train them and ONNX can deploy them.
  ...[
    "mish", "subtract", "group_norm", "instance_norm", "rms_norm", "adaptive_avg_pool2d",
    "permute", "repeat_vector", "time_distributed", "bidirectional", "conv1d_transpose",
    "cross_attention", "positional_encoding", "transformer_encoder", "transformer_decoder", "feed_forward",
  ],
  // Become the IR's `training` section rather than ops.
  "cross_entropy", "mse_loss", "bce_loss",
  "adam", "adamw", "sgd", "rmsprop",
  // Annotations that are not part of the model.
  "comment", "group_box",
]);

/** What a design with such a layer is told: the browser cannot build it, PyTorch trains it, ONNX deploys it (plan 19 L, D4). */
export const PYTORCH_ONLY_SENTENCE = "Trains on PyTorch; deploys as ONNX.";

/** Portable layer types the browser has no TF.js layer for. The portable runner trains a design that has one; the browser's own engine cannot; Deployment offers the ONNX file only. */
export const PYTORCH_ONLY_LAYER_TYPES: ReadonlySet<string> = new Set([
  "mish", "subtract", "group_norm", "instance_norm", "rms_norm", "adaptive_avg_pool2d",
  "permute", "repeat_vector", "time_distributed", "bidirectional", "conv1d_transpose",
  "cross_attention", "positional_encoding", "transformer_encoder", "transformer_decoder", "feed_forward",
]);

/** Whether a layer type is carried by the IR but has no TF.js layer to match. */
export function isPyTorchOnlyLayerType(type: string): boolean {
  return PYTORCH_ONLY_LAYER_TYPES.has(type);
}

const VOLUME = "Conv3D reads a volume (depth, height, width, channels). The portable format reads a vector, a sequence or an image, and no dataset in DLWAY holds volumes, so there is nothing to train it on in the other runtime.";
const TWO_OUTPUTS = "Split makes more than one tensor from one. The portable format has one tensor for each layer.";
const CLASSICAL = "Classical ML algorithms are trained by code of their own in the browser. There is no neural network to hand to another runtime.";
const HUB = "Hugging Face blocks are written out as a Python fine-tuning script already. They are not part of the portable model format.";

const REASONS: Record<string, string> = {
  conv3d: VOLUME,
  split: TWO_OUTPUTS,
  lambda: "A Lambda layer holds an arbitrary expression, which cannot be carried to another runtime.",
  spatial_dropout2d: "Not in the portable subset yet. Dropout and SpatialDropout1D are.",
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
