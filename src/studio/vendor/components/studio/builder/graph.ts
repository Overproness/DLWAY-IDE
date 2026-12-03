// Operations on a model graph that need no React: creating and placing nodes, the connection
// rules, auto-layout, duplicating and pasting, and reading a graph back from JSON. The canvas hook
// (useBuilderGraph.ts) applies their results; nothing here holds state.

import { offsetForPaste, type Area } from "@/lib/studio/canvasPlacement";
import { WEIGHTED_LAYER_TYPES, getDefaultConfig, getLayerDef, isFrozen } from "./layerRegistry";
import { COLUMN_GAP, NODE_WIDTH, ROW_GAP, isAnnotation } from "./nodeMeta";
import type { BuilderNodeData, Connection, ModelGraph } from "./types";

let nodeCounter = 1000;

export function nextNodeId(): string {
  return `node_${nodeCounter++}_${Date.now()}`;
}

export function nextConnectionId(): string {
  return `conn_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createNode(type: string, position: { x: number; y: number }, overrides?: BuilderNodeData["config"]): BuilderNodeData {
  return { id: nextNodeId(), type, x: position.x, y: position.y, config: { ...getDefaultConfig(type), ...overrides } };
}

// ─── Connections ────────────────────────────────────────────────────────────

function reaches(connections: Connection[], from: string, to: string): boolean {
  const next = new Map<string, string[]>();
  for (const connection of connections) {
    const list = next.get(connection.fromNode);
    if (list) list.push(connection.toNode);
    else next.set(connection.fromNode, [connection.toNode]);
  }
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    for (const child of next.get(id) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        stack.push(child);
      }
    }
  }
  return false;
}

/** Whether `source → target` may be drawn: no self-loop, one edge per pair, one edge per input
 *  port, and never an edge that would close a cycle (code cannot be generated for one). */
export function canConnect(connections: Connection[], source: string, target: string, targetPort?: number | null): boolean {
  if (!source || !target || source === target) return false;
  if (connections.some((c) => c.fromNode === source && c.toNode === target)) return false;
  if (targetPort != null && connections.some((c) => c.toNode === target && c.toPort === targetPort)) return false;
  return !reaches(connections, target, source);
}

/** The first input port of `node` with nothing connected to it, or null when all are taken. */
export function freeInputPort(connections: Connection[], node: BuilderNodeData): number | null {
  const inputs = getLayerDef(node.type)?.inputs ?? 0;
  for (let port = 0; port < inputs; port++) {
    if (!connections.some((c) => c.toNode === node.id && c.toPort === port)) return port;
  }
  return null;
}

// ─── Placement ──────────────────────────────────────────────────────────────

/** A layer card's height, near enough: it grows by a line when the layer has a summary. */
const CARD_HEIGHT = 56;

/** Whether a layer card placed at (x, y) would cover one that is already there. */
function occupied(nodes: BuilderNodeData[], x: number, y: number): boolean {
  return nodes.some((node) => !isAnnotation(node.type) && Math.abs(node.x - x) < NODE_WIDTH && Math.abs(node.y - y) < 64);
}

/** `point`, or the nearest clear place to its right: the first free slot going down a column,
 *  then down the next column over. */
export function freeSpot(nodes: BuilderNodeData[], point: { x: number; y: number }): { x: number; y: number } {
  for (let column = 0; column < 24; column++) {
    for (let row = 0; row < 8; row++) {
      const x = point.x + column * COLUMN_GAP;
      const y = point.y + row * ROW_GAP;
      if (!occupied(nodes, x, y)) return { x, y };
    }
  }
  return point;
}

/** The slot one row below `anchor`, stepping right past anything already there. */
export function placeBelow(nodes: BuilderNodeData[], anchor: BuilderNodeData): { x: number; y: number } {
  const y = anchor.y + ROW_GAP;
  let x = anchor.x;
  while (occupied(nodes, x, y)) x += COLUMN_GAP;
  return { x, y };
}

/** The layer new layers attach after when nothing is selected: the one node that still passes a
 *  tensor on with nowhere to send it. Null for an empty graph, or when the graph has several ends. */
export function findTail({ nodes, connections }: ModelGraph): BuilderNodeData | null {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const feedsLayer = new Set<string>();
  for (const connection of connections) {
    const target = byId.get(connection.toNode);
    if (target && (getLayerDef(target.type)?.outputs ?? 0) > 0) feedsLayer.add(connection.fromNode);
  }
  const tails = nodes.filter((node) => (getLayerDef(node.type)?.outputs ?? 0) > 0 && !feedsLayer.has(node.id));
  return tails.length === 1 ? tails[0] : null;
}

// ─── Editing ────────────────────────────────────────────────────────────────

export function removeNodes(graph: ModelGraph, ids: ReadonlySet<string>): ModelGraph {
  return {
    nodes: graph.nodes.filter((node) => !ids.has(node.id)),
    connections: graph.connections.filter((c) => !ids.has(c.fromNode) && !ids.has(c.toNode)),
  };
}

/** The given nodes with the connections that run between them: what a copy carries. */
export function subgraph(graph: ModelGraph, ids: ReadonlySet<string>): ModelGraph {
  return {
    nodes: graph.nodes.filter((node) => ids.has(node.id)),
    connections: graph.connections.filter((c) => ids.has(c.fromNode) && ids.has(c.toNode)),
  };
}

/** `incoming` added to `graph`, moved by (dx, dy), under ids derived from `seed` — so the same call
 *  always yields the same graph. A connection is kept when both its ends came along. */
function addCopies(graph: ModelGraph, incoming: ModelGraph, dx: number, dy: number, seed: string): { graph: ModelGraph; copies: string[] } {
  const idMap = new Map<string, string>();
  const copies = incoming.nodes.map((node, index) => {
    const id = `${seed}_${index}`;
    idMap.set(node.id, id);
    return { ...node, id, x: node.x + dx, y: node.y + dy, config: { ...node.config } };
  });
  const links = incoming.connections
    .filter((c) => idMap.has(c.fromNode) && idMap.has(c.toNode))
    .map((c, index) => ({ ...c, id: `conn_${seed}_${index}`, fromNode: idMap.get(c.fromNode)!, toNode: idMap.get(c.toNode)! }));
  return { graph: { nodes: [...graph.nodes, ...copies], connections: [...graph.connections, ...links] }, copies: copies.map((node) => node.id) };
}

/** Copies of the given nodes with the connections that run between them, set down beside the
 *  originals: the same arrangement, in the first column to the right that is clear of other layers. */
export function duplicateNodes(graph: ModelGraph, ids: ReadonlySet<string>, seed: string): { graph: ModelGraph; copies: string[] } {
  const originals = subgraph(graph, ids);
  let shift = COLUMN_GAP;
  while (shift < COLUMN_GAP * 24 && originals.nodes.some((node) => occupied(graph.nodes, node.x + shift, node.y))) shift += COLUMN_GAP;
  return addCopies(graph, originals, shift, 0, seed);
}

/** The room a node takes on the canvas: a card, or a group box at the size it was given. */
function footprint(node: BuilderNodeData): { width: number; height: number } {
  if (node.type === "group_box") return { width: Number(node.config.width) || 400, height: Number(node.config.height) || 300 };
  return { width: NODE_WIDTH, height: CARD_HEIGHT };
}

export type { Area };

/** Sets a copied graph down in `graph` — a paste. `incoming` keeps its arrangement and is moved so
 *  that its middle lies on `center`, on the grid when `grid` is given. With `within` — the part of
 *  the canvas on screen — it is kept inside that, and a model too large for it starts at its top
 *  left. Where the layers would land exactly on ones already there, as pasting twice in one place
 *  does, they go a step further down and to the right until they do not
 *  (lib/studio/canvasPlacement.ts). */
export function pasteNodes(
  graph: ModelGraph,
  incoming: ModelGraph,
  center: { x: number; y: number },
  seed: string,
  grid: number | null = null,
  within: Area | null = null,
): { graph: ModelGraph; copies: string[] } {
  if (incoming.nodes.length === 0) return { graph, copies: [] };
  const boxes = incoming.nodes.map((node) => ({ x: node.x, y: node.y, ...footprint(node) }));
  const { dx, dy } = offsetForPaste(boxes, center, { grid, within, taken: graph.nodes });
  return addCopies(graph, incoming, dx, dy, seed);
}

/** Puts `node` on the connection `connectionId`: source → node → target. The node takes the
 *  target's place and everything downstream of it moves one row down, when the two were too close
 *  to fit a layer between them. `linkId` names the second connection. */
export function insertOnConnection(graph: ModelGraph, connectionId: string, node: BuilderNodeData, linkId: string): ModelGraph | null {
  const connection = graph.connections.find((c) => c.id === connectionId);
  const source = connection && graph.nodes.find((n) => n.id === connection.fromNode);
  const target = connection && graph.nodes.find((n) => n.id === connection.toNode);
  if (!connection || !source || !target) return null;

  const fits = target.y - source.y >= ROW_GAP * 2 - 8;
  const placed = { ...node, x: fits ? (source.x + target.x) / 2 : target.x, y: fits ? (source.y + target.y) / 2 : target.y };
  let nodes = graph.nodes;
  if (!fits) {
    const downstream = new Set<string>([target.id]);
    const stack = [target.id];
    while (stack.length) {
      const id = stack.pop()!;
      for (const c of graph.connections) {
        if (c.fromNode === id && !downstream.has(c.toNode)) {
          downstream.add(c.toNode);
          stack.push(c.toNode);
        }
      }
    }
    // Only rows at or below the target move, so a skip connection's upstream end stays put.
    nodes = nodes.map((n) => (downstream.has(n.id) && n.y >= target.y ? { ...n, y: n.y + ROW_GAP } : n));
  }
  return {
    nodes: [...nodes, placed],
    connections: [
      ...graph.connections.map((c) => (c.id === connectionId ? { ...c, toNode: placed.id, toPort: 0 } : c)),
      { id: linkId, fromNode: placed.id, fromPort: 0, toNode: connection.toNode, toPort: connection.toPort },
    ],
  };
}

// ─── Auto-layout ────────────────────────────────────────────────────────────

/** Top-to-bottom layered layout: a layer sits one row below its deepest input and in its first
 *  input's column, or the next free column to the right. Annotations and anything on a cycle
 *  keep their place. Returns the same graph object when nothing moves. */
export function autoLayout(graph: ModelGraph): ModelGraph {
  const layers = graph.nodes.filter((node) => !isAnnotation(node.type));
  if (layers.length === 0) return graph;
  const ids = new Set(layers.map((node) => node.id));
  const parents = new Map<string, string[]>(layers.map((node) => [node.id, []]));
  const children = new Map<string, string[]>(layers.map((node) => [node.id, []]));
  for (const connection of graph.connections) {
    if (!ids.has(connection.fromNode) || !ids.has(connection.toNode)) continue;
    parents.get(connection.toNode)!.push(connection.fromNode);
    children.get(connection.fromNode)!.push(connection.toNode);
  }

  // Rows: the longest path from a root, resolved in topological order.
  const pending = new Map(layers.map((node) => [node.id, parents.get(node.id)!.length]));
  const row = new Map<string, number>();
  const queue = layers
    .filter((node) => pending.get(node.id) === 0)
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .map((node) => node.id);
  for (const id of queue) row.set(id, 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const child of children.get(id)!) {
      row.set(child, Math.max(row.get(child) ?? 0, row.get(id)! + 1));
      pending.set(child, pending.get(child)! - 1);
      if (pending.get(child) === 0) queue.push(child);
    }
  }

  // Columns: follow the leftmost input; roots take fresh columns left to right.
  const column = new Map<string, number>();
  const taken = new Map<number, Set<number>>();
  let nextRootColumn = 0;
  for (const id of [...order].sort((a, b) => row.get(a)! - row.get(b)!)) {
    const inputs = parents.get(id)!;
    const used = taken.get(row.get(id)!) ?? new Set<number>();
    taken.set(row.get(id)!, used);
    let slot = inputs.length ? Math.min(...inputs.map((parent) => column.get(parent) ?? 0)) : nextRootColumn;
    while (used.has(slot)) slot++;
    used.add(slot);
    column.set(id, slot);
    if (!inputs.length) nextRootColumn = Math.max(nextRootColumn, slot + 1);
  }

  const originX = Math.min(...layers.map((node) => node.x));
  const originY = Math.min(...layers.map((node) => node.y));
  let moved = false;
  const nodes = graph.nodes.map((node) => {
    if (!column.has(node.id)) return node;
    const x = originX + column.get(node.id)! * COLUMN_GAP;
    const y = originY + row.get(node.id)! * ROW_GAP;
    if (x === node.x && y === node.y) return node;
    moved = true;
    return { ...node, x, y };
  });
  return moved ? { nodes, connections: graph.connections } : graph;
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** Every node an Input layer's tensor reaches (the Input layers included). Shapes and parameter
 *  counts mean something only for these. */
export function reachableFromInputs({ nodes, connections }: ModelGraph): Set<string> {
  const next = new Map<string, string[]>();
  for (const connection of connections) {
    const list = next.get(connection.fromNode);
    if (list) list.push(connection.toNode);
    else next.set(connection.fromNode, [connection.toNode]);
  }
  const seen = new Set<string>();
  const stack = nodes.filter((node) => node.type === "input").map((node) => node.id);
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return seen;
}

// ─── JSON ───────────────────────────────────────────────────────────────────

export function serializeGraph(graph: ModelGraph): string {
  return JSON.stringify({ version: "1.0", nodes: graph.nodes, connections: graph.connections }, null, 2);
}

export type ParsedGraph =
  | { ok: true; graph: ModelGraph; droppedConnections: number; unknownTypes: string[] }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads an exported model back. A node needs an id and a type; a connection that points at a
 *  node the file does not contain is left out and counted, so one stale edge does not reject the
 *  whole model. */
export function parseGraphJson(text: string): ParsedGraph {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "That is not valid JSON, check for a missing bracket, comma or quote." };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.connections)) {
    return { ok: false, error: "A model needs a “nodes” array and a “connections” array." };
  }

  const nodes: BuilderNodeData[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of parsed.nodes.entries()) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.type !== "string" || !raw.type) {
      return { ok: false, error: `Node ${index + 1} has no id or no type.` };
    }
    if (ids.has(raw.id)) return { ok: false, error: `Two nodes share the id “${raw.id}”.` };
    ids.add(raw.id);
    const config: BuilderNodeData["config"] = {};
    if (isRecord(raw.config)) {
      for (const [key, value] of Object.entries(raw.config)) {
        if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) config[key] = value;
      }
    }
    nodes.push({
      id: raw.id,
      type: raw.type,
      x: typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : 0,
      y: typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : index * ROW_GAP,
      config,
    });
  }

  const connections: Connection[] = [];
  let droppedConnections = 0;
  for (const raw of parsed.connections) {
    if (!isRecord(raw) || typeof raw.fromNode !== "string" || typeof raw.toNode !== "string" || !ids.has(raw.fromNode) || !ids.has(raw.toNode) || raw.fromNode === raw.toNode) {
      droppedConnections++;
      continue;
    }
    connections.push({
      id: typeof raw.id === "string" && raw.id ? raw.id : nextConnectionId(),
      fromNode: raw.fromNode,
      fromPort: typeof raw.fromPort === "number" ? raw.fromPort : 0,
      toNode: raw.toNode,
      toPort: typeof raw.toPort === "number" ? raw.toPort : 0,
    });
  }

  const unknownTypes = [...new Set(nodes.filter((node) => !getLayerDef(node.type)).map((node) => node.type))];
  return { ok: true, graph: { nodes, connections }, droppedConnections, unknownTypes };
}

// ─── Frozen layers ──────────────────────────────────────────────────────────

/** Every layer that feeds `id`, directly or through others — what lies "above" it in the model. */
export function upstreamOf({ connections }: ModelGraph, id: string): Set<string> {
  const parents = new Map<string, string[]>();
  for (const connection of connections) {
    const list = parents.get(connection.toNode);
    if (list) list.push(connection.fromNode);
    else parents.set(connection.toNode, [connection.fromNode]);
  }
  const found = new Set<string>();
  const stack = [id];
  while (stack.length) {
    for (const parent of parents.get(stack.pop()!) ?? []) {
      if (!found.has(parent)) {
        found.add(parent);
        stack.push(parent);
      }
    }
  }
  return found;
}

function withTrainable(graph: ModelGraph, ids: ReadonlySet<string>, trainable: boolean): ModelGraph {
  const value = trainable ? "true" : "false";
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (!ids.has(node.id) || !WEIGHTED_LAYER_TYPES.has(node.type) || String(node.config.trainable ?? "true") === value) return node;
    changed = true;
    return { ...node, config: { ...node.config, trainable: value } };
  });
  return changed ? { nodes, connections: graph.connections } : graph;
}

/** Freezes `id` and every weighted layer above it. The same graph comes back when nothing would change. */
export function freezeThrough(graph: ModelGraph, id: string): ModelGraph {
  return withTrainable(graph, new Set([id, ...upstreamOf(graph, id)]), false);
}

/** Every weighted layer trains again. */
export function unfreezeAll(graph: ModelGraph): ModelGraph {
  return withTrainable(graph, new Set(graph.nodes.map((node) => node.id)), true);
}

export function frozenLayers(graph: ModelGraph): BuilderNodeData[] {
  return graph.nodes.filter(isFrozen);
}
