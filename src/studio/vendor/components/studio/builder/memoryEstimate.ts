// What a training run needs in memory, layer by layer — and what would lower it.
//
// The figure has two parts:
//   Parameters   Each is held three times while training: the weight, its gradient and a slot of
//                optimizer state. The same whatever the batch size. A frozen layer's weights are
//                held once: nothing is learned for them, so there is no gradient and no state.
//   Activations  What every layer puts out for one batch is kept for the backward pass, and a
//                gradient of the same size comes back through it. Grows with the batch size. With
//                layers frozen, a gradient comes back only through the layers that train or have
//                one above them; a frozen layer with nothing training above it keeps its output only
//                if the layer after it trains, and nothing otherwise.
// It is an estimate from the shapes the builder infers. A backend adds overhead of its own and can
// free some of this early, so it is a guide to what fits, not a measurement.
//
// The fixes are found by trying them: each candidate edit is applied to a copy of the graph and
// the estimate is run again, so a saving shown is the saving this model would get.

import { getDefaultConfig, getLayerDef } from "./layerRegistry";
import { insertOnConnection, reachableFromInputs } from "./graph";
import { estimateModelResources, type ModelEstimate } from "./resourceEstimator";
import type { BuilderNodeData, ModelGraph } from "./types";

const FLOAT_BYTES = 4;
/** The weight, its gradient, and one slot of optimizer state. */
const PARAMETER_COPIES = 3;
/** The value kept for the backward pass, and the gradient that comes back through it. */
const ACTIVATION_COPIES = 2;

export interface LayerMemory {
  id: string;
  parameterBytes: number;
  activationBytes: number;
  bytes: number;
}

export interface MemoryEstimate {
  batchSize: number;
  parameterBytes: number;
  activationBytes: number;
  totalBytes: number;
  /** The layers that hold anything, heaviest first. */
  layers: LayerMemory[];
}

const product = (shape: readonly number[]) => shape.reduce((total, size) => total * Math.max(1, size), 1);

/** Values a layer holds for one sample while training. Most layers hold what they put out; a layer
 *  that works through a sequence or contains several sub-layers holds more than its output shows. */
function heldValues(node: BuilderNodeData, input: readonly number[], output: readonly number[]): number {
  const setting = (key: string, fallback: number) => Number(node.config[key]) || fallback;
  // How many positions the layer works through: everything but the feature size.
  const steps = Math.max(1, product(input.slice(0, -1)));
  switch (node.type) {
    case "lstm":
    case "gru":
    case "simple_rnn":
    case "bidirectional": {
      const directions = node.type === "bidirectional" || node.config.bidirectional === "true" ? 2 : 1;
      const gates = node.type === "gru" || node.config.rnn_type === "gru" ? 3 : node.type === "simple_rnn" ? 1 : 4;
      // Every step's state and gate values are kept, to back-propagate through time.
      return steps * setting("hidden_size", 128) * (gates + 1) * setting("num_layers", 1) * directions;
    }
    case "transformer_encoder":
    case "transformer_decoder": {
      const width = setting("d_model", 512);
      const attentions = node.type === "transformer_decoder" ? 2 : 1;
      // Per block: the attention weights (heads × steps²) and output, the feed-forward layer, and the normalised sums.
      const block = attentions * (setting("nhead", 8) * steps * steps + steps * width) + steps * setting("dim_feedforward", 2048) + steps * width * 3;
      return setting("num_layers", 6) * block;
    }
    case "multi_head_attention":
    case "self_attention":
    case "cross_attention":
      return setting("num_heads", 8) * steps * steps + steps * setting("embed_dim", 512) * 2;
    case "feed_forward":
      return steps * (setting("d_ff", 2048) + setting("d_model", 512));
    default:
      return product(output);
  }
}

