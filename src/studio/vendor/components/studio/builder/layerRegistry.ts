// Comprehensive layer registry for the N8N-style deep learning model builder

export interface FieldDef {
  key: string;
  label: string;
  type: "number" | "string" | "select" | "slider" | "shape";
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];
  description?: string;
}

export interface LayerDef {
  type: string;
  label: string;
  category: string;
  color: string;        // tailwind border/bg classes
  icon: string;          // emoji or short identifier
  inputs: number;        // number of input ports (0 = source node like Input)
  outputs: number;       // number of output ports (0 = sink node like Loss)
  fields: FieldDef[];
  description: string;
}

const activationOptions = [
  { value: "relu", label: "ReLU" },
  { value: "leaky_relu", label: "LeakyReLU" },
  { value: "gelu", label: "GELU" },
  { value: "silu", label: "SiLU/Swish" },
  { value: "sigmoid", label: "Sigmoid" },
  { value: "tanh", label: "Tanh" },
  { value: "softmax", label: "Softmax" },
  { value: "mish", label: "Mish" },
  { value: "none", label: "None" },
];

const paddingOptions = [
  { value: "same", label: "Same" },
  { value: "valid", label: "Valid" },
];

// Weight-initializer option sets — shared across every weight-bearing layer so the generated
// code (tfCodeGenerator.ts's tfLayer(), codeGenerator.ts's pyLayer()) has a single source of
// truth for which initializer identifiers are valid.
const kernelInitializerOptions = [
  { value: "glorotUniform", label: "Glorot / Xavier Uniform (default)" },
  { value: "glorotNormal", label: "Glorot / Xavier Normal" },
  { value: "heUniform", label: "He Uniform" },
  { value: "heNormal", label: "He Normal" },
  { value: "leCunUniform", label: "LeCun Uniform" },
  { value: "leCunNormal", label: "LeCun Normal" },
  { value: "randomNormal", label: "Random Normal" },
  { value: "randomUniform", label: "Random Uniform" },
  { value: "zeros", label: "Zeros" },
  { value: "ones", label: "Ones" },
  { value: "orthogonal", label: "Orthogonal" },
];
const biasInitializerOptions = [
  { value: "zeros", label: "Zeros (default)" },
  { value: "ones", label: "Ones" },
  { value: "randomNormal", label: "Random Normal" },
];
/** A recurrent layer's last layer returns one vector per example (the default) or one per step. A stack of layers always passes the steps along inside. */
const RETURN_SEQUENCES_FIELD: FieldDef = {
  key: "return_sequences",
  label: "Return sequences",
  type: "select",
  default: "false",
  options: [{ value: "true", label: "Every step" }, { value: "false", label: "Last step only" }],
  description: "Whether the layer gives back its output for every step, or only the last.",
};
function kernelInitField(key = "kernelInitializer", label = "Kernel Initializer", defaultValue = "glorotUniform"): FieldDef {
  return { key, label, type: "select", default: defaultValue, options: kernelInitializerOptions };
}
function biasInitField(key = "biasInitializer", label = "Bias Initializer"): FieldDef {
  return { key, label, type: "select", default: "zeros", options: biasInitializerOptions };
}

// ─── CATEGORIES ──────────────────────────────────────────────
export const CATEGORIES = [
  "Input/Output",
  "Core",
  "Convolutional",
  "Recurrent",
  "Attention / Transformer",
  "Normalization",
  "Regularization",
  "Pooling",
  "Activation",
  "Merge/Split",
  "Loss",
  "Optimizer",
  "Classical ML",
  "Hugging Face",
  "Utility",
] as const;

export type LayerCategory = typeof CATEGORIES[number];

// Color mapping per category
const catColor: Record<string, string> = {
  "Input/Output":           "border-blue-500/50 bg-blue-500/10 text-blue-400",
  "Core":                   "border-primary/50 bg-primary/10 text-primary",
  "Convolutional":          "border-purple-500/50 bg-purple-500/10 text-purple-400",
  "Recurrent":              "border-amber-500/50 bg-amber-500/10 text-amber-400",
  "Attention / Transformer":"border-rose-500/50 bg-rose-500/10 text-rose-400",
  "Normalization":          "border-pink-500/50 bg-pink-500/10 text-pink-400",
  "Regularization":         "border-orange-500/50 bg-orange-500/10 text-orange-400",
  "Pooling":                "border-cyan-500/50 bg-cyan-500/10 text-cyan-400",
  "Activation":             "border-lime-500/50 bg-lime-500/10 text-lime-400",
  "Merge/Split":            "border-indigo-500/50 bg-indigo-500/10 text-indigo-400",
  "Loss":                   "border-red-500/50 bg-red-500/10 text-red-400",
  "Optimizer":              "border-emerald-500/50 bg-emerald-500/10 text-emerald-400",
  "Classical ML":           "border-teal-500/50 bg-teal-500/10 text-teal-400",
  "Hugging Face":           "border-yellow-500/50 bg-yellow-500/10 text-yellow-400",
  "Utility":                "border-stone-500/50 bg-stone-400/10 text-stone-400",
};

function def(type: string, label: string, category: string, icon: string, inputs: number, outputs: number, fields: FieldDef[], description: string): LayerDef {
  return { type, label, category, color: catColor[category] || catColor["Core"], icon, inputs, outputs, fields, description };
}

