import { create } from "zustand";
import type { Edge } from "@xyflow/react";
import type { DatasetSchema } from "./columnSchema";
import type { DataSource } from "@/lib/dataHub/types";
import type {
  PreprocessingGraph,
  PrepFlowNode,
  PrepFlowNodeData,
  NodeResult,
} from "./graph/types";
import {
  topologicalSort,
  getDescendantIds,
  inputNodeIdsInOrder,
  overlapsNode,
  spotAfter,
} from "./graph/graphUtils";
import { getTransform } from "./registry";

interface RunProgress {
  stepIndex: number;
  totalSteps: number;
  stepName: string;
}

interface PrepFlowState {
  runningNodeId: string | null;
  setRunningNodeId: (id: string | null) => void;
  runStatus: "idle" | "running" | "done" | "error";
  runProgress: RunProgress | null;
  runLog: string[];
  inputSchema: DatasetSchema | null;
  /** Second input's live schema — only populated while a multi-input node (join/union) is open
   *  in NodeConfigPanel, so KeyPairsField's "right column" dropdown can be schema-aware too. */
  inputSchemaRight: DatasetSchema | null;
  /** All Data Hub sources attachable to this workflow as Source nodes. */
  availableDatasets: DataSource[];

  setRunStatus: (s: PrepFlowState["runStatus"]) => void;
  setRunProgress: (p: RunProgress | null) => void;
  appendLog: (msg: string) => void;
  clearLog: () => void;
  setInputSchema: (schema: DatasetSchema | null) => void;
  setInputSchemaRight: (schema: DatasetSchema | null) => void;
  setAvailableDatasets: (sources: DataSource[]) => void;

  // ── Node-graph canvas (the sole authoring model — see lib/ml/preprocessing/graph/) ────────
  /** Datasets attached to this workflow — each gets an always-present Source node. */
  attachedDatasetIds: string[];
  graph: PreprocessingGraph | null;
  /** Per-node cached execution result — powers per-node live preview and schema resolution. */
  nodeResults: Record<string, NodeResult>;
  selectedNodeId: string | null;
  focusRequest: { nodeId: string; token: number } | null;
  focusNode: (nodeId: string) => void;
  addingAfterId: string | null;
  setAddingAfter: (id: string | null) => void;
  graphPast: PreprocessingGraph[];
  graphFuture: PreprocessingGraph[];

  ensureGraph: () => void;
  attachDataset: (
    datasetId: string,
    datasetName: string,
    position?: { x: number; y: number },
  ) => void;
  reconcileSourceNodes: () => void;
  detachDataset: (datasetId: string) => void;
  addNode: (node: PrepFlowNode) => void;
  /** Adds copied nodes and the wires between them — one undo step (graph/clipboard.ts). */
  pasteNodes: (nodes: PrepFlowNode[], edges: Edge[]) => void;
  removeNode: (nodeId: string) => void;
  /** Removes several nodes and wires at once — one undo step. Source nodes stay: a dataset is detached, not deleted. */
  removeElements: (nodeIds: string[], edgeIds: string[]) => void;
  updateNodeData: (nodeId: string, patch: Partial<PrepFlowNodeData>) => void;
  configureNode: (
    nodeId: string,
    params: Record<string, unknown>,
    inputs?: { nodeIds: string[]; sourceResults?: Record<string, NodeResult> },
  ) => boolean;
  insertStep: (transformId: string, afterId?: string) => string | null;
  setTargetColumns: (columns: string[]) => void;
  setNodePosition: (nodeId: string, position: { x: number; y: number }) => void;
  setNodes: (nodes: PrepFlowNode[]) => void;
  setEdges: (edges: Edge[]) => void;
  connectEdge: (edge: Edge) => void;
  removeEdge: (edgeId: string) => void;
  setNodeResult: (nodeId: string, result: NodeResult) => void;
  setSelectedNode: (nodeId: string | null) => void;
  undoGraph: () => void;
  redoGraph: () => void;
}

const GRAPH_HISTORY_LIMIT = 30;