/** The memory a run of `graph` needs at `batchSize`, from the shapes and parameter counts in `estimate`. */
export function estimateTrainingMemory(graph: ModelGraph, estimate: ModelEstimate, batchSize: number): MemoryEstimate {
  const batch = Math.max(1, Math.floor(batchSize) || 1);
  const reached = reachableFromInputs(graph);
  const firstInput = new Map<string, string>();
  for (const connection of graph.connections) {
    if (!firstInput.has(connection.toNode)) firstInput.set(connection.toNode, connection.fromNode);
  }

  // Where a gradient flows, once anything is frozen: through each layer that trains and everything below it.
  const anyFrozen = [...estimate.perLayerParams.values()].some((layer) => layer.frozen);
  const trains = (id: string) => {
    const layer = estimate.perLayerParams.get(id);
    return !!layer && layer.params > 0 && !layer.frozen;
  };
  const children = new Map<string, string[]>();
  for (const connection of graph.connections) children.set(connection.fromNode, [...(children.get(connection.fromNode) ?? []), connection.toNode]);
  const flows = new Set<string>();
  if (anyFrozen) {
    const stack = graph.nodes.filter((node) => trains(node.id)).map((node) => node.id);
    while (stack.length) {
      const id = stack.pop()!;
      if (flows.has(id)) continue;
      flows.add(id);
      stack.push(...(children.get(id) ?? []));
    }
  }

  const layers: LayerMemory[] = [];
  let parameterBytes = 0;
  let activationBytes = 0;
  for (const node of graph.nodes) {
    const layer = estimate.perLayerParams.get(node.id);
    const def = getLayerDef(node.type);
    if (!layer || !def) continue;
    const ownParameters = layer.params * FLOAT_BYTES * (layer.frozen ? 1 : PARAMETER_COPIES);
    // A tensor passes through layers an Input reaches; a head, a loss or an optimizer holds none of its own.
    const holdsTensor = reached.has(node.id) && def.category !== "Utility" && def.category !== "Loss" && def.category !== "Optimizer" && node.type !== "output";
    let ownActivations = 0;
    if (holdsTensor) {
      const source = firstInput.get(node.id);
      const input = (source && estimate.perLayerParams.get(source)?.outputShape) || layer.outputShape;
      // The input batch itself is data: nothing flows back into it.
      const copies = node.type === "input" ? 1 : !anyFrozen || flows.has(node.id) ? ACTIVATION_COPIES : (children.get(node.id) ?? []).some(trains) ? 1 : 0;
      ownActivations = heldValues(node, input, layer.outputShape) * batch * FLOAT_BYTES * copies;
    }
    parameterBytes += ownParameters;
    activationBytes += ownActivations;
    if (ownParameters + ownActivations > 0) layers.push({ id: node.id, parameterBytes: ownParameters, activationBytes: ownActivations, bytes: ownParameters + ownActivations });
  }
  layers.sort((a, b) => b.bytes - a.bytes);
  return { batchSize: batch, parameterBytes, activationBytes, totalBytes: parameterBytes + activationBytes, layers };
}

/** The estimate for a graph as it is, shapes and all. */
export function memoryOf(graph: ModelGraph, batchSize: number): MemoryEstimate {
  return estimateTrainingMemory(graph, estimateModelResources(graph.nodes, graph.connections), batchSize);
}

// ─── A budget ───────────────────────────────────────────────────────────────

const GIB = 1024 ** 3;

/** The memory to plan a browser run within when the person has not said: half of what the browser
 *  reports for the device (it reports 8 GB at most), and 2 GB when it reports nothing. A browser
 *  does not say how much memory the GPU has, so this is an assumption and is labelled as one. */
export function assumedBrowserBudgetBytes(deviceMemoryGb: number | undefined): number {
  const reported = typeof deviceMemoryGb === "number" && deviceMemoryGb > 0 ? Math.min(deviceMemoryGb, 8) : 4;
  return (reported / 2) * GIB;
}

// ─── What would lower it ────────────────────────────────────────────────────

export type MemoryFix =
  | { id: string; kind: "batch"; from: number; to: number; savingBytes: number }
  | { id: string; kind: "units"; nodeId: string; from: number; to: number; savingBytes: number }
  /** A 2×2 pooling layer put on the connection into a Flatten. */
  | { id: string; kind: "pool"; connectionId: string; flattenId: string; savingBytes: number };

/** A saving smaller than this share of the total is not worth a suggestion. */
const WORTHWHILE = 0.03;
/** A fix is sized to bring the run this far inside the budget, not merely onto it. */
const HEADROOM = 0.9;
const MAX_FIXES = 4;

function powerOfTwoAtMost(value: number): number {
  return 2 ** Math.floor(Math.log2(Math.max(1, value)));
}

/** The graph and batch size with `fixes` applied. `newIds` supplies ids for a layer a fix adds. */
export function applyMemoryFixes(graph: ModelGraph, batchSize: number, fixes: readonly MemoryFix[], newIds: () => { node: string; connection: string }): { graph: ModelGraph; batchSize: number } {
  let next = graph;
  let batch = batchSize;
  for (const fix of fixes) {
    if (fix.kind === "batch") {
      batch = fix.to;
    } else if (fix.kind === "units") {
      next = { nodes: next.nodes.map((node) => (node.id === fix.nodeId ? { ...node, config: { ...node.config, units: fix.to } } : node)), connections: next.connections };
    } else {
      const ids = newIds();
      const pool: BuilderNodeData = { id: ids.node, type: "max_pool2d", x: 0, y: 0, config: { ...getDefaultConfig("max_pool2d") } };
      next = insertOnConnection(next, fix.connectionId, pool, ids.connection) ?? next;
    }
  }
  return { graph: next, batchSize: batch };
}

let trial = 0;
const trialIds = () => ({ node: `__memory_trial_${++trial}`, connection: `__memory_trial_link_${trial}` });

/** The total with one or more fixes applied, without changing anything. */
export function memoryWithFixes(graph: ModelGraph, batchSize: number, fixes: readonly MemoryFix[]): MemoryEstimate {
  const tried = applyMemoryFixes(graph, batchSize, fixes, trialIds);
  return memoryOf(tried.graph, tried.batchSize);
}

