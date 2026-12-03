// What the canvas and the Inspector draw from the X-ray (M10, §4.4): per layer node, the latest gradient norm placed on a log scale across the network, the series of each measure over the
// probes, and the activation histograms. Pure: frames and the graph in, numbers out.

import { findXray, nodeOf, type EpochPoint, type GraphNodeLike, type XrayFinding, type XrayFrame } from "./rules";

export interface NodeXray {
  nodeId: string;
  /** The latest probe's gradient norm; null for a layer without weights. */
  grad: number | null;
  /** The gradient norm on a log scale between the smallest (0) and the largest (1) layer of the latest probe. */
  level: number | null;
  /** One value per probe that measured it. */
  series: { grad: number[]; update: number[]; dead: number[]; saturated: number[] };
  /** The activation histogram of each probe, with the range its bins cover. */
  histograms: { epoch: number; min: number; max: number; counts: number[] }[];
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function xrayByNode(frames: readonly XrayFrame[], nodes: readonly GraphNodeLike[]): Map<string, NodeXray> {
  const used = frames.filter((frame) => !frame.disabled && Object.keys(frame.layers).length > 0);
  const out = new Map<string, NodeXray>();
  if (used.length === 0) return out;
  // The layer names of a node: the weighted one first, so its numbers are the node's.
  const byNode = new Map<string, string[]>();
  for (const name of Object.keys(used[used.length - 1].layers)) {
    const node = nodeOf(name, nodes);
    if (!node) continue;
    const list = byNode.get(node.id) ?? [];
    if (finite(used[used.length - 1].layers[name].grad)) list.unshift(name);
    else list.push(name);
    byNode.set(node.id, list);
  }
  for (const [nodeId, [name]] of byNode) {
    const layers = used.map((frame) => ({ epoch: frame.epoch, layer: frame.layers[name] })).filter((x) => x.layer);
    const latest = layers.at(-1)!.layer;
    out.set(nodeId, {
      nodeId,
      grad: finite(latest.grad) ? latest.grad : null,
      level: null,
      series: {
        grad: layers.map((x) => x.layer.grad).filter(finite),
        update: layers.map((x) => x.layer.update).filter(finite),
        dead: layers.map((x) => x.layer.act.dead).filter(finite),
        saturated: layers.map((x) => x.layer.act.saturated).filter(finite),
      },
      histograms: layers.map((x) => ({ epoch: x.epoch, min: x.layer.act.min, max: x.layer.act.max, counts: x.layer.act.histogram })),
    });
  }
  const norms = [...out.values()].map((x) => x.grad).filter((g): g is number => finite(g) && g > 0);
  if (norms.length > 0) {
    const low = Math.log10(Math.min(...norms));
    const high = Math.log10(Math.max(...norms));
    for (const entry of out.values()) if (finite(entry.grad)) entry.level = entry.grad > 0 ? (high > low ? (Math.log10(entry.grad) - low) / (high - low) : 1) : 0;
  }
  return out;
}

export interface FindingsInput {
  frames: readonly Record<string, unknown>[];
  epochs: readonly EpochPoint[];
  nodes: readonly GraphNodeLike[];
  connections: readonly { id: string; fromNode: string; toNode: string }[];
  batchSize: number;
  rows: number | null;
  running: boolean;
}

const OPTIMIZERS = new Set(["adam", "adamw", "sgd", "rmsprop"]);

/** The findings of a run, as the Run tab and the canvas both show them. */
export function xrayFindings(input: FindingsInput): XrayFinding[] {
  const optimizer = input.nodes.find((n) => OPTIMIZERS.has(n.type));
  return findXray({
    frames: input.frames as unknown as XrayFrame[],
    history: [...input.epochs],
    graph: { nodes: input.nodes.map((n) => ({ id: n.id, type: n.type, config: n.config })), connections: input.connections.map((c) => ({ id: c.id, fromNode: c.fromNode, toNode: c.toNode })) },
    rows: input.rows ?? undefined,
    stepsPerEpoch: input.rows ? Math.max(1, Math.ceil(input.rows / Math.max(1, input.batchSize))) : undefined,
    learningRate: Number(optimizer?.config.lr) || 0.001,
    final: !input.running,
  });
}

/** The worst severity among the findings about a node. */
export function worstFor(findings: readonly XrayFinding[], nodeId: string): XrayFinding["severity"] | null {
  const mine = findings.filter((f) => f.nodeIds.includes(nodeId)).map((f) => f.severity);
  return mine.includes("error") ? "error" : mine.includes("warning") ? "warning" : mine.includes("info") ? "info" : null;
}