// ─── REGISTRY ────────────────────────────────────────────────
export const LAYER_REGISTRY: LayerDef[] = [
  // Input/Output
  def("input", "Input", "Input/Output", "", 0, 1, [
    { key: "shape", label: "Shape", type: "string", default: "28,28,1", description: "Comma-separated dims" },
  ], "Network input tensor with configurable shape"),

  // targetColumn's real UI is a dataset-aware dropdown (Inspector.tsx special-cases
  // node.type === "output" to render one instead of this generic free-text field) — the string
  // default here is only the fallback shown before a dataset is bound. Each Output node is one
  // "head": with 2+ Output nodes on the canvas, tfCodeGenerator.ts builds a multi-output
  // tf.model({inputs, outputs}) instead of a single tf.sequential(), one Dense head per node,
  // combining each head's loss via lossWeight — the same shared-trunk/multi-task-loss mechanism
  // Faster R-CNN/Mask R-CNN use for their classification + box/mask heads (see that file's
  // module doc comment). A single Output node keeps today's simple single-loss generated code.
  def("output", "Output", "Input/Output", "", 1, 0, [
    { key: "name", label: "Name", type: "string", default: "output" },
    { key: "targetColumn", label: "Target column", type: "string", default: "" },
    { key: "taskType", label: "Task type", type: "select", default: "classification", options: [
      { value: "classification", label: "Classification (multi-class)" },
      { value: "binary", label: "Binary classification" },
      { value: "regression", label: "Regression" },
    ] },
    { key: "lossFn", label: "Loss function", type: "select", default: "categorical_crossentropy", options: [
      { value: "categorical_crossentropy", label: "Categorical Crossentropy" },
      { value: "sparse_categorical_crossentropy", label: "Sparse Categorical Crossentropy" },
      { value: "binary_crossentropy", label: "Binary Crossentropy" },
      { value: "mse", label: "Mean Squared Error" },
      { value: "mae", label: "Mean Absolute Error" },
      { value: "huber", label: "Huber" },
    ] },
    { key: "lossWeight", label: "Loss weight", type: "number", default: 1, min: 0, max: 100, step: 0.1,
      description: "Only used with 2+ Output nodes, scales this head's contribution to the total loss" },
  ], "Network output endpoint / prediction target, one per target column"),

  def("lambda", "Lambda", "Input/Output", "λ", 1, 1, [
    { key: "expression", label: "Expression", type: "string", default: "x * 2" },
  ], "Apply a custom expression to the tensor"),

  // Core
  def("dense", "Dense", "Core", "■", 1, 1, [
    { key: "units", label: "Units", type: "number", default: 128, min: 1, max: 65536 },
    { key: "activation", label: "Activation", type: "select", default: "relu", options: activationOptions },
    { key: "use_bias", label: "Use Bias", type: "select", default: "true", options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] },
    kernelInitField(),
    biasInitField(),
  ], "Fully connected layer"),

  def("embedding", "Embedding", "Core", "", 1, 1, [
    { key: "num_embeddings", label: "Vocab Size", type: "number", default: 10000, min: 1, max: 1000000 },
    { key: "embedding_dim", label: "Embed Dim", type: "number", default: 256, min: 1, max: 8192 },
    kernelInitField("embeddingsInitializer", "Embeddings Initializer"),
  ], "Lookup table for token embeddings"),

  def("flatten", "Flatten", "Core", "▬", 1, 1, [], "Flatten all dims except batch"),

  def("reshape", "Reshape", "Core", "⊞", 1, 1, [
    { key: "shape", label: "Target Shape", type: "string", default: "-1,16,16" },
  ], "Reshape tensor to target shape"),

  def("permute", "Permute", "Core", "⇌", 1, 1, [
    { key: "dims", label: "Dims Order", type: "string", default: "0,2,1" },
  ], "Permute tensor dimensions"),

  def("repeat_vector", "RepeatVector", "Core", "↻", 1, 1, [
    { key: "n", label: "Repeats", type: "number", default: 32, min: 1, max: 1024 },
  ], "Repeat input n times"),

  // Convolutional
  def("conv1d", "Conv1D", "Convolutional", "▤", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 64, min: 1, max: 4096 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 1, min: 1, max: 16 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    { key: "activation", label: "Activation", type: "select", default: "relu", options: activationOptions },
    kernelInitField(),
    biasInitField(),
  ], "1D convolution layer"),

  def("conv2d", "Conv2D", "Convolutional", "▦", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 32, min: 1, max: 4096 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 1, min: 1, max: 16 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    { key: "activation", label: "Activation", type: "select", default: "relu", options: activationOptions },
    kernelInitField(),
    biasInitField(),
  ], "2D convolution layer"),

  def("conv3d", "Conv3D", "Convolutional", "▣", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 32, min: 1, max: 2048 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 11 },
    { key: "stride", label: "Stride", type: "number", default: 1, min: 1, max: 8 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    kernelInitField(),
    biasInitField(),
  ], "3D convolution layer"),

  def("depthwise_conv2d", "DepthwiseConv2D", "Convolutional", "⊡", 1, 1, [
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 1, min: 1, max: 16 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    kernelInitField("depthwiseInitializer", "Depthwise Initializer"),
    biasInitField(),
  ], "Depthwise separable 2D convolution"),

  def("separable_conv2d", "SeparableConv2D", "Convolutional", "⊞", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 64, min: 1, max: 4096 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 1, min: 1, max: 16 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    kernelInitField("depthwiseInitializer", "Depthwise Initializer"),
    kernelInitField("pointwiseInitializer", "Pointwise Initializer"),
    biasInitField(),
  ], "Separable 2D convolution (depthwise + pointwise)"),

  def("conv2d_transpose", "Conv2DTranspose", "Convolutional", "▧", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 64, min: 1, max: 4096 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 2, min: 1, max: 16 },
    { key: "padding", label: "Padding", type: "select", default: "same", options: paddingOptions },
    kernelInitField(),
    biasInitField(),
  ], "Transposed 2D convolution (deconvolution)"),

  def("conv1d_transpose", "Conv1DTranspose", "Convolutional", "▥", 1, 1, [
    { key: "out_channels", label: "Filters", type: "number", default: 64, min: 1, max: 4096 },
    { key: "kernel_size", label: "Kernel", type: "number", default: 3, min: 1, max: 31 },
    { key: "stride", label: "Stride", type: "number", default: 2, min: 1, max: 16 },
    kernelInitField(),
    biasInitField(),
  ], "Transposed 1D convolution"),

  // Recurrent
  def("lstm", "LSTM", "Recurrent", "⟳", 1, 1, [
    { key: "hidden_size", label: "Hidden Size", type: "number", default: 128, min: 1, max: 8192 },
    { key: "num_layers", label: "Num Layers", type: "number", default: 1, min: 1, max: 16 },
    { key: "bidirectional", label: "Bidirectional", type: "select", default: "false", options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] },
    RETURN_SEQUENCES_FIELD,
    { key: "dropout", label: "Dropout", type: "slider", default: 0, min: 0, max: 1, step: 0.05 },
    kernelInitField(),
    kernelInitField("recurrentInitializer", "Recurrent Initializer", "orthogonal"),
    biasInitField(),
  ], "Long Short-Term Memory layer"),

  def("gru", "GRU", "Recurrent", "⟲", 1, 1, [
    { key: "hidden_size", label: "Hidden Size", type: "number", default: 128, min: 1, max: 8192 },
    { key: "num_layers", label: "Num Layers", type: "number", default: 1, min: 1, max: 16 },
    { key: "bidirectional", label: "Bidirectional", type: "select", default: "false", options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] },
    RETURN_SEQUENCES_FIELD,
    kernelInitField(),
    kernelInitField("recurrentInitializer", "Recurrent Initializer", "orthogonal"),
    biasInitField(),
  ], "Gated Recurrent Unit layer"),

  def("simple_rnn", "SimpleRNN", "Recurrent", "⟳", 1, 1, [
    { key: "hidden_size", label: "Hidden Size", type: "number", default: 64, min: 1, max: 4096 },
    { key: "num_layers", label: "Num Layers", type: "number", default: 1, min: 1, max: 8 },
    RETURN_SEQUENCES_FIELD,
    kernelInitField(),
    kernelInitField("recurrentInitializer", "Recurrent Initializer", "orthogonal"),
    biasInitField(),
  ], "Vanilla recurrent neural network"),

  def("bidirectional", "Bidirectional", "Recurrent", "⇄", 1, 1, [
    { key: "hidden_size", label: "Hidden Size", type: "number", default: 128, min: 1, max: 8192 },
    { key: "rnn_type", label: "RNN Type", type: "select", default: "lstm", options: [{ value: "lstm", label: "LSTM" }, { value: "gru", label: "GRU" }] },
  ], "Bidirectional RNN wrapper"),

  def("time_distributed", "TimeDistributed", "Recurrent", "", 1, 1, [
    { key: "units", label: "Units", type: "number", default: 64, min: 1, max: 8192 },
  ], "Apply a layer to every temporal slice"),

  // Attention / Transformer
  def("multi_head_attention", "MultiHeadAttention", "Attention / Transformer", "", 1, 1, [
    { key: "embed_dim", label: "Embed Dim", type: "number", default: 512, min: 1, max: 8192 },
    { key: "num_heads", label: "Num Heads", type: "number", default: 8, min: 1, max: 128 },
    { key: "dropout", label: "Dropout", type: "slider", default: 0.1, min: 0, max: 1, step: 0.05 },
  ], "Multi-head scaled dot-product attention"),

  def("self_attention", "SelfAttention", "Attention / Transformer", "", 1, 1, [
    { key: "embed_dim", label: "Embed Dim", type: "number", default: 256, min: 1, max: 8192 },
    { key: "num_heads", label: "Num Heads", type: "number", default: 4, min: 1, max: 128 },
  ], "Self-attention mechanism"),

  def("cross_attention", "CrossAttention", "Attention / Transformer", "", 2, 1, [
    { key: "embed_dim", label: "Embed Dim", type: "number", default: 512, min: 1, max: 8192 },
    { key: "num_heads", label: "Num Heads", type: "number", default: 8, min: 1, max: 128 },
  ], "Cross-attention (query from input 1, key/value from input 2)"),

  def("positional_encoding", "PositionalEncoding", "Attention / Transformer", "", 1, 1, [
    { key: "max_len", label: "Max Length", type: "number", default: 512, min: 1, max: 32768 },
    { key: "d_model", label: "D Model", type: "number", default: 512, min: 1, max: 8192 },
  ], "Sinusoidal positional encoding"),

  def("transformer_encoder", "TransformerEncoder", "Attention / Transformer", "", 1, 1, [
    { key: "d_model", label: "D Model", type: "number", default: 512, min: 1, max: 8192 },
    { key: "nhead", label: "Num Heads", type: "number", default: 8, min: 1, max: 128 },
    { key: "num_layers", label: "Num Layers", type: "number", default: 6, min: 1, max: 96 },
    { key: "dim_feedforward", label: "FFN Dim", type: "number", default: 2048, min: 1, max: 65536 },
    { key: "dropout", label: "Dropout", type: "slider", default: 0.1, min: 0, max: 1, step: 0.05 },
  ], "Full Transformer encoder block (N layers)"),

  def("transformer_decoder", "TransformerDecoder", "Attention / Transformer", "", 2, 1, [
    { key: "d_model", label: "D Model", type: "number", default: 512, min: 1, max: 8192 },
    { key: "nhead", label: "Num Heads", type: "number", default: 8, min: 1, max: 128 },
    { key: "num_layers", label: "Num Layers", type: "number", default: 6, min: 1, max: 96 },
    { key: "dim_feedforward", label: "FFN Dim", type: "number", default: 2048, min: 1, max: 65536 },
    { key: "dropout", label: "Dropout", type: "slider", default: 0.1, min: 0, max: 1, step: 0.05 },
  ], "Full Transformer decoder block (N layers, with cross-attn)"),

  def("feed_forward", "FeedForward", "Attention / Transformer", "", 1, 1, [
    { key: "d_model", label: "D Model", type: "number", default: 512, min: 1, max: 8192 },
    { key: "d_ff", label: "FFN Dim", type: "number", default: 2048, min: 1, max: 65536 },
    { key: "activation", label: "Activation", type: "select", default: "gelu", options: activationOptions },
    { key: "dropout", label: "Dropout", type: "slider", default: 0.1, min: 0, max: 1, step: 0.05 },
  ], "Position-wise feed-forward network"),

  // Normalization
  def("batch_norm", "BatchNorm", "Normalization", "BN", 1, 1, [
    { key: "num_features", label: "Num Features", type: "number", default: 64, min: 1, max: 8192 },
    { key: "momentum", label: "Momentum", type: "slider", default: 0.1, min: 0, max: 1, step: 0.01 },
  ], "Batch normalization"),

  def("layer_norm", "LayerNorm", "Normalization", "LN", 1, 1, [
    { key: "normalized_shape", label: "Norm Shape", type: "string", default: "512" },
  ], "Layer normalization"),

  def("group_norm", "GroupNorm", "Normalization", "GN", 1, 1, [
    { key: "num_groups", label: "Groups", type: "number", default: 32, min: 1, max: 512 },
    { key: "num_channels", label: "Channels", type: "number", default: 64, min: 1, max: 8192 },
  ], "Group normalization"),

  def("instance_norm", "InstanceNorm", "Normalization", "IN", 1, 1, [
    { key: "num_features", label: "Num Features", type: "number", default: 64, min: 1, max: 8192 },
  ], "Instance normalization"),

  def("rms_norm", "RMSNorm", "Normalization", "RM", 1, 1, [
    { key: "normalized_shape", label: "Norm Shape", type: "string", default: "512" },
  ], "Root mean square layer normalization"),

  // Regularization
  def("dropout", "Dropout", "Regularization", "⊘", 1, 1, [
    { key: "p", label: "Rate", type: "slider", default: 0.5, min: 0, max: 1, step: 0.05 },
  ], "Randomly zero elements during training"),

  def("spatial_dropout1d", "SpatialDropout1D", "Regularization", "⊘¹", 1, 1, [
    { key: "p", label: "Rate", type: "slider", default: 0.2, min: 0, max: 1, step: 0.05 },
  ], "Drop entire 1D feature maps"),

  def("spatial_dropout2d", "SpatialDropout2D", "Regularization", "⊘²", 1, 1, [
    { key: "p", label: "Rate", type: "slider", default: 0.2, min: 0, max: 1, step: 0.05 },
  ], "Drop entire 2D feature maps"),

  def("alpha_dropout", "AlphaDropout", "Regularization", "α⊘", 1, 1, [
    { key: "p", label: "Rate", type: "slider", default: 0.1, min: 0, max: 1, step: 0.05 },
  ], "Dropout for SELU networks"),

  // Pooling
  def("max_pool1d", "MaxPool1D", "Pooling", "↓¹", 1, 1, [
    { key: "kernel_size", label: "Kernel", type: "number", default: 2, min: 1, max: 16 },
    { key: "stride", label: "Stride", type: "number", default: 0, min: 0, max: 16, description: "How far the window moves each step. 0 moves it by its own size, so windows do not overlap." },
  ], "1D max pooling"),

  def("max_pool2d", "MaxPool2D", "Pooling", "↓²", 1, 1, [
    { key: "kernel_size", label: "Kernel", type: "number", default: 2, min: 1, max: 16 },
    { key: "stride", label: "Stride", type: "number", default: 0, min: 0, max: 16, description: "How far the window moves each step. 0 moves it by its own size, so windows do not overlap." },
  ], "2D max pooling"),

  def("avg_pool1d", "AvgPool1D", "Pooling", "≈¹", 1, 1, [
    { key: "kernel_size", label: "Kernel", type: "number", default: 2, min: 1, max: 16 },
    { key: "stride", label: "Stride", type: "number", default: 0, min: 0, max: 16, description: "How far the window moves each step. 0 moves it by its own size, so windows do not overlap." },
  ], "1D average pooling"),

  def("avg_pool2d", "AvgPool2D", "Pooling", "≈²", 1, 1, [
    { key: "kernel_size", label: "Kernel", type: "number", default: 2, min: 1, max: 16 },
    { key: "stride", label: "Stride", type: "number", default: 0, min: 0, max: 16, description: "How far the window moves each step. 0 moves it by its own size, so windows do not overlap." },
  ], "2D average pooling"),

  def("global_avg_pool2d", "GlobalAvgPool2D", "Pooling", "G≈", 1, 1, [], "Global 2D average pooling"),

  def("global_max_pool2d", "GlobalMaxPool2D", "Pooling", "G↓", 1, 1, [], "Global 2D max pooling"),

  def("adaptive_avg_pool2d", "AdaptiveAvgPool2D", "Pooling", "A≈", 1, 1, [
    { key: "output_size", label: "Output Size", type: "string", default: "1,1" },
  ], "Adaptive 2D average pooling"),

  // Activation
  def("relu", "ReLU", "Activation", "", 1, 1, [], "Rectified linear unit"),
  def("leaky_relu", "LeakyReLU", "Activation", "", 1, 1, [
    { key: "negative_slope", label: "Slope", type: "slider", default: 0.01, min: 0, max: 0.5, step: 0.01 },
  ], "Leaky ReLU with configurable negative slope"),
  def("gelu", "GELU", "Activation", "", 1, 1, [], "Gaussian Error Linear Unit"),
  def("silu", "SiLU/Swish", "Activation", "", 1, 1, [], "Sigmoid Linear Unit (Swish)"),
  def("softmax", "Softmax", "Activation", "σ", 1, 1, [
    { key: "dim", label: "Dim", type: "number", default: -1, min: -4, max: 4 },
  ], "Softmax activation"),
  def("sigmoid", "Sigmoid", "Activation", "σ", 1, 1, [], "Sigmoid activation"),
  def("tanh_act", "Tanh", "Activation", "∿", 1, 1, [], "Hyperbolic tangent"),
  def("mish", "Mish", "Activation", "", 1, 1, [], "Mish: x * tanh(softplus(x))"),

  // Merge/Split
  def("add", "Add", "Merge/Split", "", 2, 1, [], "Element-wise addition of inputs"),
  def("concatenate", "Concatenate", "Merge/Split", "⊕", 2, 1, [
    { key: "axis", label: "Axis", type: "number", default: -1, min: -4, max: 4, description: "-1 joins channels or features (the last axis). Axes count from the batch, which is axis 0, so 1 is the first axis of an example." },
  ], "Concatenate inputs along an axis"),
  def("multiply", "Multiply", "Merge/Split", "✕", 2, 1, [], "Element-wise multiplication"),
  def("average", "Average", "Merge/Split", "≈", 2, 1, [], "Element-wise average"),
  def("subtract", "Subtract", "Merge/Split", "", 2, 1, [], "Element-wise subtraction"),
  def("split", "Split", "Merge/Split", "", 1, 2, [
    { key: "num_splits", label: "Splits", type: "number", default: 2, min: 2, max: 16 },
    { key: "dim", label: "Dim", type: "number", default: 1, min: -4, max: 4 },
  ], "Split tensor into multiple outputs"),

  // Loss
  // Note: ctc_loss/contrastive_loss/triplet_loss were removed — they require multi-tensor
  // inputs (sequence lengths for CTC; paired/tripled embeddings for contrastive/triplet) that
  // the current single-loss compile() pipeline in tfCodeGenerator.ts/codeGenerator.ts has no way
  // to wire up. They previously sat on the canvas with zero effect on generated code. Real
  // support would be a distinct embedding-model feature, not a wiring fix.
  def("cross_entropy", "CrossEntropy", "Loss", "ℒ", 1, 0, [
    { key: "label_smoothing", label: "Label Smoothing", type: "slider", default: 0, min: 0, max: 0.5, step: 0.01 },
  ], "Cross-entropy loss for classification"),
  def("mse_loss", "MSE", "Loss", "ℒ", 1, 0, [], "Mean squared error loss"),
  def("bce_loss", "BCE", "Loss", "ℒ", 1, 0, [], "Binary cross-entropy loss"),

  // Optimizer
  // Note: LAMB/Adafactor were removed — TF.js has no native implementation of either, so they
  // previously sat on the canvas silently training with plain Adam instead. A from-scratch LAMB/
  // Adafactor optimizer is a distinct undertaking, not a wiring fix.
  def("adam", "Adam", "Optimizer", "", 1, 0, [
    { key: "lr", label: "Learning Rate", type: "number", default: 0.001, min: 0.000001, max: 10, step: 0.0001 },
    { key: "betas", label: "Betas", type: "string", default: "0.9,0.999" },
    { key: "epsilon", label: "Epsilon", type: "number", default: 1e-7, min: 1e-10, max: 1, step: 1e-8 },
    { key: "weight_decay", label: "Weight Decay", type: "number", default: 0, min: 0, max: 1, step: 0.0001,
      description: "Not supported for plain Adam in the TF.js path, use AdamW for decoupled weight decay" },
  ], "Adam optimizer"),
  def("adamw", "AdamW", "Optimizer", "", 1, 0, [
    { key: "lr", label: "Learning Rate", type: "number", default: 0.001, min: 0.000001, max: 10, step: 0.0001 },
    { key: "betas", label: "Betas", type: "string", default: "0.9,0.999" },
    { key: "epsilon", label: "Epsilon", type: "number", default: 1e-7, min: 1e-10, max: 1, step: 1e-8 },
    { key: "weight_decay", label: "Weight Decay", type: "number", default: 0.01, min: 0, max: 1, step: 0.001 },
  ], "AdamW optimizer (decoupled weight decay)"),
  def("sgd", "SGD", "Optimizer", "", 1, 0, [
    { key: "lr", label: "Learning Rate", type: "number", default: 0.01, min: 0.000001, max: 10, step: 0.001 },
    { key: "momentum", label: "Momentum", type: "slider", default: 0.9, min: 0, max: 1, step: 0.01 },
  ], "Stochastic gradient descent"),
  def("rmsprop", "RMSProp", "Optimizer", "", 1, 0, [
    { key: "lr", label: "Learning Rate", type: "number", default: 0.001, min: 0.000001, max: 10, step: 0.0001 },
    { key: "decay", label: "Decay", type: "slider", default: 0.9, min: 0, max: 1, step: 0.01 },
    { key: "momentum", label: "Momentum", type: "slider", default: 0, min: 0, max: 1, step: 0.01 },
    { key: "epsilon", label: "Epsilon", type: "number", default: 1e-7, min: 1e-10, max: 1, step: 1e-8 },
    { key: "centered", label: "Centered", type: "select", default: "false", options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] },
  ], "RMSProp optimizer"),

  // Classical ML — unlike every node above, these aren't a "layer" that gets
  // stitched into a tf.sequential() stack. Each one is a complete, self-
  // contained training algorithm; classicalCodeGenerator.ts detects a node
  // whose type is in CLASSICAL_ALGORITHM_TYPES and generates a full
  // hand-rolled training script for it instead of routing through
  // tfCodeGenerator.ts's NN layer-stacking path. They still slot between
  // Input and Output like a Dense layer would (inputs:1, outputs:1) so the
  // existing canvas/palette/properties-panel machinery needs zero changes —
  // see layerRegistry.ts's own module doc comment for why LAYER_REGISTRY is
  // the single source of truth every other builder component reads from.
  //
  // Convention (matches the NN training path in tfCodeGenerator.ts): the
  // LAST column of the bound dataset is the target/label; everything else is
  // a feature. Reorder columns first (PrepFlow's "Reorder Columns" step) if
  // your target isn't already last.
  def("linear_regression", "Linear Regression", "Classical ML", "", 1, 1, [
    { key: "method", label: "Fit Method", type: "select", default: "normal_equation", options: [
      { value: "normal_equation", label: "Closed-form (Normal Equation)" },
      { value: "gradient_descent", label: "Gradient Descent" },
    ], description: "Normal equation is exact and instant; gradient descent shows a loss curve" },
    { key: "learningRate", label: "Learning Rate", type: "number", default: 0.05, min: 0.0000001, max: 5, step: 0.001 },
    { key: "iterations", label: "Iterations", type: "number", default: 500, min: 1, max: 100000 },
  ], "Simple or multiple linear regression, closed-form or gradient descent"),

  def("logistic_regression", "Logistic Regression", "Classical ML", "", 1, 1, [
    { key: "regularization", label: "Regularization", type: "select", default: "none", options: [
      { value: "none", label: "None" },
      { value: "l1", label: "L1 (Lasso)" },
      { value: "l2", label: "L2 (Ridge)" },
      { value: "elasticnet", label: "ElasticNet" },
    ] },
    { key: "regStrength", label: "Reg. Strength (λ)", type: "number", default: 0.01, min: 0, max: 100, step: 0.001 },
    { key: "l1Ratio", label: "L1 Ratio (ElasticNet)", type: "slider", default: 0.5, min: 0, max: 1, step: 0.05 },
    { key: "learningRate", label: "Learning Rate", type: "number", default: 0.1, min: 0.0000001, max: 5, step: 0.001 },
    { key: "iterations", label: "Iterations", type: "number", default: 1000, min: 1, max: 100000 },
    { key: "threshold", label: "Decision Threshold", type: "slider", default: 0.5, min: 0.01, max: 0.99, step: 0.01 },
  ], "Logistic regression from scratch, sigmoid, cost function, gradient descent, optional L1/L2/ElasticNet. Binary target trains one classifier; 3+ classes automatically train one-vs-rest."),

  def("decision_tree", "Decision Tree", "Classical ML", "", 1, 1, [
    { key: "algorithm", label: "Algorithm", type: "select", default: "id3", options: [
      { value: "id3", label: "ID3 (entropy / information gain)" },
      { value: "c45", label: "C4.5 (gain ratio, continuous splits, pruning)" },
    ], description: "ID3 only splits categorical features multi-way; C4.5 adds continuous-feature thresholds, missing-value handling, and gain ratio" },
    { key: "criterion", label: "Split Criterion", type: "select", default: "entropy", options: [
      { value: "entropy", label: "Entropy (information gain)" },
      { value: "gini", label: "Gini Impurity (CART-style)" },
    ], description: "Which impurity measure scores candidate splits, gain ratio (C4.5) still divides by split info either way" },
    { key: "maxDepth", label: "Max Depth", type: "number", default: 6, min: 1, max: 50 },
    { key: "minSamplesSplit", label: "Min Samples to Split", type: "number", default: 2, min: 2, max: 1000 },
    { key: "pruning", label: "Post-Pruning (C4.5 only)", type: "select", default: "on", options: [
      { value: "on", label: "On (reduced-error pruning)" },
      { value: "off", label: "Off" },
    ] },
  ], "Decision tree classifier: ID3 (entropy/info gain, categorical multi-way splits) or C4.5 (gain ratio, continuous thresholds, missing-value handling, reduced-error pruning)"),

  def("random_forest", "Random Forest", "Classical ML", "", 1, 1, [
    { key: "taskType", label: "Task", type: "select", default: "classification", options: [
      { value: "classification", label: "Classification" },
      { value: "regression", label: "Regression" },
    ] },
    { key: "numTrees", label: "Number of Trees", type: "number", default: 50, min: 1, max: 500 },
    { key: "maxDepth", label: "Max Depth", type: "number", default: 8, min: 1, max: 50 },
    { key: "minSamplesSplit", label: "Min Samples to Split", type: "number", default: 2, min: 2, max: 1000 },
    { key: "maxFeatures", label: "Max Features per Split", type: "select", default: "sqrt", options: [
      { value: "sqrt", label: "sqrt(n_features)" },
      { value: "log2", label: "log2(n_features)" },
      { value: "all", label: "All features" },
    ] },
    { key: "criterion", label: "Split Criterion (classification)", type: "select", default: "entropy", options: [
      { value: "entropy", label: "Entropy (information gain)" },
      { value: "gini", label: "Gini Impurity (CART-style)" },
    ], description: "Regression trees always split on variance reduction regardless of this setting" },
  ], "Random Forest, bagged decision trees with random feature subsetting per split; majority vote (classification) or averaging (regression), out-of-bag error estimate, feature importance"),

  def("adaboost", "AdaBoost", "Classical ML", "", 1, 1, [
    { key: "numEstimators", label: "Number of Stumps", type: "number", default: 50, min: 1, max: 500 },
  ], "AdaBoost.M1, binary classification via a weighted ensemble of decision stumps, iteratively reweighting misclassified examples"),

  def("gradient_boosting", "Gradient Boosting", "Classical ML", "", 1, 1, [
    { key: "taskType", label: "Task", type: "select", default: "classification", options: [
      { value: "classification", label: "Classification" },
      { value: "regression", label: "Regression" },
    ] },
    { key: "numTrees", label: "Number of Rounds", type: "number", default: 100, min: 1, max: 1000 },
    { key: "learningRate", label: "Learning Rate", type: "number", default: 0.1, min: 0.001, max: 1, step: 0.01 },
    { key: "maxDepth", label: "Max Depth of Each Tree", type: "number", default: 3, min: 1, max: 12 },
    { key: "minSamplesLeaf", label: "Min Samples in a Leaf", type: "number", default: 5, min: 1, max: 1000 },
    { key: "l2", label: "L2 Penalty on Leaf Values", type: "number", default: 1, min: 0, max: 1000, step: 0.5 },
    { key: "subsample", label: "Share of Rows per Round", type: "number", default: 1, min: 0.1, max: 1, step: 0.05, description: "Below 1 each round fits its tree to a random share of the training rows (stochastic gradient boosting)" },
    { key: "earlyStopping", label: "Early Stopping (rounds without improvement, 0 = off)", type: "number", default: 0, min: 0, max: 200, description: "Watches the loss on the validation rows (or a tenth of the training rows when there is no validation split) and keeps the best round" },
  ], "Gradient boosting (XGBoost / LightGBM style): histogram regression trees added one round at a time, each fitted to the gradient of the loss with Newton leaf values; regression, two classes, or several (softmax); early stopping on a validation set; feature importance by gain"),

  def("knn", "K-Nearest Neighbors", "Classical ML", "", 1, 1, [
    { key: "k", label: "K (neighbors)", type: "number", default: 5, min: 1, max: 100 },
    { key: "metric", label: "Distance Metric", type: "select", default: "euclidean", options: [
      { value: "euclidean", label: "Euclidean" },
      { value: "manhattan", label: "Manhattan" },
      { value: "minkowski", label: "Minkowski (custom power p)" },
      { value: "cosine", label: "Cosine" },
    ] },
    { key: "p", label: "Minkowski Power (p)", type: "number", default: 3, min: 1, max: 10, step: 1,
      description: "Only applies to Minkowski, p=1 is Manhattan, p=2 is Euclidean" },
    { key: "weighting", label: "Vote Weighting", type: "select", default: "uniform", options: [
      { value: "uniform", label: "Uniform" },
      { value: "distance", label: "Distance-weighted" },
    ] },
  ], "K-Nearest Neighbors classifier, lazy, instance-based; Euclidean/Manhattan/Minkowski/Cosine distance (categorical features contribute a mismatch term), optional distance-weighted voting. Scale numeric features first (PrepFlow's Z-score/Min-Max step) for best results."),

  def("kmeans", "K-Means", "Classical ML", "", 1, 1, [
    { key: "k", label: "Number of Clusters (K)", type: "number", default: 3, min: 1, max: 50 },
    { key: "initMethod", label: "Initialization", type: "select", default: "kmeans++", options: [
      { value: "kmeans++", label: "K-Means++" },
      { value: "random", label: "Random points" },
    ] },
    { key: "maxIterations", label: "Max Iterations", type: "number", default: 100, min: 1, max: 2000 },
    { key: "numInit", label: "Number of Restarts", type: "number", default: 10, min: 1, max: 50, description: "Runs Lloyd's algorithm this many times from different initializations and keeps the lowest-inertia result" },
  ], "K-Means clustering, Lloyd's algorithm with K-Means++ or random initialization, multiple restarts, inertia + elbow-curve (WCSS vs K) reporting. Unsupervised, the target/last column, if present, is ignored and only used for post-hoc cluster-purity reporting."),

  def("naive_bayes", "Naive Bayes", "Classical ML", "", 1, 1, [
    { key: "variant", label: "Variant", type: "select", default: "gaussian", options: [
      { value: "gaussian", label: "Gaussian (continuous features)" },
      { value: "multinomial", label: "Multinomial (count features, e.g. word counts)" },
      { value: "bernoulli", label: "Bernoulli (binary features, e.g. word present/absent)" },
    ] },
    { key: "alpha", label: "Laplace Smoothing (α)", type: "number", default: 1, min: 0, max: 100, step: 0.1, description: "Only applies to Multinomial/Bernoulli" },
  ], "Naive Bayes classifier: Gaussian, Multinomial, or Bernoulli variant, computed in log-space with optional Laplace smoothing for the discrete variants. Multi-class supported; non-numeric feature columns are dropped (encode them via PrepFlow first)."),

  def("svm", "Support Vector Machine", "Classical ML", "", 1, 1, [
    { key: "kernel", label: "Kernel", type: "select", default: "linear", options: [
      { value: "linear", label: "Linear (primal, hinge-loss GD)" },
      { value: "rbf", label: "RBF / Gaussian" },
      { value: "poly", label: "Polynomial" },
    ], description: "RBF/poly switch to a dual (kernel-matrix) SVM trained via projected gradient ascent, quadratic in dataset size" },
    { key: "gamma", label: "Gamma (RBF/poly)", type: "number", default: 0, min: 0, max: 100, step: 0.001,
      description: "0 = 'scale' (1 / number of features), the common sklearn default" },
    { key: "degree", label: "Degree (poly only)", type: "number", default: 3, min: 1, max: 10 },
    { key: "regStrength", label: "Regularization (λ)", type: "number", default: 0.01, min: 0.0001, max: 10, step: 0.001 },
    { key: "learningRate", label: "Learning Rate", type: "number", default: 0.01, min: 0.0000001, max: 5, step: 0.001 },
    { key: "iterations", label: "Iterations", type: "number", default: 1000, min: 1, max: 100000 },
  ], "Support Vector Machine, multi-class (one-vs-rest) via linear primal hinge-loss gradient descent, or RBF/polynomial kernels via dual gradient ascent, L2 regularization"),

  def("density_estimation", "Gaussian Fit / Parzen Window", "Classical ML", "", 1, 1, [
    { key: "method", label: "Method", type: "select", default: "gaussian", options: [
      { value: "gaussian", label: "Gaussian Fit (parametric)" },
      { value: "parzen", label: "Parzen Window (KDE)" },
    ] },
    { key: "epsilonPercentile", label: "Anomaly Threshold (percentile)", type: "number", default: 5, min: 0.1, max: 50, step: 0.1, description: "Rows with density below this percentile are flagged as anomalies" },
    { key: "bandwidth", label: "Bandwidth (Parzen only)", type: "number", default: 1, min: 0.01, max: 50, step: 0.01 },
  ], "Density estimation, parametric Gaussian fit (per-feature mean/variance, assumes feature independence) or non-parametric Parzen window (Gaussian KDE), with percentile-based anomaly flagging. Unsupervised; a trailing label column, if present, is used only for a post-hoc anomaly precision/recall report."),

  // Hugging Face — a pretrained transformer is not a stack of the layers above, so it has blocks of its
  // own. A graph of them is written as a Python fine-tuning script (hubGraph.ts), never run in the browser.
  def("hf_text", "Text input", "Hugging Face", "", 0, 1, [
    { key: "column", label: "Text column", type: "string", default: "", description: "The column of the dataset that holds the text." },
    { key: "maxTokens", label: "Maximum tokens", type: "number", default: 0, min: 0, max: 8192, description: "Longer texts are cut here. 0 sizes it to fit about 95% of the texts." },
  ], "A column of text, tokenized for a pretrained model"),

  // A picture encoder reads pictures, and a head on one trains in the browser (there is no LoRA script for pictures), so this block takes a
  // Pretrained model and then layers of your own.
  def("hf_image", "Picture input", "Hugging Face", "", 0, 1, [
    { key: "column", label: "Picture column", type: "string", default: "media_ref", description: "The column of the dataset that names each picture's file. A folder of pictures dropped on the Data Hub's library makes a table with one: media_ref." },
  ], "A column of pictures, each read by a pretrained picture encoder"),

  def("hf_pretrained", "Pretrained model", "Hugging Face", "", 1, 1, [
    { key: "modelId", label: "Hub model", type: "string", default: "", description: "A model id from the Hugging Face Hub. Its weights stay frozen; the adapter is what is tuned." },
  ], "A model from the Hugging Face Hub, kept frozen while an adapter is tuned"),

  def("hf_lora", "LoRA adapter", "Hugging Face", "◧", 1, 1, [
    { key: "r", label: "Rank (r)", type: "number", default: 8, min: 1, max: 256, description: "Higher ranks can learn more and train more parameters." },
    { key: "alpha", label: "Alpha", type: "number", default: 16, min: 1, max: 1024 },
    { key: "dropout", label: "Dropout", type: "slider", default: 0.05, min: 0, max: 0.5, step: 0.01 },
    { key: "targetModules", label: "Target modules", type: "string", default: "", description: "The layers to adapt, separated by commas. Empty uses the attention layers of the model's architecture." },
  ], "Low-rank adapters on a pretrained model's attention layers: the only weights that are trained, besides the task head"),

  def("hf_head", "Task head", "Hugging Face", "◎", 1, 1, [
    { key: "task", label: "Task", type: "select", default: "text-classification", options: [
      { value: "text-classification", label: "Text classification" },
      { value: "text-generation", label: "Text generation (instruction tuning)" },
      { value: "summarization", label: "Summarization" },
      { value: "translation", label: "Translation" },
    ] },
    { key: "learningRate", label: "Learning rate", type: "number", default: 0.0002, min: 0.000001, max: 1, step: 0.00001 },
  ], "What the model is tuned to do, and how fast. A classifier's classes come from the Output layer's target column"),

  // Utility
  def("comment", "Comment", "Utility", "", 0, 0, [
    { key: "text", label: "Text", type: "string", default: "Add note here..." },
  ], "Text annotation on canvas"),
  def("group_box", "Group", "Utility", "", 0, 0, [
    { key: "label", label: "Label", type: "string", default: "Group" },
    { key: "width", label: "Width", type: "number", default: 400, min: 100, max: 2000 },
    { key: "height", label: "Height", type: "number", default: 300, min: 100, max: 2000 },
  ], "Visual grouping box"),
];

