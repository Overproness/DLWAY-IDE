// Pure mapper between lib/pipelines/types.ts's position-less PipelineNode[]/PipelineEdge[] and
// React Flow's positioned Node/Edge. PipelineNode/PipelineEdge carry no position field; canvas
// positions live in the definition's draft `layout` (saved with the draft, never part of what a
// revision executes). Without a saved layout, toFlowGraph computes a deterministic left-to-right one
// by topological depth.

import type { Edge, Node } from "@xyflow/react";
import type { PipelineEdge, PipelineNode } from "@/lib/pipelines/types";
import { extrasOf } from "@/lib/pipelines/nodeExtras";

export interface OperationNodeData extends Record<string, unknown> {
  operationId: string;
  operationVersion: number;
  config: unknown;
  binding?: PipelineNode["binding"];
  /** Setting path -> the pipeline parameter that supplies it at run time. */
  parameterBindings?: Record<string, string>;
  /** How long the step may run before it is stopped (only steps that can be interrupted have one). */
  timeoutMs?: number;
  /** How many times the step is tried when it fails to start (only steps that support retries). */
  retryPolicy?: PipelineNode["retryPolicy"];
  /** Steps this one waits for though no data passes between them; what happens when it fails; a breakpoint; a note on the canvas. */
  runAfter?: PipelineNode["runAfter"];
  onFailure?: PipelineNode["onFailure"];
  breakpoint?: PipelineNode["breakpoint"];
  comment?: PipelineNode["comment"];
}

const COLUMN_WIDTH = 260;
const ROW_HEIGHT = 120;

function topoOrderOrDeclared(nodes: PipelineNode[], edges: PipelineEdge[]): string[] {
  const inDegree = new Map(nodes.map((n) => [n.id, 0]));
  const adjacency = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    if (!adjacency.has(edge.sourceNodeId) || !inDegree.has(edge.targetNodeId)) continue;
    adjacency.get(edge.sourceNodeId)!.push(edge.targetNodeId);
    inDegree.set(edge.targetNodeId, (inDegree.get(edge.targetNodeId) ?? 0) + 1);
  }
  const queue = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const next of adjacency.get(id) ?? []) {
      inDegree.set(next, (inDegree.get(next) ?? 0) - 1);
      if (inDegree.get(next) === 0) queue.push(next);
    }
  }
  // A node a cycle kept out of the topological walk still needs some position for display — this
  // is a layout concern only; validatePipelineGraph is what actually rejects a cyclic graph.
  for (const node of nodes) if (!seen.has(node.id)) order.push(node.id);
  return order;
}

/** Saved canvas positions win; a node with none (a pipeline opened from a published revision, which
 *  carries no layout) gets the computed left-to-right one. */
export function toFlowGraph(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  layout?: Record<string, { x: number; y: number }>,
): { nodes: Node<OperationNodeData>[]; edges: Edge[] } {
  const order = topoOrderOrDeclared(nodes, edges);
  const depthByNodeId = new Map<string, number>();
  for (const nodeId of order) {
    const incoming = edges.filter((e) => e.targetNodeId === nodeId && depthByNodeId.has(e.sourceNodeId));
    const depth = incoming.length === 0 ? 0 : Math.max(...incoming.map((e) => (depthByNodeId.get(e.sourceNodeId) ?? 0) + 1));
    depthByNodeId.set(nodeId, depth);
  }
  const countAtDepth = new Map<number, number>();
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const flowNodes: Node<OperationNodeData>[] = order.map((nodeId) => {
    const node = nodeById.get(nodeId)!;
    const depth = depthByNodeId.get(nodeId) ?? 0;
    const row = countAtDepth.get(depth) ?? 0;
    countAtDepth.set(depth, row + 1);
    return {
      id: node.id,
      type: "operation",
      position: layout?.[node.id] ?? { x: depth * COLUMN_WIDTH, y: row * ROW_HEIGHT },
      data: { operationId: node.operationId, operationVersion: node.operationVersion, config: node.config, binding: node.binding, parameterBindings: node.parameterBindings, timeoutMs: node.timeoutMs, retryPolicy: node.retryPolicy, ...extrasOf(node) },
    };
  });
  const flowEdges: Edge[] = edges.map((e, i) => ({
    id: `e-${i}-${e.sourceNodeId}-${e.targetNodeId}`,
    source: e.sourceNodeId,
    target: e.targetNodeId,
    sourceHandle: e.sourcePort,
    targetHandle: e.targetPort,
  }));
  return { nodes: flowNodes, edges: flowEdges };
}

export function toLayout(nodes: Node<OperationNodeData>[]): Record<string, { x: number; y: number }> {
  return Object.fromEntries(nodes.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]));
}

export function toPipelineGraph(nodes: Node<OperationNodeData>[], edges: Edge[]): { nodes: PipelineNode[]; edges: PipelineEdge[] } {
  const pipelineNodes: PipelineNode[] = nodes.map((n) => ({
    id: n.id,
    operationId: n.data.operationId,
    operationVersion: n.data.operationVersion,
    binding: n.data.binding,
    ...(n.data.parameterBindings && Object.keys(n.data.parameterBindings).length > 0 ? { parameterBindings: n.data.parameterBindings } : {}),
    ...(n.data.timeoutMs !== undefined ? { timeoutMs: n.data.timeoutMs } : {}),
    ...(n.data.retryPolicy !== undefined ? { retryPolicy: n.data.retryPolicy } : {}),
    ...extrasOf(n.data),
    config: n.data.config,
    // Port names come from the adapter's own registered inputPorts/outputPorts (looked up by
    // operationId) at validate/run time, not duplicated here.
    inputs: [],
    outputs: [],
  }));
  const pipelineEdges: PipelineEdge[] = edges.map((e) => ({
    sourceNodeId: e.source,
    sourcePort: e.sourceHandle ?? "output",
    targetNodeId: e.target,
    targetPort: e.targetHandle ?? "primary",
    kind: "data",
  }));
  return { nodes: pipelineNodes, edges: pipelineEdges };
}
