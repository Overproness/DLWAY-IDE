"use client";
import { useTheme } from "next-themes";
import { NodeActionsContext } from "./NodeActionsContext";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  useReactFlow,
  useKeyPress,
  useStore,
  useNodesInitialized,
  applyNodeChanges,
  type Connection,
  type NodeChange,
  type EdgeChange,
  type NodeTypes,
  type EdgeTypes,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toast } from "sonner";
import { usePrepFlowStore } from "../../../../lib/ml/preprocessing/prepFlowStore";
import { getTransform } from "../../../../lib/ml/preprocessing/registry";
import type {
  NodeResult,
  PrepFlowNode,
} from "../../../../lib/ml/preprocessing/graph/types";
import {
  copyNodesText,
  parseClipText,
  pasteClip,
} from "../../../../lib/ml/preprocessing/graph/clipboard";
import { SourceNode } from "./SourceNode";
import { StepNode } from "./StepNode";
import { OutputNode } from "./OutputNode";
import { DeletableEdge } from "./DeletableEdge";
import { PALETTE_DRAG_MIME } from "./NodePalette";
import { DATASET_DRAG_MIME } from "../DatasetBrowserPanel";
import {
  canvasToolProps,
  useCanvasTool,
  useNarrowSelectionOnClick,
} from "../../canvas/canvasTool";
import { CanvasToolPanel } from "../../canvas/CanvasToolSwitch";
import { useCanvasClipboard } from "../../canvas/useCanvasClipboard";

const nodeTypes: NodeTypes = {
  source: SourceNode,
  step: StepNode,
  output: OutputNode,
};
// Registered under "default" — every edge PrepFlowCanvas creates (onConnect above) omits `type`,
// so React Flow already falls back to whichever type is registered as "default"; this transparently
// swaps in the hover-delete-button variant with no per-edge changes needed.
const edgeTypes: EdgeTypes = { default: DeletableEdge };
const EMPTY_NODES: PrepFlowNode[] = [];
const EMPTY_EDGES: Edge[] = [];

// Explicit, high-contrast defaults so a connection is unmistakably visible against the dotted
// background regardless of theme — React Flow's own default stroke is a very light gray that's
// easy to miss, which was read as "the connection didn't work" even when it had.
const EDGE_STYLE = { stroke: "#64748b", strokeWidth: 2 };
const EDGE_WARNING_STYLE = { stroke: "hsl(38 92% 50%)", strokeWidth: 2 };

interface PrepFlowCanvasProps {
  onOpenNodeConfig: (nodeId: string) => void;
}

/** Non-blocking schema-compatibility hint for a join's two inputs (PLAN §3.3): true when neither
 *  connected input's columns share an obviously-matching name. Computed fresh on every render
 *  from the CURRENT inputs — not baked into the edge at connect time — so it disappears the
 *  moment the user picks compatible keys manually in the join panel, instead of permanently
 *  showing a stale "no match" label the user has already resolved. */
function hasNoObviousKeyOverlap(
  leftId: string | undefined,
  rightId: string | undefined,
  nodeResults: Record<string, NodeResult>,
): boolean {
  if (!leftId || !rightId) return false;
  const left = nodeResults[leftId];
  const right = nodeResults[rightId];
  if (left?.status !== "ok" || right?.status !== "ok") return false;
  const leftCols = new Set(left.df.columns.map((c) => c.name.toLowerCase()));
  return !right.df.columns.some((c) => leftCols.has(c.name.toLowerCase()));
}