/** Whether anything after `id` holds parameters: a Dense that nothing weighted follows is the model's
 *  output, and its width is the number of classes — not something to shrink. */
function feedsWeightedLayer(graph: ModelGraph, estimate: ModelEstimate, id: string): boolean {
  const seen = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const current = stack.pop()!;
    for (const connection of graph.connections) {
      if (connection.fromNode !== current || seen.has(connection.toNode)) continue;
      if ((estimate.perLayerParams.get(connection.toNode)?.params ?? 0) > 0) return true;
      seen.add(connection.toNode);
      stack.push(connection.toNode);
    }
  }
  return false;
}

/** Edits that would lower what a run needs, largest saving first. With a budget, each is sized to
 *  bring the run inside it on its own where it can; savings are measured, not guessed. */
export function suggestMemoryFixes(graph: ModelGraph, batchSize: number, budgetBytes: number | null): MemoryFix[] {
  const estimate = estimateModelResources(graph.nodes, graph.connections);
  const now = estimateTrainingMemory(graph, estimate, batchSize);
  if (now.totalBytes === 0) return [];
  const goal = budgetBytes === null ? null : budgetBytes * HEADROOM;
  const saved = (fix: MemoryFix) => now.totalBytes - memoryWithFixes(graph, batchSize, [fix]).totalBytes;
  /** The first of `candidates` (mildest first) that reaches the goal by itself. When none does, a
   *  moderate one — `otherwise` — since fixes are meant to be combined, not one made drastic. */
  const sized = <T extends MemoryFix>(candidates: T[], otherwise: number): T | null => {
    if (candidates.length === 0) return null;
    const measured = candidates.map((fix) => ({ ...fix, savingBytes: saved(fix) }));
    return measured.find((fix) => goal !== null && now.totalBytes - fix.savingBytes <= goal) ?? measured[Math.min(otherwise, measured.length - 1)];
  };
  const fixes: MemoryFix[] = [];
  const reached = reachableFromInputs(graph);

  // Narrower hidden Dense layers.
  const dense = graph.nodes
    .filter((node) => node.type === "dense" && reached.has(node.id) && feedsWeightedLayer(graph, estimate, node.id))
    .map((node) => ({ node, units: Number(node.config.units) || 0 }))
    .filter(({ units }) => units >= 64);
  const narrowed: MemoryFix[] = [];
  for (const { node, units } of dense) {
    const widths = [2, 4, 8, 16].map((divisor) => Math.max(16, powerOfTwoAtMost(units / divisor))).filter((width, index, all) => width < units && all.indexOf(width) === index);
    const fix = sized(widths.map((to) => ({ id: `units:${node.id}`, kind: "units" as const, nodeId: node.id, from: units, to, savingBytes: 0 })), 1);
    if (fix) narrowed.push(fix);
  }
  fixes.push(...narrowed.sort((a, b) => b.savingBytes - a.savingBytes).slice(0, 2));

  // A smaller batch.
  const batch = Math.max(1, Math.floor(batchSize) || 1);
  const sizes: number[] = [];
  for (let size = powerOfTwoAtMost(batch / 2); size >= 1 && size < batch; size = Math.floor(size / 2)) sizes.push(size);
  const smaller = sized(sizes.map((to) => ({ id: "batch", kind: "batch" as const, from: batch, to, savingBytes: 0 })), 0);
  if (smaller) fixes.push(smaller);

  // Pooling before a Flatten that still has width and height to give up.
  for (const node of graph.nodes) {
    if (node.type !== "flatten" || !reached.has(node.id)) continue;
    const incoming = graph.connections.filter((connection) => connection.toNode === node.id);
    const shape = incoming.length === 1 ? estimate.perLayerParams.get(incoming[0].fromNode)?.outputShape : undefined;
    if (!shape || shape.length < 3 || shape[0] < 4 || shape[1] < 4) continue;
    const fix: MemoryFix = { id: `pool:${incoming[0].id}`, kind: "pool", connectionId: incoming[0].id, flattenId: node.id, savingBytes: 0 };
    fixes.push({ ...fix, savingBytes: saved(fix) });
  }

  return fixes
    .filter((fix) => fix.savingBytes >= now.totalBytes * WORTHWHILE)
    .sort((a, b) => b.savingBytes - a.savingBytes)
    .slice(0, MAX_FIXES);
}

/** The fixes to tick to begin with: from the largest saving down, until the run fits the budget. */
export function fixesToFit(graph: ModelGraph, batchSize: number, fixes: readonly MemoryFix[], budgetBytes: number | null): string[] {
  if (budgetBytes === null) return [];
  const chosen: MemoryFix[] = [];
  for (const fix of fixes) {
    if (memoryWithFixes(graph, batchSize, chosen).totalBytes <= budgetBytes) break;
    chosen.push(fix);
  }
  return chosen.map((fix) => fix.id);
}
