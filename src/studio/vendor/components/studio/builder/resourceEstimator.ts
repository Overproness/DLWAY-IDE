// Resource estimation: parameter counting and VRAM estimation for model builder graphs

import type { BuilderNodeData, Connection } from "./BuilderCanvas";
import { getLayerDef, isFrozen } from "./layerRegistry";
import { poolStride } from "./layerSettings";
import { inferGraphShapes } from "./shapes";

export interface LayerEstimate {
  params: number;
  outputShape: number[];
  /** The layer is frozen: its weights are kept as they are while the model trains. */
  frozen?: boolean;
}

export interface ModelEstimate {
  totalParams: number;
  /** What training changes: every parameter but those of frozen layers. */
  trainableParams: number;
  /** The parameters of frozen layers. */
  frozenParams: number;
  estimatedVRAMBytes: number;
  perLayerParams: Map<string, LayerEstimate>;
  warnings: string[];
}

// Parse a comma-separated shape string like "28,28,1" → [28, 28, 1]
function parseShape(s: string | number): number[] {
  const str = String(s);
  return str.split(",").map(v => {
    const n = parseInt(v.trim(), 10);
    return isNaN(n) ? 1 : n;
  }).filter(v => v !== 0);
}

// Product of all elements in an array
function prod(arr: number[]): number {
  return arr.reduce((a, b) => a * b, 1);
}

// Get the last dimension of a shape (feature size)
function lastDim(shape: number[]): number {
  return shape.length > 0 ? shape[shape.length - 1] : 1;
}

// Topological sort of nodes
function topoSort(nodes: BuilderNodeData[], connections: Connection[]): string[] {
  const inDeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDeg.set(n.id, 0);
    adj.set(n.id, []);
  }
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
  // Add any remaining (cycles)
  for (const n of nodes) {
    if (!order.includes(n.id)) order.push(n.id);
  }
  return order;
}

function num(v: string | number | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  return isNaN(n) ? fallback : n;
}

/**
 * Estimate parameters and VRAM for a model graph. The shapes and weight counts are the shape engine's (shapes/), which holds every rule to TensorFlow.js's own
 * answer, so the memory check, the warm-start plan, the Resources tab and the Train dialog all read exact numbers. A layer the engine cannot give a shape
 * (the model is wrong there, or upstream of it) has `outputShape: []` and no parameters, as a layer no Input reaches always had.
 */
export function estimateModelResources(nodes: BuilderNodeData[], connections: Connection[]): ModelEstimate {
  if (nodes.length === 0) return estimateByApproximation(nodes, connections);
  const report = inferGraphShapes({ nodes, connections });
  if (report.unchecked) return estimateByApproximation(nodes, connections);

  const perLayerParams = new Map<string, LayerEstimate>();
  const warnings: string[] = [];
  let totalParams = 0;
  let frozenParams = 0;
  for (const node of nodes) {
    const shapes = report.nodes.get(node.id);
    const params = shapes?.params ?? 0;
    const frozen = isFrozen(node);
    totalParams += params;
    if (frozen) frozenParams += params;
    perLayerParams.set(node.id, { params, outputShape: (shapes?.output ?? []).map((d) => d ?? 1), ...(frozen ? { frozen } : null) });
    if (node.type === "embedding" && params > 2_000_000) warnings.push(`Embedding layer has ${(params / 1e6).toFixed(1)}M params`);
  }
  if (totalParams > 50_000_000) warnings.push(`Model has ${(totalParams / 1e6).toFixed(1)}M total parameters, may be very slow in-browser`);
  // Weights, their gradients and the optimizer's state, in float32.
  return { totalParams, trainableParams: totalParams - frozenParams, frozenParams, estimatedVRAMBytes: totalParams * 4 * 3, perLayerParams, warnings };
}

