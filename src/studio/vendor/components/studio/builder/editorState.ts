// The editor's state machine: the model graph, its undo history and the selection, as one reducer.
// Every edit is a pure step from the state it is applied to, so an edit made from a stale render
// cannot overwrite a newer one. Whatever is impure — new ids, the clock, where the viewport is —
// is decided by the caller and travels in the action.

import { connectionRefusal } from "./hubGraph";
import { getDefaultConfig, getLayerDef } from "./layerRegistry";
import { autoLayout, canConnect, duplicateNodes, findTail, freeSpot, insertOnConnection, pasteNodes, placeBelow, removeNodes } from "./graph";
import { COLUMN_GAP, ROW_GAP } from "./nodeMeta";
import { applyGraphFix, type FixIds, type GraphFix } from "./shapes";
import type { Area } from "./graph";
import type { BuilderNodeData, Connection, ModelGraph } from "./types";

const HISTORY_LIMIT = 100;
/** Edits to one field that arrive within this window are a single undo step (typing "128"). */
const COALESCE_MS = 1200;

export const EMPTY_GRAPH: ModelGraph = { nodes: [], connections: [] };

export interface EditorState {
  graph: ModelGraph;
  past: ModelGraph[];
  future: ModelGraph[];
  selected: string[];
  lastEdit: { key: string; at: number } | null;
  /** Advances when the whole picture changes (template, import, layout, restore), so the canvas
   *  knows to bring the model back into view. */
  revision: number;
  /** Advances when the selection is decided here — a layer added, a paste, "show this layer" —
   *  and not when the canvas reports what was picked on it. The canvas keeps the selection it
   *  shows and takes this one only when the number moves, so a report still on its way back cannot
   *  undo a pick made after it. */
  selectionRevision: number;
}

/** A layer to add. With no `position` it attaches after the selected layer, or the model's last. */
export interface AddItem {
  layer: string;
  id: string;
  connectionId: string;
  config?: BuilderNodeData["config"];
  position?: { x: number; y: number };
}

export type EditorAction =
  /** Another graph takes over (the project made it the active one); history starts again. `fit`
   *  brings it into view, for a graph that came without a saved viewport. */
  | { type: "reset"; graph: ModelGraph; fit: boolean }
  /** The canvas is replaced by a template or an import — one undo step. */
  | { type: "replace"; graph: ModelGraph }
  | { type: "add"; items: AddItem[]; center: { x: number; y: number } }
  | { type: "insert"; connectionId: string; item: AddItem }
  /** Deletes layers (with their connections) and any connections named besides — one undo step. */
  | { type: "remove"; ids: string[]; connections?: string[] }
  | { type: "duplicate"; seed: string }
  /** Copied layers set down around `center`, inside `within` (graph.ts: pasteNodes) — one undo step. */
  | { type: "paste"; graph: ModelGraph; center: { x: number; y: number }; seed: string; grid: number | null; within?: Area | null }
  | { type: "config"; id: string; patch: BuilderNodeData["config"]; at: number }
  | { type: "connect"; id: string; from: string; fromPort: number; to: string; toPort: number }
  | { type: "move"; positions: Record<string, { x: number; y: number }> }
  /** The graph after several edits made together (memory fixes) — one undo step; the selection and the view stay. */
  | { type: "edit"; graph: ModelGraph }
  /** A fix the shape engine offered (set a field, put a layer on a connection, take one out): one undo step. `ids` name what it may add. */
  | { type: "fix"; fix: GraphFix; ids: FixIds }
  | { type: "layout" }
  /** `fromCanvas`: the canvas is saying what the person picked on it, and shows it already. */
  | { type: "select"; ids: string[]; fromCanvas?: boolean }
  | { type: "undo" }
  | { type: "redo" };

export function initialEditorState(graph: ModelGraph): EditorState {
  return { graph, past: [], future: [], selected: [], lastEdit: null, revision: 0, selectionRevision: 0 };
}

/** `graph` becomes the present; what was there becomes one undo step. */
function record(state: EditorState, graph: ModelGraph): EditorState {
  return { ...state, graph, past: [...state.past.slice(-(HISTORY_LIMIT - 1)), state.graph], future: [], lastEdit: null };
}

/** The selection becomes `ids`, by the editor's own decision. */
function choose(state: EditorState, ids: string[]): EditorState {
  return { ...state, selected: ids, selectionRevision: state.selectionRevision + 1 };
}

function keepExisting(ids: string[], graph: ModelGraph): string[] {
  const present = new Set(graph.nodes.map((node) => node.id));
  return ids.filter((id) => present.has(id));
}