function emptyGraph(): PreprocessingGraph {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    name: "Untitled Workflow",
    nodes: [],
    edges: [],
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/** Simple cascading auto-placement for newly added nodes — the user can freely drag afterward. */
function nextNodePosition(existing: PrepFlowNode[]): { x: number; y: number } {
  const count = existing.length;
  const spot = { x: 80 + (count % 5) * 290, y: 80 + Math.floor(count / 5) * 190 };
  // Steps sit where their inputs put them, so the grid's next place may be taken.
  while (overlapsNode(existing, spot)) spot.y += 190;
  return spot;
}

export const usePrepFlowStore = create<PrepFlowState>()((set, get) => ({
  runningNodeId: null,
  setRunningNodeId: (runningNodeId) => set({ runningNodeId }),
  runStatus: "idle",
  runProgress: null,
  runLog: [],
  inputSchema: null,
  inputSchemaRight: null,
  availableDatasets: [],

  attachedDatasetIds: [],
  graph: null,
  nodeResults: {},
  selectedNodeId: null,
  focusRequest: null,
  focusNode: (nodeId) =>
    set((s) => ({
      selectedNodeId: nodeId,
      focusRequest: { nodeId, token: (s.focusRequest?.token ?? 0) + 1 },
    })),
  addingAfterId: null,
  setAddingAfter: (addingAfterId) => set({ addingAfterId }),
  graphPast: [],
  graphFuture: [],

  setRunStatus: (runStatus) => set({ runStatus }),
  setRunProgress: (runProgress) => set({ runProgress }),
  appendLog: (msg) => set((s) => ({ runLog: [...s.runLog, msg] })),
  clearLog: () => set({ runLog: [] }),
  setInputSchema: (inputSchema) => set({ inputSchema }),
  setInputSchemaRight: (inputSchemaRight) => set({ inputSchemaRight }),
  setAvailableDatasets: (availableDatasets) => set({ availableDatasets }),

  // ── Node-graph canvas actions ─────────────────────────────────────────────────────────────
  ensureGraph: () => {
    if (!get().graph) set({ graph: emptyGraph() });
  },

  attachDataset: (datasetId, datasetName, position) => {
    get().ensureGraph();
    const graph = get().graph!;
    if (get().attachedDatasetIds.includes(datasetId)) return;
    const node: PrepFlowNode = {
      id: `source-${datasetId}`,
      type: "source",
      position: position ?? nextNodePosition(graph.nodes),
      data: { kind: "source", datasetId, datasetName },
    };
    set({
      attachedDatasetIds: [...get().attachedDatasetIds, datasetId],
      graph: { ...graph, nodes: [...graph.nodes, node], updatedAt: Date.now() },
    });
  },

  // Removes any Source node whose dataset is no longer attached, and collapses duplicate Source
  // nodes for the same dataset down to one — attachDataset's node id (`source-<datasetId>`) is
  // deterministic and guarded against re-adding, so this shouldn't happen via normal use, but
  // dev-time HMR module reloads (a fresh store instance picking up graph state that outlived the
  // datasets it referenced) or a stale-closure double-attach race can otherwise leave orphaned or
  // duplicated Source nodes sitting on the canvas. Safe to call anytime; a no-op when clean.
  //
  // Missing inputs remain in the saved graph so restoring a file restores its connections.
  reconcileSourceNodes: () => {
    const graph = get().graph;
    if (!graph) return;
    const attachedDatasetIds = get().attachedDatasetIds;
    const attachedSet = new Set(attachedDatasetIds);
    const seenNodeIds = new Set<string>();
    const seenDatasetIds = new Set<string>();
    const nodes = graph.nodes.filter((n) => {
      if (seenNodeIds.has(n.id)) return false;
      seenNodeIds.add(n.id);
      if (n.data.kind === "source") {
        if (!attachedSet.has(n.data.datasetId)) return false;
        if (seenDatasetIds.has(n.data.datasetId)) return false;
        seenDatasetIds.add(n.data.datasetId);
      }
      return true;
    });
    const attachedChanged = attachedSet.size !== attachedDatasetIds.length;
    if (nodes.length === graph.nodes.length && !attachedChanged) return;
    const keptIds = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter(
      (e) => keptIds.has(e.source) && keptIds.has(e.target),
    );
    const nodeResults = { ...get().nodeResults };
    graph.nodes.forEach((n) => {
      if (!keptIds.has(n.id)) delete nodeResults[n.id];
    });
    set({
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      nodeResults,
      ...(attachedChanged ? { attachedDatasetIds: [...attachedSet] } : {}),
    });
  },

  detachDataset: (datasetId) => {
    const graph = get().graph;
    if (!graph) return;
    const nodeId = `source-${datasetId}`;
    const descendantIds = getDescendantIds(graph.edges, nodeId);
    const nodes = graph.nodes
      .filter((n) => n.id !== nodeId)
      .map((n) =>
        descendantIds.includes(n.id) && n.data.kind === "step"
          ? { ...n, data: { ...n.data, status: "not_configured" as const } }
          : n,
      );
    const edges = graph.edges.filter(
      (e) => e.source !== nodeId && e.target !== nodeId,
    );
    set({
      attachedDatasetIds: get().attachedDatasetIds.filter(
        (id) => id !== datasetId,
      ),
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      selectedNodeId:
        get().selectedNodeId === nodeId ? null : get().selectedNodeId,
    });
  },

  addNode: (node) => {
    get().ensureGraph();
    const graph = get().graph!;
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    set({
      graph: { ...graph, nodes: [...graph.nodes, node], updatedAt: Date.now() },
      graphPast,
      graphFuture: [],
    });
  },

  pasteNodes: (pasted, wires) => {
    if (pasted.length === 0 && wires.length === 0) return;
    get().ensureGraph();
    const graph = get().graph!;
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    // What was selected before is let go, so the paste is what Delete would act on next.
    const edges = [
      ...graph.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
      ...wires,
    ];
    set({
      graph: {
        ...graph,
        nodes: [...graph.nodes, ...pasted],
        edges,
        updatedAt: Date.now(),
      },
      graphPast,
      graphFuture: [],
    });
  },

  removeElements: (nodeIds, edgeIds) => {
    const graph = get().graph;
    if (!graph) return;
    const gone = new Set(
      graph.nodes
        .filter((n) => nodeIds.includes(n.id) && n.data.kind !== "source")
        .map((n) => n.id),
    );
    const cut = new Set(
      graph.edges
        .filter(
          (e) =>
            edgeIds.includes(e.id) || gone.has(e.source) || gone.has(e.target),
        )
        .map((e) => e.id),
    );
    if (gone.size === 0 && cut.size === 0) return;
    // Whatever is downstream of something removed has lost its input: it has to be set up again.
    const stale = new Set<string>();
    for (const id of gone)
      getDescendantIds(graph.edges, id).forEach((d) => stale.add(d));
    for (const edge of graph.edges) {
      if (!cut.has(edge.id) || gone.has(edge.target)) continue;
      stale.add(edge.target);
      getDescendantIds(graph.edges, edge.target).forEach((d) => stale.add(d));
    }
    const nodes = graph.nodes
      .filter((n) => !gone.has(n.id))
      .map((n) =>
        stale.has(n.id) && n.data.kind === "step"
          ? { ...n, data: { ...n.data, status: "not_configured" as const } }
          : n,
      );
    const edges = graph.edges.filter((e) => !cut.has(e.id));
    const nodeResults = { ...get().nodeResults };
    for (const id of [...gone, ...stale]) delete nodeResults[id];
    const selectedNodeId = get().selectedNodeId;
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    set({
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      nodeResults,
      selectedNodeId:
        selectedNodeId && gone.has(selectedNodeId) ? null : selectedNodeId,
      graphPast,
      graphFuture: [],
    });
  },

  removeNode: (nodeId) => {
    const graph = get().graph;
    if (!graph) return;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || node.data.kind === "source") return; // source nodes: attach/detach only
    const descendantIds = getDescendantIds(graph.edges, nodeId);
    const nodes = graph.nodes
      .filter((n) => n.id !== nodeId)
      .map((n) =>
        descendantIds.includes(n.id) && n.data.kind === "step"
          ? { ...n, data: { ...n.data, status: "not_configured" as const } }
          : n,
      );
    const edges = graph.edges.filter(
      (e) => e.source !== nodeId && e.target !== nodeId,
    );
    const nodeResults = { ...get().nodeResults };
    delete nodeResults[nodeId];
    descendantIds.forEach((id) => delete nodeResults[id]);
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    set({
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      nodeResults,
      selectedNodeId:
        get().selectedNodeId === nodeId ? null : get().selectedNodeId,
      graphPast,
      graphFuture: [],
    });
  },

  updateNodeData: (nodeId, patch) => {
    const graph = get().graph;
    if (!graph) return;
    const affectsData = "params" in patch || "enabled" in patch;
    const affected = new Set(
      affectsData ? [nodeId, ...getDescendantIds(graph.edges, nodeId)] : [],
    );
    const nodeResults = { ...get().nodeResults };
    affected.forEach((id) => delete nodeResults[id]);
    const nodes = graph.nodes.map((n) =>
      n.id === nodeId
        ? { ...n, data: { ...n.data, ...patch } as PrepFlowNodeData }
        : affected.has(n.id) && n.data.kind === "step"
          ? {
              ...n,
              data: {
                ...n.data,
                status:
                  n.data.status === "not_configured"
                    ? ("not_configured" as const)
                    : ("configured" as const),
                errorMessage: undefined,
              },
            }
          : n,
    );
    const userEdit = affectsData || "label" in patch;
    set({
      graph: { ...graph, nodes, updatedAt: Date.now() },
      nodeResults,
      ...(userEdit
        ? {
            graphPast: [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT),
            graphFuture: [],
          }
        : {}),
    });
  },

  configureNode: (nodeId, params, inputs) => {
    const graph = get().graph;
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!graph || node?.data.kind !== "step") return false;
    if (!inputs) {
      get().updateNodeData(nodeId, {
        params: structuredClone(params),
        status: "configured",
        errorMessage: undefined,
      });
      return true;
    }
    const transform = getTransform(node.data.transformId);
    if (
      !transform ||
      (!transform.multiInput && inputs.nodeIds.length > 1) ||
      inputs.nodeIds.some((id) => !id)
    )
      return false;
    const nodes = [...graph.nodes];
    for (const id of inputs.nodeIds) {
      const existing = nodes.find((n) => n.id === id);
      if (existing?.data.kind === "output") return false;
      if (existing) continue;
      const dataset = get().availableDatasets.find(
        (ds) => `source-${ds.id}` === id,
      );
      if (!dataset) return false;
      nodes.push({
        id,
        type: "source",
        position: {
          x: node.position.x - 310,
          y: node.position.y + (nodes.length - graph.nodes.length) * 150,
        },
        data: {
          kind: "source",
          datasetId: dataset.id,
          datasetName: dataset.name,
        },
      });
    }
    const previousInputs = inputNodeIdsInOrder(graph.edges, nodeId);
    const rewired =
      previousInputs.length !== inputs.nodeIds.length ||
      previousInputs.some((id, i) => id !== inputs.nodeIds[i]);
    const edges = rewired
      ? [
          ...graph.edges.filter((e) => e.target !== nodeId),
          ...inputs.nodeIds.map((source, i) => ({
            id: `edge-${crypto.randomUUID()}`,
            source,
            target: nodeId,
            sourceHandle: "output",
            targetHandle:
              node.data.transformId === "join"
                ? i === 0
                  ? "left"
                  : "right"
                : transform.multiInput
                  ? String(i)
                  : "input",
          })),
        ]
      : graph.edges;
    try {
      topologicalSort(nodes, edges);
    } catch {
      return false;
    }
    const affected = new Set([nodeId, ...getDescendantIds(edges, nodeId)]);
    const nodeResults = { ...get().nodeResults };
    affected.forEach((id) => delete nodeResults[id]);
    for (const [id, result] of Object.entries(inputs.sourceResults ?? {})) {
      if (
        !nodeResults[id] &&
        nodes.some((n) => n.id === id && n.data.kind === "source")
      )
        nodeResults[id] = result;
    }
    // A step given another input is moved when it would be drawn on another card, or to the left of what it now reads from.
    let moved: { x: number; y: number } | undefined;
    if (rewired) {
      const others = nodes.filter((n) => n.id !== nodeId);
      const rightmost = others
        .filter((n) => inputs.nodeIds.includes(n.id))
        .sort((a, b) => b.position.x - a.position.x)[0];
      if (
        rightmost &&
        (node.position.x < rightmost.position.x + 242 ||
          overlapsNode(others, node.position))
      )
        moved = spotAfter(others, rightmost.position);
    }
    const configuredNodes = nodes.map((n) =>
      n.id === nodeId
        ? {
            ...n,
            position: moved ?? n.position,
            data: {
              ...n.data,
              params: structuredClone(params),
              status: "configured" as const,
              errorMessage: undefined,
            },
          }
        : affected.has(n.id) && n.data.kind === "step"
          ? {
              ...n,
              data: {
                ...n.data,
                status:
                  n.data.status === "not_configured"
                    ? ("not_configured" as const)
                    : ("configured" as const),
                errorMessage: undefined,
              },
            }
          : n,
    );
    set({
      graph: { ...graph, nodes: configuredNodes, edges, updatedAt: Date.now() },
      nodeResults,
      attachedDatasetIds: nodes.flatMap((n) =>
        n.data.kind === "source" ? [n.data.datasetId] : [],
      ),
      graphPast: [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT),
      graphFuture: [],
    });
    return true;
  },

  insertStep: (transformId, afterId) => {
    get().ensureGraph();
    const graph = get().graph!;
    const transform = getTransform(transformId);
    if (!transform) return null;
    const upstream = afterId
      ? graph.nodes.find((n) => n.id === afterId && n.data.kind !== "output")
      : undefined;
    if (afterId && !upstream) return null;
    const id = `step-${crypto.randomUUID()}`;
    const node: PrepFlowNode = {
      id,
      type: "step",
      position: upstream
        ? spotAfter(graph.nodes, upstream.position)
        : nextNodePosition(graph.nodes),
      data: {
        kind: "step",
        transformId,
        params: {},
        enabled: true,
        status: "not_configured",
      },
    };
    const edge: Edge | undefined = upstream
      ? {
          id: `edge-${crypto.randomUUID()}`,
          source: upstream.id,
          target: id,
          sourceHandle: "output",
          targetHandle:
            transformId === "join"
              ? "left"
              : transform.multiInput
                ? "0"
                : "input",
        }
      : undefined;
    set({
      graph: {
        ...graph,
        nodes: [...graph.nodes, node],
        edges: edge ? [...graph.edges, edge] : graph.edges,
        updatedAt: Date.now(),
      },
      selectedNodeId: id,
      focusRequest: { nodeId: id, token: (get().focusRequest?.token ?? 0) + 1 },
      graphPast: [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT),
      graphFuture: [],
    });
    return id;
  },

  setTargetColumns: (targetColumns) => {
    const graph = get().graph;
    if (!graph) return;
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    const nodeResults = Object.fromEntries(
      Object.entries(get().nodeResults).filter(([id]) =>
        graph.nodes.some((n) => n.id === id && n.data.kind === "source"),
      ),
    );
    const nodes = graph.nodes.map((n) =>
      n.data.kind === "step" && n.data.status !== "not_configured"
        ? {
            ...n,
            data: {
              ...n.data,
              status: "configured" as const,
              errorMessage: undefined,
            },
          }
        : n,
    );
    set({
      graph: { ...graph, nodes, targetColumns, updatedAt: Date.now() },
      nodeResults,
      graphPast,
      graphFuture: [],
    });
  },

  setNodePosition: (nodeId, position) => {
    const graph = get().graph;
    if (!graph) return;
    const current = graph.nodes.find((n) => n.id === nodeId);
    if (
      !current ||
      (current.position.x === position.x && current.position.y === position.y)
    )
      return;
    const nodes = graph.nodes.map((n) =>
      n.id === nodeId ? { ...n, position } : n,
    );
    set({ graph: { ...graph, nodes } }); // no history push — high-frequency drag updates
  },

  setNodes: (nodes) => {
    const graph = get().graph;
    if (!graph) return;
    set({ graph: { ...graph, nodes } }); // bulk sync from React Flow — no history push
  },

  setEdges: (edges) => {
    const graph = get().graph;
    if (!graph) return;
    set({ graph: { ...graph, edges } });
  },

  connectEdge: (edge) => {
    const graph = get().graph;
    if (!graph) return;
    const edges = [...graph.edges, edge];
    try {
      topologicalSort(graph.nodes, edges);
    } catch {
      return;
    }
    const affected = new Set([
      edge.target,
      ...getDescendantIds(edges, edge.target),
    ]);
    const nodeResults = { ...get().nodeResults };
    affected.forEach((id) => delete nodeResults[id]);
    const nodes = graph.nodes.map((n) =>
      affected.has(n.id) &&
      n.data.kind === "step" &&
      n.data.status !== "not_configured"
        ? {
            ...n,
            data: {
              ...n.data,
              status: "configured" as const,
              errorMessage: undefined,
            },
          }
        : n,
    );
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    set({
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      nodeResults,
      graphPast,
      graphFuture: [],
    });
  },

  removeEdge: (edgeId) => {
    const graph = get().graph;
    if (!graph) return;
    const edge = graph.edges.find((e) => e.id === edgeId);
    const edges = graph.edges.filter((e) => e.id !== edgeId);
    let nodes = graph.nodes;
    const nodeResults = { ...get().nodeResults };
    if (edge) {
      const descendantIds = getDescendantIds(graph.edges, edge.target);
      const affected = new Set([edge.target, ...descendantIds]);
      affected.forEach((id) => delete nodeResults[id]);
      nodes = graph.nodes.map((n) =>
        affected.has(n.id) && n.data.kind === "step"
          ? {
              ...n,
              data: {
                ...n.data,
                status:
                  n.data.status === "not_configured"
                    ? ("not_configured" as const)
                    : ("configured" as const),
              },
            }
          : n,
      );
    }
    const graphPast = [...get().graphPast, graph].slice(-GRAPH_HISTORY_LIMIT);
    set({
      graph: { ...graph, nodes, edges, updatedAt: Date.now() },
      nodeResults,
      graphPast,
      graphFuture: [],
    });
  },

  setNodeResult: (nodeId, result) =>
    set((s) => {
      const nodeResults = { ...s.nodeResults, [nodeId]: result };
      const affected = new Set(
        s.graph ? getDescendantIds(s.graph.edges, nodeId) : [],
      );
      affected.forEach((id) => delete nodeResults[id]);
      const graph = s.graph
        ? {
            ...s.graph,
            nodes: s.graph.nodes.map((n) =>
              affected.has(n.id) &&
              n.data.kind === "step" &&
              n.data.status !== "not_configured"
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      status: "configured" as const,
                      errorMessage: undefined,
                    },
                  }
                : n,
            ),
          }
        : s.graph;
      return { nodeResults, graph };
    }),
  setSelectedNode: (selectedNodeId) => set({ selectedNodeId }),

  undoGraph: () => {
    const { graphPast, graph, graphFuture } = get();
    if (graphPast.length === 0 || !graph) return;
    const previous = graphPast[graphPast.length - 1];
    const nodeResults = Object.fromEntries(
      Object.entries(get().nodeResults).filter(([id]) =>
        previous.nodes.some((n) => n.id === id && n.data.kind === "source"),
      ),
    );
    set({
      graph: previous,
      attachedDatasetIds: previous.nodes.flatMap((n) =>
        n.data.kind === "source" ? [n.data.datasetId] : [],
      ),
      nodeResults,
      graphPast: graphPast.slice(0, -1),
      graphFuture: [graph, ...graphFuture],
    });
  },
  redoGraph: () => {
    const { graphPast, graph, graphFuture } = get();
    if (graphFuture.length === 0 || !graph) return;
    const [next, ...rest] = graphFuture;
    const nodeResults = Object.fromEntries(
      Object.entries(get().nodeResults).filter(([id]) =>
        next.nodes.some((n) => n.id === id && n.data.kind === "source"),
      ),
    );
    set({
      graph: next,
      attachedDatasetIds: next.nodes.flatMap((n) =>
        n.data.kind === "source" ? [n.data.datasetId] : [],
      ),
      nodeResults,
      graphPast: [...graphPast, graph],
      graphFuture: rest,
    });
  },
}));