/** What the estimate says when the shape engine (shapes/) has no opinion: the old, approximate walk, kept for graphs the engine does not check. */
function estimateByApproximation(
  nodes: BuilderNodeData[],
  connections: Connection[]
): ModelEstimate {
  const perLayerParams = new Map<string, LayerEstimate>();
  const warnings: string[] = [];
  let totalParams = 0;
  let frozenParams = 0;

  if (nodes.length === 0) {
    return { totalParams: 0, trainableParams: 0, frozenParams: 0, estimatedVRAMBytes: 0, perLayerParams, warnings };
  }

  // Build parent map: nodeId → list of parent node ids
  const parentMap = new Map<string, string[]>();
  for (const c of connections) {
    const parents = parentMap.get(c.toNode) || [];
    parents.push(c.fromNode);
    parentMap.set(c.toNode, parents);
  }

  const order = topoSort(nodes, connections);
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  const outputShapes = new Map<string, number[]>();

  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    const cfg = node.config;
    const def = getLayerDef(node.type);

    // Get input shape from first parent
    const parents = parentMap.get(nodeId) || [];
    const inputShape = parents.length > 0
      ? (outputShapes.get(parents[0]) || [1])
      : [1];
    const inputSize = lastDim(inputShape);

    let params = 0;
    let outShape: number[] = [...inputShape];

    switch (node.type) {
      // ── Input/Output ──
      case "input": {
        outShape = parseShape(cfg.shape || "1");
        break;
      }
      case "output":
      case "lambda": {
        outShape = [...inputShape];
        break;
      }

      // ── Core ──
      case "dense": {
        const units = num(cfg.units, 128);
        const useBias = cfg.use_bias !== "false";
        params = inputSize * units + (useBias ? units : 0);
        outShape = [...inputShape.slice(0, -1), units];
        break;
      }
      case "embedding": {
        const vocab = num(cfg.num_embeddings, 10000);
        const dim = num(cfg.embedding_dim, 256);
        params = vocab * dim;
        outShape = [...inputShape, dim];
        if (params > 2_000_000) {
          warnings.push(`Embedding layer has ${(params / 1e6).toFixed(1)}M params`);
        }
        break;
      }
      case "flatten": {
        outShape = [prod(inputShape)];
        break;
      }
      case "reshape": {
        outShape = parseShape(cfg.shape || "-1,16,16");
        break;
      }
      case "permute": {
        // Approximate: same total elements, reordered
        outShape = [...inputShape];
        break;
      }
      case "repeat_vector": {
        const n_rep = num(cfg.n, 32);
        outShape = [n_rep, ...inputShape];
        break;
      }

      // ── Convolutional ──
      case "conv1d": {
        const filters = num(cfg.out_channels, 64);
        const kernel = num(cfg.kernel_size, 3);
        params = filters * (inputSize * kernel) + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }
      case "conv2d": {
        const filters = num(cfg.out_channels, 32);
        const kernel = num(cfg.kernel_size, 3);
        const inChannels = inputSize;
        params = filters * (inChannels * kernel * kernel) + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }
      case "conv3d": {
        const filters = num(cfg.out_channels, 32);
        const kernel = num(cfg.kernel_size, 3);
        params = filters * (inputSize * kernel * kernel * kernel) + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }
      case "depthwise_conv2d": {
        const kernel = num(cfg.kernel_size, 3);
        params = inputSize * kernel * kernel + inputSize;
        outShape = [...inputShape];
        break;
      }
      case "separable_conv2d": {
        const filters = num(cfg.out_channels, 64);
        const kernel = num(cfg.kernel_size, 3);
        // Depthwise + pointwise
        params = inputSize * kernel * kernel + inputSize * filters + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }
      case "conv2d_transpose": {
        const filters = num(cfg.out_channels, 64);
        const kernel = num(cfg.kernel_size, 3);
        params = inputSize * filters * kernel * kernel + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }
      case "conv1d_transpose": {
        const filters = num(cfg.out_channels, 64);
        const kernel = num(cfg.kernel_size, 3);
        params = inputSize * filters * kernel + filters;
        outShape = [...inputShape.slice(0, -1), filters];
        break;
      }

      // ── Recurrent ──
      case "lstm": {
        const hidden = num(cfg.hidden_size, 128);
        const nLayers = num(cfg.num_layers, 1);
        const bidir = cfg.bidirectional === "true" ? 2 : 1;
        // First layer
        params = 4 * ((inputSize + hidden) * hidden + hidden);
        // Additional layers
        for (let i = 1; i < nLayers; i++) {
          params += 4 * ((hidden * bidir + hidden) * hidden + hidden);
        }
        params *= bidir;
        outShape = [hidden * bidir];
        break;
      }
      case "gru": {
        const hidden = num(cfg.hidden_size, 128);
        const nLayers = num(cfg.num_layers, 1);
        const bidir = cfg.bidirectional === "true" ? 2 : 1;
        params = 3 * ((inputSize + hidden) * hidden + hidden);
        for (let i = 1; i < nLayers; i++) {
          params += 3 * ((hidden * bidir + hidden) * hidden + hidden);
        }
        params *= bidir;
        outShape = [hidden * bidir];
        break;
      }
      case "simple_rnn": {
        const hidden = num(cfg.hidden_size, 64);
        const nLayers = num(cfg.num_layers, 1);
        params = (inputSize + hidden) * hidden + hidden;
        for (let i = 1; i < nLayers; i++) {
          params += (hidden + hidden) * hidden + hidden;
        }
        outShape = [hidden];
        break;
      }
      case "bidirectional": {
        const hidden = num(cfg.hidden_size, 128);
        const rnnType = cfg.rnn_type || "lstm";
        const gates = rnnType === "gru" ? 3 : 4;
        params = 2 * gates * ((inputSize + hidden) * hidden + hidden);
        outShape = [hidden * 2];
        break;
      }
      case "time_distributed": {
        const units = num(cfg.units, 64);
        params = inputSize * units + units;
        outShape = [...inputShape.slice(0, -1), units];
        break;
      }

      // ── Attention / Transformer ──
      case "multi_head_attention":
      case "self_attention":
      case "cross_attention": {
        const embedDim = num(cfg.embed_dim, 512);
        // Q, K, V projections from the input's features, and the output projection (as the browser builds them)
        params = 3 * (inputSize * embedDim + embedDim) + embedDim * embedDim + embedDim;
        outShape = [...inputShape.slice(0, -1), embedDim];
        break;
      }
      case "positional_encoding": {
        // No trainable params (sinusoidal)
        const dModel = num(cfg.d_model, 512);
        outShape = [...inputShape.slice(0, -1), dModel];
        break;
      }
      case "transformer_encoder": {
        const dModel = num(cfg.d_model, 512);
        const nhead = num(cfg.nhead, 8);
        const nLayers = num(cfg.num_layers, 6);
        const dimFF = num(cfg.dim_feedforward, 2048);
        // Per layer: MHA + 2 LayerNorms + FFN(2 dense)
        const mhaParams = 4 * (dModel * dModel + dModel);
        const ffnParams = dModel * dimFF + dimFF + dimFF * dModel + dModel;
        const lnParams = 4 * dModel; // 2 LayerNorms
        params = nLayers * (mhaParams + ffnParams + lnParams);
        outShape = [...inputShape.slice(0, -1), dModel];
        if (params > 10_000_000) {
          warnings.push(`Transformer Encoder has ${(params / 1e6).toFixed(1)}M params`);
        }
        break;
      }
      case "transformer_decoder": {
        const dModel = num(cfg.d_model, 512);
        const nLayers = num(cfg.num_layers, 6);
        const dimFF = num(cfg.dim_feedforward, 2048);
        // Self-attn + cross-attn + FFN + 3 LNs
        const attnParams = 2 * 4 * (dModel * dModel + dModel);
        const ffnParams = dModel * dimFF + dimFF + dimFF * dModel + dModel;
        const lnParams = 6 * dModel;
        params = nLayers * (attnParams + ffnParams + lnParams);
        outShape = [...inputShape.slice(0, -1), dModel];
        break;
      }
      case "feed_forward": {
        const dModel = num(cfg.d_model, 512);
        const dFF = num(cfg.d_ff, 2048);
        params = dModel * dFF + dFF + dFF * dModel + dModel;
        outShape = [...inputShape.slice(0, -1), dModel];
        break;
      }

      // ── Normalization ──
      case "batch_norm": {
        const features = num(cfg.num_features, 64);
        params = 4 * features; // gamma, beta, running mean, running var
        outShape = [...inputShape];
        break;
      }
      case "layer_norm": {
        const normShape = parseShape(cfg.normalized_shape || "512");
        params = 2 * prod(normShape); // gamma + beta
        outShape = [...inputShape];
        break;
      }
      case "group_norm": {
        const channels = num(cfg.num_channels, 64);
        params = 2 * channels;
        outShape = [...inputShape];
        break;
      }
      case "instance_norm": {
        const features = num(cfg.num_features, 64);
        params = 2 * features;
        outShape = [...inputShape];
        break;
      }
      case "rms_norm": {
        const normShape = parseShape(cfg.normalized_shape || "512");
        params = prod(normShape); // only gamma
        outShape = [...inputShape];
        break;
      }

      // ── Zero-param layers ──
      case "dropout":
      case "spatial_dropout1d":
      case "spatial_dropout2d":
      case "alpha_dropout":
      case "relu":
      case "leaky_relu":
      case "gelu":
      case "silu":
      case "sigmoid":
      case "tanh_act":
      case "mish":
      case "softmax": {
        outShape = [...inputShape];
        break;
      }

      // ── Pooling ──
      case "max_pool1d":
      case "avg_pool1d": {
        const stride = poolStride(cfg);
        outShape = inputShape.length > 1
          ? [Math.max(1, Math.floor(inputShape[0] / stride)), ...inputShape.slice(1)]
          : inputShape;
        break;
      }
      case "max_pool2d":
      case "avg_pool2d": {
        const stride = poolStride(cfg);
        outShape = inputShape.length > 2
          ? [Math.max(1, Math.floor(inputShape[0] / stride)), Math.max(1, Math.floor(inputShape[1] / stride)), ...inputShape.slice(2)]
          : inputShape;
        break;
      }
      case "global_avg_pool2d":
      case "global_max_pool2d": {
        outShape = [inputSize];
        break;
      }
      case "adaptive_avg_pool2d": {
        const outputSize = parseShape(cfg.output_size || "1,1");
        outShape = [...outputSize, inputSize];
        break;
      }

      // ── Merge/Split ──
      case "add":
      case "multiply": {
        outShape = [...inputShape];
        break;
      }
      case "concatenate": {
        // Approximate: double the last dim if 2 inputs
        outShape = [...inputShape.slice(0, -1), inputSize * Math.max(parents.length, 2)];
        break;
      }

      default: {
        outShape = [...inputShape];
        break;
      }
    }

    totalParams += params;
    const frozen = isFrozen(node);
    if (frozen) frozenParams += params;
    perLayerParams.set(nodeId, { params, outputShape: outShape, ...(frozen ? { frozen } : null) });
    outputShapes.set(nodeId, outShape);
  }

  // VRAM estimate: params * 4 bytes (float32) * 3 (weights + gradients + optimizer state)
  const estimatedVRAMBytes = totalParams * 4 * 3;

  if (totalParams > 50_000_000) {
    warnings.push(`Model has ${(totalParams / 1e6).toFixed(1)}M total parameters, may be very slow in-browser`);
  }

  return {
    totalParams,
    trainableParams: totalParams - frozenParams,
    frozenParams,
    estimatedVRAMBytes,
    perLayerParams,
    warnings,
  };
}