// ─── Frozen layers ───────────────────────────────────────────
// A layer with weights of its own can be frozen: its weights stay as they are while the model trains.
// That is what makes a model's earlier layers a fixed base to build on — transfer learning — and it is
// a setting of the layer, so it is drawn on the card and kept with the graph.
export const WEIGHTED_LAYER_TYPES: ReadonlySet<string> = new Set([
  "dense", "embedding",
  "conv1d", "conv2d", "conv3d", "conv1d_transpose", "conv2d_transpose", "depthwise_conv2d", "separable_conv2d",
  "lstm", "gru", "simple_rnn", "batch_norm", "layer_norm",
]);

export const TRAINABLE_FIELD: FieldDef = {
  key: "trainable",
  label: "Trainable",
  type: "select",
  default: "true",
  options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }],
  description: "Off freezes the layer: its weights are kept as they are while the model trains.",
};
for (const layer of LAYER_REGISTRY) {
  if (WEIGHTED_LAYER_TYPES.has(layer.type)) layer.fields.push(TRAINABLE_FIELD);
}

/** Whether a layer is frozen. A layer whose setting was never made — a graph from before the setting — trains. */
export function isFrozen(node: { type: string; config: Record<string, string | number> }): boolean {
  return WEIGHTED_LAYER_TYPES.has(node.type) && String(node.config.trainable) === "false";
}

export function getLayerDef(type: string): LayerDef | undefined {
  return LAYER_REGISTRY.find(l => l.type === type);
}

export function getLayersByCategory(): Record<string, LayerDef[]> {
  const result: Record<string, LayerDef[]> = {};
  for (const cat of CATEGORIES) {
    result[cat] = LAYER_REGISTRY.filter(l => l.category === cat);
  }
  return result;
}

export function getDefaultConfig(type: string): Record<string, string | number> {
  const def = getLayerDef(type);
  if (!def) return {};
  const config: Record<string, string | number> = {};
  for (const f of def.fields) {
    config[f.key] = f.default;
  }
  return config;
}