function CanvasInner({ onOpenNodeConfig }: PrepFlowCanvasProps) {
  const graph = usePrepFlowStore((s) => s.graph);
  const setNodePosition = usePrepFlowStore((s) => s.setNodePosition);
  const connectEdge = usePrepFlowStore((s) => s.connectEdge);
  const removeElements = usePrepFlowStore((s) => s.removeElements);
  const pasteNodes = usePrepFlowStore((s) => s.pasteNodes);
  const availableDatasets = usePrepFlowStore((s) => s.availableDatasets);
  const setSelectedNode = usePrepFlowStore((s) => s.setSelectedNode);
  const focusRequest = usePrepFlowStore((s) => s.focusRequest);
  const focusNode = usePrepFlowStore((s) => s.focusNode);
  const nodeResults = usePrepFlowStore((s) => s.nodeResults);
  const addNode = usePrepFlowStore((s) => s.addNode);
  const attachDataset = usePrepFlowStore((s) => s.attachDataset);
  const attachedDatasetIds = usePrepFlowStore((s) => s.attachedDatasetIds);
  const { fitView, screenToFlowPosition } = useReactFlow();
  // Without this React Flow keeps its light colours in dark theme, where the zoom buttons cannot be seen.
  const { resolvedTheme } = useTheme();
  // Select or hand (components/studio/canvas): what dragging on empty canvas does.
  const tool = useCanvasTool();
  const narrowSelection = useNarrowSelectionOnClick();
  const framedGraph = useRef<string | null>(null);
  const handledFocus = useRef<typeof focusRequest>(null);
  const nodesInitialized = useNodesInitialized();
  const isDraggingRef = useRef(false);
  // The nodes a paste put down, to be selected once the store has handed them back.
  const pasteSelectionRef = useRef<ReadonlySet<string> | null>(null);
  const canvasElement = useStore((s) => s.domNode);

  const storeNodes = graph?.nodes ?? EMPTY_NODES;
  const storeEdges = graph?.edges ?? EMPTY_EDGES;
  const [edgeSelection, setEdgeSelection] = useState<
    ReadonlyMap<string, boolean>
  >(new Map());
  const edges = useMemo(
    () =>
      storeEdges.map((edge) =>
        edgeSelection.has(edge.id)
          ? { ...edge, selected: edgeSelection.get(edge.id) }
          : edge,
      ),
    [storeEdges, edgeSelection],
  );

  // Nodes render from LOCAL state, not straight from the store: a drag fires a position
  // NodeChange on every mouse-move frame, and writing each one into the Zustand store would
  // replace `graph` (and every subscriber re-renders — OutlinePanel's topo-sort, StatusBar,
  // this component itself) 60 times a second, which is exactly what made the
  // canvas feel laggy. Local state absorbs the drag frames; only the final position (dragging
  // === false) is committed to the store. Skips re-syncing from the store while a drag is in
  // flight so an unrelated external update (e.g. a background Run finishing) can't clobber the
  // in-progress drag.
  //
  // The store holds the graph; which nodes are selected, and how large each was measured to be,
  // is the canvas's own (React Flow writes both onto the local nodes). Both carry over a re-sync,
  // so a store update — the nodes of a box selection moved together, a run finishing — neither
  // drops the selection nor makes React Flow measure every node again.
  const [localNodes, setLocalNodes] = useState<PrepFlowNode[]>(storeNodes);
  useEffect(() => {
    if (isDraggingRef.current) return;
    const pasted = pasteSelectionRef.current;
    pasteSelectionRef.current = null;
    setLocalNodes((prev) => {
      const kept = new Map(prev.map((n) => [n.id, n]));
      return storeNodes.map((node) => {
        const before = kept.get(node.id);
        const selected = pasted ? pasted.has(node.id) : before?.selected;
        return selected || before?.measured
          ? ({ ...node, selected, measured: before?.measured } as PrepFlowNode)
          : node;
      });
    });
  }, [storeNodes]);

  // Ctrl/Cmd+A selects every node so a bulk Delete/Backspace (deleteKeyCode below) can clear the
  // canvas in one shot — React Flow ships shift-drag box selection and click/multi-click but no
  // "select all". actInsideInputWithModifier:false keeps this from hijacking native text
  // select-all while editing a node's label or a NodeConfigPanel field. Source nodes end up
  // selected too, but they're already exempt from deletion below (attach/detach only), so a
  // select-all-then-delete only clears step/output nodes as intended.
  const selectAllPressed = useKeyPress(["Meta+a", "Control+a"], {
    actInsideInputWithModifier: false,
  });
  const wasSelectAllPressedRef = useRef(false);
  useEffect(() => {
    if (selectAllPressed && !wasSelectAllPressedRef.current) {
      setLocalNodes((prev) =>
        prev.map((n) =>
          n.selected ? n : ({ ...n, selected: true } as PrepFlowNode),
        ),
      );
    }
    wasSelectAllPressedRef.current = selectAllPressed;
  }, [selectAllPressed]);

  useEffect(() => {
    if (!nodesInitialized || !storeNodes.length || !graph) return;
    if (framedGraph.current !== graph.id) {
      framedGraph.current = graph.id;
      void fitView({ padding: 0.2, maxZoom: 1, duration: 0 });
    }
    if (
      focusRequest &&
      handledFocus.current !== focusRequest &&
      storeNodes.some((node) => node.id === focusRequest.nodeId)
    ) {
      handledFocus.current = focusRequest;
      const inputs = storeEdges
        .filter((edge) => edge.target === focusRequest.nodeId)
        .map((edge) => ({ id: edge.source }));
      void fitView({
        nodes: [...inputs, { id: focusRequest.nodeId }],
        padding: 0.25,
        maxZoom: 1,
        duration: 0,
      });
    }
  }, [nodesInitialized, graph, storeNodes, storeEdges, fitView, focusRequest]);
  const nodeActions = useMemo(
    () => ({ openSettings: onOpenNodeConfig }),
    [onOpenNodeConfig],
  );

  // Removal arrives through onDelete below, as one step for everything the key press deletes.
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      setLocalNodes(
        (prev) =>
          applyNodeChanges(
            changes.filter((c) => c.type !== "remove"),
            prev,
          ) as PrepFlowNode[],
      );
      for (const change of changes) {
        if (change.type === "position" && change.position) {
          if (change.dragging) {
            isDraggingRef.current = true;
            continue;
          }
          isDraggingRef.current = false;
          setNodePosition(change.id, change.position);
        }
      }
    },
    [setNodePosition],
  );

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length)
      setEdgeSelection((previous) => {
        const next = new Map(previous);
        selections.forEach((change) => next.set(change.id, change.selected));
        return next;
      });
  }, []);

  // Delete or Backspace on a selection: the nodes, the wires that were selected, and the wires of
  // the nodes that go — one undo step. Source nodes stay (the store refuses them).
  const onDelete = useCallback(
    ({
      nodes: goneNodes,
      edges: goneEdges,
    }: {
      nodes: Node[];
      edges: Edge[];
    }) => {
      const kept = new Set(
        goneNodes
          .filter((n) => (n as PrepFlowNode).data.kind === "source")
          .map((n) => n.id),
      );
      const wires = goneEdges
        .filter((e) => e.selected || !kept.has(e.source))
        .map((e) => e.id);
      removeElements(
        goneNodes.map((n) => n.id),
        wires,
      );
    },
    [removeElements],
  );

  // ── Copy, cut and paste (lib/ml/preprocessing/graph/clipboard.ts) ───────────────────────────
  const copySelected = (cut: boolean): string | null => {
    const ids = new Set(localNodes.filter((n) => n.selected).map((n) => n.id));
    const text = copyNodesText(localNodes, edges, ids);
    if (text === null) return null;
    if (cut) removeElements([...ids], []);
    toast.success(
      `${cut ? "Cut" : "Copied"} ${ids.size} node${ids.size === 1 ? "" : "s"}, paste here or in another project.`,
    );
    return text;
  };
  useCanvasClipboard(canvasElement, {
    copy: () => copySelected(false),
    cut: () => copySelected(true),
    paste: (text, at) => {
      const parsed = parseClipText(text);
      if (!parsed.ok) {
        toast.error(`Nothing was pasted. ${parsed.error}`);
        return;
      }
      const rect = canvasElement?.getBoundingClientRect();
      if (!rect) return;
      const from = screenToFlowPosition({
        x: rect.left + 24,
        y: rect.top + 56,
      });
      const to = screenToFlowPosition({
        x: rect.right - 24,
        y: rect.bottom - 24,
      });
      const result = pasteClip(
        parsed.clip,
        {
          nodes: localNodes,
          attachedDatasetIds,
          datasetNames: new Map(availableDatasets.map((d) => [d.id, d.name])),
          knownTransform: (id) => !!getTransform(id),
        },
        {
          center: screenToFlowPosition(
            at ?? {
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
            },
          ),
          within: { left: from.x, top: from.y, right: to.x, bottom: to.y },
          newId: () => crypto.randomUUID(),
        },
      );
      const notes = [
        result.missingDatasets.length > 0
          ? `this project has no dataset ${result.missingDatasets.map((name) => `“${name}”`).join(", ")}`
          : "",
        result.unknownSteps.length > 0
          ? `unknown step kind${result.unknownSteps.length === 1 ? "" : "s"}: ${result.unknownSteps.join(", ")}`
          : "",
      ].filter(Boolean);
      const added = result.nodes.length + result.attach.length;
      if (added === 0 && result.edges.length === 0) {
        toast.error(
          notes.length > 0
            ? `Nothing was pasted: ${notes.join("; ")}.`
            : "Nothing was pasted, what was copied is already on this canvas.",
        );
        return;
      }
      pasteSelectionRef.current = new Set(result.placed);
      for (const source of result.attach)
        attachDataset(source.datasetId, source.datasetName, source.position);
      pasteNodes(result.nodes, result.edges);
      const summary = `Pasted ${added} node${added === 1 ? "" : "s"}`;
      if (notes.length > 0)
        toast.warning(`${summary}. Left out: ${notes.join("; ")}.`);
      else toast.success(`${summary}.`);
    },
  });

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const targetNode = localNodes.find((n) => n.id === connection.target);
      if (!targetNode || targetNode.data.kind !== "step") return;
      const transform = getTransform(targetNode.data.transformId);
      if (!transform) return;

      // Port cardinality (PLAN §3.3): single-input transforms accept exactly one edge; multiInput
      // ones (join/union) accept one edge per distinct handle.
      const existingInputs = edges.filter(
        (e) => e.target === connection.target,
      );
      const maxInputs = transform.multiInput ? Infinity : 1;
      const sameHandleTaken = existingInputs.some(
        (e) => e.targetHandle === connection.targetHandle,
      );
      if (sameHandleTaken || existingInputs.length >= maxInputs) return;

      const edge: Edge = {
        id: `edge-${crypto.randomUUID()}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        animated: false,
        style: EDGE_STYLE,
      };
      connectEdge(edge);
    },
    [localNodes, edges, connectEdge],
  );

  // Re-derives each join edge's compatibility hint from CURRENT state on every render (see
  // hasNoObviousKeyOverlap above) instead of trusting a label baked in at connect time — this is
  // also where every edge gets its explicit, high-contrast stroke.
  const displayEdges = useMemo(() => {
    return edges.map((edge) => {
      const targetNode = storeNodes.find((n) => n.id === edge.target);
      if (
        targetNode?.data.kind === "step" &&
        targetNode.data.transformId === "join"
      ) {
        const keyPairs = (targetNode.data.params as { keyPairs?: unknown[] })
          .keyPairs;
        const alreadyConfigured =
          Array.isArray(keyPairs) && keyPairs.length > 0;
        const leftEdge = edges.find(
          (e) => e.target === edge.target && e.targetHandle === "left",
        );
        const rightEdge = edges.find(
          (e) => e.target === edge.target && e.targetHandle === "right",
        );
        const showWarning =
          !alreadyConfigured &&
          hasNoObviousKeyOverlap(
            leftEdge?.source,
            rightEdge?.source,
            nodeResults,
          );
        return {
          ...edge,
          label: showWarning
            ? "No matching column names, pick join keys manually."
            : undefined,
          style: showWarning ? EDGE_WARNING_STYLE : EDGE_STYLE,
        };
      }
      return { ...edge, style: EDGE_STYLE };
    });
  }, [edges, storeNodes, nodeResults]);

  // Drag-and-drop from NodePalette (PLAN §3.2): drop creates an unconfigured node with ZERO
  // params at the cursor position — no auto-populated defaults, matching the redesign's explicit
  // "nothing hardcoded until the user configures it" requirement. Also accepts a drag from
  // DatasetBrowserPanel's "Datasets" tab, attaching the dropped dataset as a Source node right
  // where it was dropped instead of the default cascading auto-placement.
  const onDragOver = useCallback((e: DragEvent) => {
    if (
      e.dataTransfer.types.includes(PALETTE_DRAG_MIME) ||
      e.dataTransfer.types.includes(DATASET_DRAG_MIME)
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    }
  }, []);

  const onDrop = useCallback(
    (e: DragEvent) => {
      const transformId = e.dataTransfer.getData(PALETTE_DRAG_MIME);
      if (transformId && getTransform(transformId)) {
        e.preventDefault();
        const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
        const node: PrepFlowNode = {
          id: `step-${crypto.randomUUID()}`,
          type: "step",
          position,
          data: {
            kind: "step",
            transformId,
            params: {},
            enabled: true,
            status: "not_configured",
          },
        };
        addNode(node);
        focusNode(node.id);
        onOpenNodeConfig(node.id);
        return;
      }

      const datasetPayload = e.dataTransfer.getData(DATASET_DRAG_MIME);
      if (!datasetPayload) return;
      e.preventDefault();
      let dataset: { id: string; name: string };
      try {
        dataset = JSON.parse(datasetPayload);
      } catch {
        return;
      }
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      if (!attachedDatasetIds.includes(dataset.id)) {
        attachDataset(dataset.id, dataset.name, position);
      }
      setSelectedNode(`source-${dataset.id}`);
    },
    [
      screenToFlowPosition,
      focusNode,
      onOpenNodeConfig,
      addNode,
      setSelectedNode,
      attachDataset,
      attachedDatasetIds,
    ],
  );

  return (
    <NodeActionsContext.Provider value={nodeActions}>
      <ReactFlow
        nodes={localNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onDelete={onDelete}
        onNodeClick={(event, node) => {
          narrowSelection(event, node);
          setSelectedNode(node.id);
        }}
        onNodeDoubleClick={(_, node) => {
          if (node.data.kind === "step") onOpenNodeConfig(node.id);
        }}
        onPaneClick={() => setSelectedNode(null)}
        onDragOver={onDragOver}
        onDrop={onDrop}
        deleteKeyCode={["Backspace", "Delete"]}
        elevateNodesOnSelect={false}
        {...canvasToolProps(tool)}
        onlyRenderVisibleElements
        colorMode={resolvedTheme === "dark" ? "dark" : "light"}
        className="bg-studio-bg"
      >
        <Background gap={16} />
        <CanvasToolPanel />
        <Controls />
        <CanvasMap />
      </ReactFlow>
    </NodeActionsContext.Provider>
  );
}

/** The overview of the flow, in the Model Builder's look. Left out when the canvas is too narrow for it to leave room for the
 *  flow itself (a narrow window, or the side panels open). */
function CanvasMap() {
  const width = useStore((s) => s.width);
  if (width > 0 && width < 560) return null;
  return (
    <MiniMap
      pannable
      zoomable
      position="bottom-right"
      ariaLabel="Flow map"
      nodeColor="hsl(var(--primary) / 0.55)"
      nodeStrokeWidth={0}
      nodeBorderRadius={6}
      bgColor="hsl(var(--card))"
      maskColor="hsl(var(--foreground) / 0.07)"
      style={{ width: 168, height: 112 }}
      className="!mb-4 !mr-4 overflow-hidden rounded-[10px] border border-border"
    />
  );
}

export const PrepFlowCanvas = memo(function PrepFlowCanvas(
  props: PrepFlowCanvasProps,
) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
});