// ─── Code-based estimation: parse TF.js code strings ─────────────────────────

interface ParsedLayer {
  type: string;
  config: Record<string, string | number>;
}

/**
 * Parse a JS object literal string like `{ units: 128, inputShape: [784] }`
 * into a simple key-value map. Handles nested arrays for inputShape.
 */
function parseConfigObject(configStr: string): Record<string, string | number> {
  const cfg: Record<string, string | number> = {};
  // Match key: value pairs (handles arrays like [784], [28,28,1])
  const pairRegex = /(\w+)\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*"|\d+\.?\d*|true|false)/g;
  let m;
  while ((m = pairRegex.exec(configStr)) !== null) {
    const key = m[1];
    const val = m[2];
    // Strip quotes
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      cfg[key] = val.slice(1, -1);
    } else if (val.startsWith("[")) {
      // Convert array to comma-separated string for parseShape compatibility
      cfg[key] = val.replace(/[\[\]\s]/g, "");
    } else if (val === "true" || val === "false") {
      cfg[key] = val;
    } else {
      cfg[key] = parseFloat(val);
    }
  }
  return cfg;
}

/**
 * Extract TF.js layer calls from source code.
 * Supports patterns:
 *   tf.layers.dense({ units: 128, inputShape: [784] })
 *   tf.sequential({ layers: [ tf.layers.dense({...}), ... ] })
 *   model.add(tf.layers.dense({...}))
 */