function outputsOf(node: BuilderNodeData): number {
  return getLayerDef(node.type)?.outputs ?? 0;
}

/** The first output port of `node` that feeds nothing yet, or its first port. */
function openOutputPort(connections: Connection[], node: BuilderNodeData): number {
  for (let port = 0; port < outputsOf(node); port++) {
    if (!connections.some((c) => c.fromNode === node.id && c.fromPort === port)) return port;
  }
  return 0;
}

/** A head: it takes a tensor and passes none on — an Output layer, a loss, an optimizer. */
function isHead(node: BuilderNodeData | undefined): boolean {
  const def = node && getLayerDef(node.type);
  return !!def && def.inputs > 0 && def.outputs === 0;
}

function addItems(state: EditorState, items: AddItem[], center: { x: number; y: number }): EditorState {
  let { nodes, connections } = state.graph;
  // One anchor for the whole batch, so several Output heads all hang off the same layer.
  const selected = state.selected.length === 1 ? nodes.find((node) => node.id === state.selected[0]) : undefined;
  const tail = findTail(state.graph);
  const anchor = selected && outputsOf(selected) > 0 ? selected : tail;
  let loose = 0;
  const added: string[] = [];
  for (const item of items) {
    const def = getLayerDef(item.layer);
    const attach = !item.position && (def?.inputs ?? 0) > 0 ? anchor : null;
    // A layer that carries the tensor on, added at the model's end, becomes the new end: the heads
    // that hung off the old one move onto it, and make room for it.
    const extendsEnd = !!attach && attach.id === tail?.id && (def?.outputs ?? 0) > 0 && items.length === 1;
    if (attach && extendsEnd) {
      const heads = new Set(connections.filter((c) => c.fromNode === attach.id && isHead(nodes.find((n) => n.id === c.toNode))).map((c) => c.toNode));
      const slot = attach.y + ROW_GAP;
      nodes = nodes.map((n) => (heads.has(n.id) && n.y >= slot - 8 ? { ...n, y: n.y + ROW_GAP } : n));
      connections = connections.map((c) => (heads.has(c.toNode) && c.fromNode === attach.id ? { ...c, fromNode: item.id, fromPort: 0 } : c));
    }
    const position = item.position ?? (attach ? placeBelow(nodes, attach) : freeSpot(nodes, { x: center.x + loose++ * COLUMN_GAP, y: center.y }));
    const node: BuilderNodeData = { id: item.id, type: item.layer, x: position.x, y: position.y, config: { ...getDefaultConfig(item.layer), ...item.config } };
    nodes = [...nodes, node];
    // A layer that may not follow the one it was added after is still added, just not connected to it.
    if (attach && canConnect(connections, attach.id, node.id, 0) && !connectionRefusal(nodes, attach.id, node.id, connections)) {
      connections = [...connections, { id: item.connectionId, fromNode: attach.id, fromPort: openOutputPort(connections, attach), toNode: node.id, toPort: 0 }];
    }
    added.push(node.id);
  }
  if (added.length === 0) return state;

  // A head with nothing feeding it — an Output added before the model had a body — hangs off the
  // model's end as soon as a layer added here becomes that end.
  const [only] = items;
  if (items.length === 1 && !only.position && (getLayerDef(only.layer)?.outputs ?? 0) > 0) {
    const end = findTail({ nodes, connections });
    if (end && end.id === only.id) {
      const unfed = nodes.filter((n) => isHead(n) && !connections.some((c) => c.toNode === n.id));
      for (const [index, head] of unfed.entries()) {
        const spot = placeBelow(nodes.filter((n) => n.id !== head.id), end);
        nodes = nodes.map((n) => (n.id === head.id ? { ...n, x: spot.x, y: spot.y } : n));
        connections = [...connections, { id: `${only.connectionId}_head${index}`, fromNode: end.id, fromPort: 0, toNode: head.id, toPort: 0 }];
      }
    }
  }
  return choose(record(state, { nodes, connections }), added);
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "reset":
      return { ...initialEditorState(action.graph), revision: state.revision + (action.fit ? 1 : 0), selectionRevision: state.selectionRevision + 1 };

    case "replace":
      return { ...choose(record(state, action.graph), []), revision: state.revision + 1 };

    case "add":
      return addItems(state, action.items, action.center);

    case "fix": {
      const graph = applyGraphFix(state.graph, action.fix, action.ids);
      if (!graph) return state;
      const added = action.fix.kind === "insert" ? [action.ids.node] : [];
      const next = record(state, graph);
      return { ...next, selected: added.length ? added : keepExisting(state.selected, graph), selectionRevision: added.length ? state.selectionRevision + 1 : state.selectionRevision };
    }

    case "insert": {
      const { item } = action;
      const node: BuilderNodeData = { id: item.id, type: item.layer, x: 0, y: 0, config: { ...getDefaultConfig(item.layer), ...item.config } };
      const graph = insertOnConnection(state.graph, action.connectionId, node, item.connectionId);
      // Put between two layers, the new one is connected to both: it must be allowed to be.
      const through = state.graph.connections.find((connection) => connection.id === action.connectionId);
      if (graph && through && (connectionRefusal(graph.nodes, through.fromNode, node.id, graph.connections) || connectionRefusal(graph.nodes, node.id, through.toNode, graph.connections))) return state;
      return graph ? choose(record(state, graph), [item.id]) : state;
    }

    case "remove": {
      const ids = new Set(keepExisting(action.ids, state.graph));
      const cut = new Set(action.connections ?? []);
      const pruned = removeNodes(state.graph, ids);
      const graph: ModelGraph = { nodes: pruned.nodes, connections: pruned.connections.filter((connection) => !cut.has(connection.id)) };
      if (ids.size === 0 && graph.connections.length === state.graph.connections.length) return state;
      return { ...record(state, graph), selected: keepExisting(state.selected, graph) };
    }

    case "duplicate": {
      const ids = new Set(keepExisting(state.selected, state.graph));
      if (ids.size === 0) return state;
      const { graph, copies } = duplicateNodes(state.graph, ids, action.seed);
      return choose(record(state, graph), copies);
    }

    case "paste": {
      const { graph, copies } = pasteNodes(state.graph, action.graph, action.center, action.seed, action.grid, action.within);
      if (copies.length === 0) return state;
      const pasted = choose(record(state, graph), copies);
      // Pasted onto an empty canvas, a model is the whole picture: bring it into view.
      return state.graph.nodes.length === 0 ? { ...pasted, revision: state.revision + 1 } : pasted;
    }

    case "config": {
      const node = state.graph.nodes.find((candidate) => candidate.id === action.id);
      if (!node || Object.entries(action.patch).every(([key, value]) => node.config[key] === value)) return state;
      const graph: ModelGraph = {
        nodes: state.graph.nodes.map((candidate) => (candidate === node ? { ...node, config: { ...node.config, ...action.patch } } : candidate)),
        connections: state.graph.connections,
      };
      const key = `${action.id}:${Object.keys(action.patch).join(",")}`;
      const lastEdit = { key, at: action.at };
      if (state.lastEdit && state.lastEdit.key === key && action.at - state.lastEdit.at < COALESCE_MS) return { ...state, graph, future: [], lastEdit };
      return { ...record(state, graph), lastEdit };
    }

    case "connect": {
      if (!canConnect(state.graph.connections, action.from, action.to, action.toPort) || connectionRefusal(state.graph.nodes, action.from, action.to, state.graph.connections)) return state;
      const connection: Connection = { id: action.id, fromNode: action.from, fromPort: action.fromPort, toNode: action.to, toPort: action.toPort };
      return record(state, { nodes: state.graph.nodes, connections: [...state.graph.connections, connection] });
    }

    case "move": {
      let moved = false;
      const nodes = state.graph.nodes.map((node) => {
        const position = action.positions[node.id];
        if (!position || (position.x === node.x && position.y === node.y)) return node;
        moved = true;
        return { ...node, x: position.x, y: position.y };
      });
      return moved ? record(state, { nodes, connections: state.graph.connections }) : state;
    }

    case "edit":
      return action.graph === state.graph ? state : { ...record(state, action.graph), selected: keepExisting(state.selected, action.graph) };

    case "layout": {
      const graph = autoLayout(state.graph);
      return graph === state.graph ? { ...state, revision: state.revision + 1 } : { ...record(state, graph), revision: state.revision + 1 };
    }

    case "select": {
      const ids = keepExisting(action.ids, state.graph);
      const same = ids.length === state.selected.length && ids.every((id, index) => id === state.selected[index]);
      if (action.fromCanvas) return same ? state : { ...state, selected: ids };
      // Asked for from outside the canvas: it is told even when the editor thinks nothing changed.
      return choose(state, same ? state.selected : ids);
    }

    case "undo": {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return { ...state, graph: previous, past: state.past.slice(0, -1), future: [state.graph, ...state.future], selected: keepExisting(state.selected, previous), lastEdit: null };
    }

    case "redo": {
      const next = state.future[0];
      if (!next) return state;
      return { ...state, graph: next, past: [...state.past, state.graph], future: state.future.slice(1), selected: keepExisting(state.selected, next), lastEdit: null };
    }
  }
}
