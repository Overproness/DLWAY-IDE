// Starting a training run from the weights of a model that was already trained.
//
// A layer is matched to a layer of the saved model by name: the generated code names every weighted
// layer after its node (`layerName`), so a model trained from a graph can be matched to that graph
// again however the graph has been edited since. A layer that is new, or whose weights are another
// shape — a head swapped for one with more classes — starts from its initializer instead.
//
// `planWarmStart` says which is which before anything runs, from the saved model's topology and the
// shapes the builder infers. The run itself decides again, from the real weights, and reports what it
// did (the `warmStart` metrics report in tfCodeGenerator.ts); the two agree wherever the builder's
// parameter counts do, which is the case for every layer type but the exotic few.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { WEIGHTED_LAYER_TYPES } from "./layerRegistry";
import type { ModelEstimate } from "./resourceEstimator";
import type { BuilderNodeData, ModelGraph } from "./types";

/** The name a weighted layer is given in generated code — stable for the node, valid as a TF.js layer name. */
export function layerName(node: Pick<BuilderNodeData, "id">): string {
  return `L_${node.id.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

/** TF.js's own class name for each weighted layer type. */
const CLASS_OF: Record<string, string> = {
  dense: "Dense",
  embedding: "Embedding",
  conv1d: "Conv1D",
  conv2d: "Conv2D",
  conv3d: "Conv3D",
  conv1d_transpose: "Conv1DTranspose",
  conv2d_transpose: "Conv2DTranspose",
  depthwise_conv2d: "DepthwiseConv2D",
  separable_conv2d: "SeparableConv2D",
  lstm: "LSTM",
  gru: "GRU",
  simple_rnn: "SimpleRNN",
  batch_norm: "BatchNormalization",
  layer_norm: "LayerNormalization",
};

export interface SavedLayer {
  name: string;
  className: string;
  /** The weights it holds, by name and shape. */
  weights: { name: string; shape: number[] }[];
  size: number;
}

const product = (shape: readonly number[]) => shape.reduce((total, size) => total * size, 1);

/** The layers a saved model holds that have weights, read from its topology and weight list. */
export function savedLayers(model: Pick<ModelArtifactFile, "topology" | "weightSpecs">): SavedLayer[] {
  const topology = model.topology as { modelTopology?: unknown; config?: unknown } | null | undefined;
  const root = (topology?.modelTopology ?? topology) as { config?: unknown } | null | undefined;
  const config = root?.config as { layers?: unknown } | unknown[] | undefined;
  const entries = Array.isArray(config) ? config : Array.isArray((config as { layers?: unknown } | undefined)?.layers) ? ((config as { layers: unknown[] }).layers) : [];
  const layers: SavedLayer[] = [];
  for (const entry of entries as { class_name?: unknown; config?: { name?: unknown } }[]) {
    const name = typeof entry?.config?.name === "string" ? entry.config.name : null;
    if (!name) continue;
    const weights = model.weightSpecs.filter((spec) => spec.name.startsWith(`${name}/`)).map((spec) => ({ name: spec.name, shape: [...spec.shape] }));
    if (weights.length === 0) continue;
    layers.push({ name, className: String(entry.class_name ?? ""), weights, size: weights.reduce((total, weight) => total + product(weight.shape), 0) });
  }
  return layers;
}

export interface WarmStartRow {
  nodeId: string;
  layer: string;
  status: "warm" | "cold";
  /** Why a layer starts fresh; null for a warm one. */
  reason: string | null;
}

export interface WarmStartPlan {
  rows: WarmStartRow[];
  warm: number;
  cold: number;
  /** Layers of the saved model that no layer of this graph matches: their weights are left behind. */
  leftBehind: string[];
}

const lastDim = (shape: readonly number[] | undefined) => (shape && shape.length > 0 ? shape[shape.length - 1] : undefined);

/** Which weighted layers of `graph` would start from `saved` and which would start fresh. */
export function planWarmStart(graph: ModelGraph, estimate: ModelEstimate | null, saved: Pick<ModelArtifactFile, "topology" | "weightSpecs">): WarmStartPlan {
  const held = savedLayers(saved);
  const byName = new Map(held.map((layer) => [layer.name, layer]));
  const feeds = new Map<string, string>();
  for (const connection of graph.connections) if (!feeds.has(connection.toNode)) feeds.set(connection.toNode, connection.fromNode);

  const rows: WarmStartRow[] = [];
  const used = new Set<string>();
  for (const node of graph.nodes) {
    if (!WEIGHTED_LAYER_TYPES.has(node.type)) continue;
    const layer = estimate?.perLayerParams.get(node.id);
    // A layer that holds nothing (no Input reaches it) is not part of the model that is trained.
    if (estimate && (!layer || layer.params === 0)) continue;
    const name = layerName(node);
    const match = byName.get(name);
    const cold = (reason: string): WarmStartRow => ({ nodeId: node.id, layer: name, status: "cold", reason });
    if (!match) {
      rows.push(cold("a new layer, the saved model has none by this name"));
      continue;
    }
    used.add(name);
    if (match.className !== CLASS_OF[node.type]) {
      rows.push(cold(`it was a ${match.className} layer, and is now a different kind`));
      continue;
    }
    const input = lastDim(estimate?.perLayerParams.get(feeds.get(node.id) ?? "")?.outputShape);
    let changed: string | null = null;
    if (node.type === "dense") {
      const kernel = match.weights.find((weight) => weight.name.endsWith("/kernel"))?.shape;
      const units = Number(node.config.units) || 128;
      if (kernel && (kernel[1] !== units || (input !== undefined && kernel[0] !== input))) changed = `its shape changed (${kernel[0]} → ${kernel[1]} before, ${input ?? "?"} → ${units} now)`;
    } else if (node.type === "batch_norm" || node.type === "layer_norm") {
      const width = match.weights[0]?.shape[0];
      if (input !== undefined && width !== undefined && width !== input) changed = `it normalised ${width} features, and now ${input}`;
    } else if (layer && match.size !== layer.params) {
      changed = `its size changed (${match.size.toLocaleString()} weights before, ${layer.params.toLocaleString()} now)`;
    }
    rows.push(changed ? cold(changed) : { nodeId: node.id, layer: name, status: "warm", reason: null });
  }
  return { rows, warm: rows.filter((row) => row.status === "warm").length, cold: rows.filter((row) => row.status === "cold").length, leftBehind: held.filter((layer) => !used.has(layer.name)).map((layer) => layer.name) };
}

// ─── In generated code ──────────────────────────────────────────────────────

/** The lines that copy a saved model's weights into the layers that match it and report which did not.
 *  The saved model reaches the run as `dlwayStartModel`, which the Run button supplies, as it does the
 *  rows (`hubData`); a script run anywhere else says so and trains from random weights. */
export function startingWeightsLines(name: string): string[] {
  return [
    "// ─── Starting weights ───────────────────────────────────────────────────────",
    "// Training begins from a saved model: a layer that has a layer of the same name and the same weight",
    "// shapes in it starts from that layer's weights, every other layer from its initializer.",
    `const __startName = ${JSON.stringify(name)};`,
    "const __startModel = typeof dlwayStartModel !== 'undefined' ? dlwayStartModel : null;",
    "if (!__startModel) {",
    "  console.warn('[warn] This model starts from \"' + __startName + '\", which was not supplied, so training starts from random weights.');",
    "} else {",
    "  const __base = await dlway.loadModelArtifact(__startModel);",
    "  const __warm = [], __cold = [];",
    "  for (const layer of model.layers) {",
    "    const mine = layer.getWeights();",
    "    if (mine.length === 0) continue;",
    "    let source = null;",
    "    try { source = __base.getLayer(layer.name); } catch (e) { source = null; }",
    "    const theirs = source ? source.getWeights() : [];",
    "    const fits = !!source && source.getClassName() === layer.getClassName() && mine.length === theirs.length && mine.every((w, i) => w.shape.join(',') === theirs[i].shape.join(','));",
    "    if (fits) { layer.setWeights(theirs); __warm.push(layer.name); } else { __cold.push(layer.name); }",
    "  }",
    "  __base.dispose();",
    "  console.log(`Starting from \"${__startName}\": ${__warm.length} layer(s) take its weights, ${__cold.length} start fresh${__cold.length ? ' (' + __cold.join(', ') + ')' : ''}`);",
    "  dlway.reportMetrics({ kind: 'warmStart', from: __startName, warm: __warm, cold: __cold });",
    "}",
    "",
  ];
}