function parseLayersFromCode(code: string): ParsedLayer[] {
  const layers: ParsedLayer[] = [];

  // Pattern: tf.layers.<type>({ ... })
  const layerCallRegex = /tf\.layers\.(\w+)\s*\(\s*\{([^}]*)\}\s*\)/g;
  let match;
  while ((match = layerCallRegex.exec(code)) !== null) {
    const type = match[1];
    const config = parseConfigObject(match[2]);
    layers.push({ type, config });
  }

  return layers;
}

/** Map TF.js layer API names to our internal node types */
function mapTFLayerType(tfType: string): string {
  const mapping: Record<string, string> = {
    dense: "dense",
    conv2d: "conv2d",
    conv1d: "conv1d",
    conv3d: "conv3d",
    depthwiseConv2d: "depthwise_conv2d",
    separableConv2d: "separable_conv2d",
    conv2dTranspose: "conv2d_transpose",
    lstm: "lstm",
    gru: "gru",
    simpleRNN: "simple_rnn",
    bidirectional: "bidirectional",
    batchNormalization: "batch_norm",
    layerNormalization: "layer_norm",
    dropout: "dropout",
    flatten: "flatten",
    reshape: "reshape",
    embedding: "embedding",
    maxPooling2d: "max_pool2d",
    averagePooling2d: "avg_pool2d",
    maxPooling1d: "max_pool1d",
    averagePooling1d: "avg_pool1d",
    globalAveragePooling2d: "global_avg_pool2d",
    globalMaxPooling2d: "global_max_pool2d",
    activation: "relu", // will be overridden if activation param exists
    softmax: "softmax",
    concatenate: "concatenate",
    add: "add",
    multiply: "multiply",
  };
  return mapping[tfType] || tfType;
}

