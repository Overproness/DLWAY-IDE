// Heuristic input/output modality inference from a Model Builder node graph.
//
// Layer-type sniffing can't perfectly disambiguate every case (e.g. an LSTM
// over tabular time-series vs. tokenized text use identical layers) — this is
// a best-effort default. Deployment surfaces it as an overridable guess, not
// an authoritative fact (see lib/ml/modelArtifact.ts's ModelArtifactModality).

import type {
  BuilderNodeData,
  Connection,
} from "@/components/studio/builder/BuilderCanvas";
import type { ModalityInput, ModalityOutput } from "./modelArtifact";

const IMAGE_LAYER_TYPES = new Set([
  "conv2d",
  "conv2d_transpose",
  "depthwise_conv2d",
  "separable_conv2d",
]);

const SEQUENCE_LAYER_TYPES = new Set([
  "embedding",
  "lstm",
  "gru",
  "simple_rnn",
  "transformer_encoder",
  "positional_encoding",
  "multi_head_attention",
  "self_attention",
]);

const TABULAR_ONLY_LAYER_TYPES = new Set([
  "dense",
  "dropout",
  "alpha_dropout",
  "batch_norm",
  "layer_norm",
  "relu",
  "leaky_relu",
  "softmax",
  "sigmoid",
  "tanh_act",
  "gelu",
  "silu",
]);

function topoOrder(
  nodes: BuilderNodeData[],
  connections: Connection[],
): BuilderNodeData[] {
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
  const queue = nodes
    .filter((n) => (inDeg.get(n.id) || 0) === 0)
    .map((n) => n.id);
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
  for (const n of nodes) if (!order.includes(n.id)) order.push(n.id);
  const map = new Map(nodes.map((n) => [n.id, n]));
  return order.map((id) => map.get(id)!).filter(Boolean);
}

/** Canvas nodes that are not layers of the model: its input and output, the loss and optimizer it trains with, and notes. A graph with an Adam node is
 *  still the same network; counting the optimizer as a layer made every model drawn with one "unknown", and Deployment could not build a form for it. */
const NOT_LAYERS = new Set([
  "input", "output",
  "cross_entropy", "mse_loss", "bce_loss",
  "adam", "adamw", "sgd", "rmsprop",
  "comment", "group_box",
]);

function bodyNodes(
  nodes: BuilderNodeData[],
  connections: Connection[],
): BuilderNodeData[] {
  return topoOrder(nodes, connections).filter((n) => !NOT_LAYERS.has(n.type));
}

/** Best-effort guess at the model's input modality from its layer graph. */
export function inferInputModality(
  nodes: BuilderNodeData[],
  connections: Connection[],
): ModalityInput {
  if (nodes.length === 0) return "unknown";
  const body = bodyNodes(nodes, connections);
  const types = body.map((n) => n.type);
  if (types.length === 0) return "unknown";

  if (types.some((t) => IMAGE_LAYER_TYPES.has(t))) return "image";
  if (types.includes("embedding") || types.some((t) => SEQUENCE_LAYER_TYPES.has(t))) {
    return "text";
  }
  if (types.includes("conv1d")) {
    // Ambiguous between a raw audio waveform and char-level text — break the
    // tie using the input node's declared rank (audio is typically 2D+:
    // [samples, channels]; char-CNN text is typically a flat 1D sequence).
    const inputNode = nodes.find((n) => n.type === "input");
    const dims = String(inputNode?.config.shape ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return dims.length >= 2 ? "audio" : "text";
  }
  if (types.every((t) => TABULAR_ONLY_LAYER_TYPES.has(t))) return "tabular";
  return "unknown";
}

/** Best-effort guess at the model's output modality/task from its layer graph. */
export function inferOutputModality(
  nodes: BuilderNodeData[],
  connections: Connection[],
): ModalityOutput {
  if (nodes.length === 0) return "unknown";
  const body = bodyNodes(nodes, connections);
  if (body.length === 0) return "unknown";

  const last = body[body.length - 1];
  if (last.type === "conv2d_transpose" || last.type === "reshape") return "image";

  const lastDense = [...body].reverse().find((n) => n.type === "dense");
  if (lastDense) {
    const units = Number(lastDense.config.units) || 0;
    const activation = String(lastDense.config.activation ?? "none");
    const hasSequenceContext = body.some((n) => SEQUENCE_LAYER_TYPES.has(n.type));

    if (hasSequenceContext && units > 1000) return "text"; // vocab-sized token logits
    if (activation === "softmax" || activation === "sigmoid") return "classification";
    if (units === 1) return "regression";
    if (units > 1) return "classification";
  }
  return "unknown";
}

export function inferModality(
  nodes: BuilderNodeData[],
  connections: Connection[],
): { input: ModalityInput; output: ModalityOutput } {
  return {
    input: inferInputModality(nodes, connections),
    output: inferOutputModality(nodes, connections),
  };
}
