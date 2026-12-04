import type { Edge } from "@xyflow/react";
import type { NodeResult, PrepFlowNode, PreprocessingGraph } from "./types";

/** Kahn's algorithm. Throws on a cycle — shouldn't be reachable via the UI, since
 *  PrepFlowCanvas.tsx's onConnect rejects a connection that would create one. */
export function topologicalSort(
  nodes: PrepFlowNode[],
  edges: Edge[],
): PrepFlowNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map(nodes.map((n) => [n.id, 0]));
  const adjacency = new Map<string, string[]>(nodes.map((n) => [n.id, []]));

  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const queue = nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id);
  const order: PrepFlowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(byId.get(id)!);
    for (const next of adjacency.get(id) ?? []) {
      inDegree.set(next, (inDegree.get(next) ?? 0) - 1);
      if (inDegree.get(next) === 0) queue.push(next);
    }
  }

  if (order.length !== nodes.length) {
    throw new Error("Cycle detected in PrepFlow graph");
  }
  return order;
}

// A card is 242 px wide and up to about 170 px tall.
const CARD_CLEARANCE = { x: 260, y: 180 };

/** Whether a card at `position` would sit on one of `nodes`. */
export function overlapsNode(nodes: PrepFlowNode[], position: { x: number; y: number }): boolean {
  return nodes.some(
    (n) =>
      Math.abs(n.position.x - position.x) < CARD_CLEARANCE.x &&
      Math.abs(n.position.y - position.y) < CARD_CLEARANCE.y,
  );
}

/** Where a step reading from a node at `from` goes: to its right, and below whatever already sits there, so one card is never drawn on top of another. */
export function spotAfter(
  nodes: PrepFlowNode[],
  from: { x: number; y: number },
): { x: number; y: number } {
  const spot = { x: from.x + 290, y: from.y };
  while (overlapsNode(nodes, spot)) spot.y += CARD_CLEARANCE.y + 10;
  return spot;
}

/** All nodes reachable forward from `nodeId` (exclusive), via BFS — used to mark downstream
 *  nodes not_configured/stale when an upstream edge is removed or a node's params change. */
export function getDescendantIds(edges: Edge[], nodeId: string): string[] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
    adjacency.get(edge.source)!.push(edge.target);
  }
  const visited = new Set<string>();
  const queue = [...(adjacency.get(nodeId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    queue.push(...(adjacency.get(id) ?? []));
  }
  return [...visited];
}

/** Edges whose target is `nodeId`, ordered by targetHandle id (falling back to insertion order
 *  when handles aren't set) — this ordering is what makes join's "left"/"right" ports and
 *  union's N-way inputs deterministic. */
export function incomingEdgesOrdered(edges: Edge[], nodeId: string): Edge[] {
  return edges
    .filter((e) => e.target === nodeId)
    .sort((a, b) =>
      (a.targetHandle ?? "").localeCompare(b.targetHandle ?? "", undefined, {
        numeric: true,
      }),
    );
}

/** Source node ids feeding `nodeId`, in port order — what the graph runner passes as
 *  `inputs: DataFrame[]` to a multi-input transform's fitMulti/transformMulti. */
export function inputNodeIdsInOrder(edges: Edge[], nodeId: string): string[] {
  return incomingEdgesOrdered(edges, nodeId).map((e) => e.source);
}

/** The datasets whose Source nodes feed `nodeId`, directly or through other nodes, in port order: everything behind a node's first (left) input comes before anything behind its second. */
export function sourceDatasetIdsFeeding(
  nodes: PrepFlowNode[],
  edges: Edge[],
  nodeId: string,
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const found: string[] = [];
  const seen = new Set<string>([nodeId]);
  const stack = [nodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = byId.get(id);
    if (node?.data.kind === "source") {
      const datasetId = (node.data as { datasetId?: unknown }).datasetId;
      if (typeof datasetId === "string" && !found.includes(datasetId))
        found.push(datasetId);
    }
    // Pushed last-first so the first port is the next one taken.
    for (const from of inputNodeIdsInOrder(edges, id).reverse()) {
      if (seen.has(from)) continue;
      seen.add(from);
      stack.push(from);
    }
  }
  return found;
}

/** The names of the steps between a source and `nodeId`, upstream first, following each node's first input (a join or union follows its left side). */
export function stepNamesLeadingTo(
  nodes: PrepFlowNode[],
  edges: Edge[],
  nodeId: string,
  nameOf: (node: PrepFlowNode) => string,
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const names: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const node = byId.get(current);
    if (node?.data.kind === "step") names.unshift(nameOf(node));
    current = inputNodeIdsInOrder(edges, current)[0];
  }
  return names;
}

/** Which node's output the grid/status bar/materialize action should show: the selected node if
 *  it has a resolved result, else the last-in-topological-order node that does — shared by every
 *  always-mounted component that needs "what's currently on screen" without its own selection
 *  state (PrepFlowGrid, StatusBar, the panel's Save result button). */
export function resolveDisplayNodeId(
  graph: PreprocessingGraph | null,
  selectedNodeId: string | null,
  nodeResults: Record<string, NodeResult>,
): string | null {
  if (selectedNodeId && nodeResults[selectedNodeId]?.status === "ok")
    return selectedNodeId;
  if (!graph) return null;
  try {
    const ordered = topologicalSort(graph.nodes, graph.edges);
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (nodeResults[ordered[i].id]?.status === "ok") return ordered[i].id;
    }
  } catch {
    // cycle shouldn't be reachable via the UI's connection rules
  }
  return null;
}