/** Map TF.js config keys to our internal config keys */
function mapTFConfig(tfType: string, tfConfig: Record<string, string | number>): Record<string, string | number> {
  const cfg: Record<string, string | number> = {};

  // units → units
  if (tfConfig.units !== undefined) cfg.units = tfConfig.units;
  // filters → out_channels
  if (tfConfig.filters !== undefined) cfg.out_channels = tfConfig.filters;
  // kernelSize → kernel_size
  if (tfConfig.kernelSize !== undefined) cfg.kernel_size = tfConfig.kernelSize;
  // inputShape → shape (for input-like layers)
  if (tfConfig.inputShape !== undefined) cfg.shape = String(tfConfig.inputShape);
  // strides → stride
  if (tfConfig.strides !== undefined) cfg.stride = tfConfig.strides;
  // rate → rate (dropout)
  if (tfConfig.rate !== undefined) cfg.rate = tfConfig.rate;
  // inputDim/outputDim for embedding
  if (tfConfig.inputDim !== undefined) cfg.num_embeddings = tfConfig.inputDim;
  if (tfConfig.outputDim !== undefined) cfg.embedding_dim = tfConfig.outputDim;
  // useBias
  if (tfConfig.useBias !== undefined) cfg.use_bias = String(tfConfig.useBias);
  // recurrent layers
  if (tfConfig.units !== undefined && (tfType === "lstm" || tfType === "gru" || tfType === "simpleRNN")) {
    cfg.hidden_size = tfConfig.units;
  }
  // returnSequences doesn't affect params, skip

  return cfg;
}

/**
 * Estimate model resources from a TF.js code string.
 * Parses layer calls, builds a synthetic sequential graph, and runs through estimateModelResources.
 */
export function estimateFromCode(code: string): ModelEstimate {
  const parsedLayers = parseLayersFromCode(code);

  if (parsedLayers.length === 0) {
    return { totalParams: 0, trainableParams: 0, frozenParams: 0, estimatedVRAMBytes: 0, perLayerParams: new Map(), warnings: [] };
  }

  // Build synthetic nodes and connections for a sequential model
  const nodes: BuilderNodeData[] = [];
  const connections: Connection[] = [];

  // Find the inputShape from the first layer that has one
  let inputShape = "784"; // default
  for (const layer of parsedLayers) {
    if (layer.config.inputShape !== undefined) {
      inputShape = String(layer.config.inputShape);
      break;
    }
  }

  // Add an input node
  const inputId = "__input__";
  nodes.push({
    id: inputId,
    type: "input",
    x: 0, y: 0,
    config: { shape: inputShape },
  } as BuilderNodeData);

  let prevId = inputId;
  parsedLayers.forEach((layer, i) => {
    const nodeId = `__code_layer_${i}__`;
    const internalType = mapTFLayerType(layer.type);
    const internalConfig = mapTFConfig(layer.type, layer.config);

    nodes.push({
      id: nodeId,
      type: internalType,
      x: 0, y: (i + 1) * 80,
      config: internalConfig,
    } as BuilderNodeData);

    connections.push({ id: `__conn_${i}__`, fromNode: prevId, toNode: nodeId, fromPort: 0, toPort: 0 });
    prevId = nodeId;
  });

  return estimateModelResources(nodes, connections);
}

/** Format a number with commas: 1234567 → "1,234,567" */
export function formatNumber(n: number): string {
  return n.toLocaleString();
}

/** Format bytes to human-readable: 15000000 → "14.3 MB" */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

/**
 * Get status color class based on estimated VRAM vs available memory.
 * Returns "green" | "yellow" | "red"
 */
export function getResourceStatus(
  estimatedVRAM: number,
  availableMemory: number
): "green" | "yellow" | "red" {
  if (availableMemory <= 0) {
    // If we don't know available memory, base it on absolute size
    if (estimatedVRAM > 500_000_000) return "red";
    if (estimatedVRAM > 100_000_000) return "yellow";
    return "green";
  }
  const ratio = estimatedVRAM / availableMemory;
  if (ratio > 0.8) return "red";
  if (ratio > 0.5) return "yellow";
  return "green";
}
