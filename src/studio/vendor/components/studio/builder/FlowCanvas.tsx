"use client";

// The React Flow surface. It is handed the graph as a list of node views and tells its owner what
// the person did — selected, moved, connected, deleted, dropped — and holds nothing of the graph
// itself.
//
// What it does hold is React Flow's own working state: each node's measured size, positions
// mid-drag, and which nodes are selected. A drag reports a new position on every pointer move;
// keeping those frames here (and committing only where the drag ends) is what stops a drag from
// re-rendering the whole builder. Memoized, so the builder re-rendering for its own reasons does
// not touch the canvas either.
//
// The selection is the canvas's while the person is picking: a box drawn across the layers changes
// it on every pointer move, and each change is reported to the editor. What the editor sends back
// is an echo that can be a step behind, so it is not applied. The editor's selection is taken only
// when the editor decided it — `selectionRevision` moved.

import { memo, useCallback, useMemo, useState, type DragEvent, type MouseEvent } from "react";
import {
  Background,
  ConnectionLineType,
  MiniMap,
  ReactFlow,
  applyNodeChanges,
  useReactFlow,
  type Connection as FlowConnection,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type Node,
  type NodeChange,
  type NodeTypes,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useTheme } from "next-themes";
import { canvasToolProps, useCanvasTool, useNarrowSelectionOnClick } from "../canvas/canvasTool";
import { BuilderEdge, type BuilderEdgeData, type EdgeShapeView } from "./BuilderEdge";
import { FrameNode, LayerNode, NoteNode, type BuilderNodeFlowData } from "./BuilderNode";
import { canConnect } from "./graph";
import { getLayerDef } from "./layerRegistry";
import { GRID, LAYER_DRAG_TYPE, NODE_WIDTH, categoryColor } from "./nodeMeta";
import type { Connection } from "./types";

export interface NodeView {
  id: string;
  kind: "layer" | "note" | "frame";
  x: number;
  y: number;
  selected: boolean;
  data: BuilderNodeFlowData;
}

type FlowNode = Node<BuilderNodeFlowData>;

const nodeTypes: NodeTypes = { layer: LayerNode, note: NoteNode, frame: FrameNode };
// Registered as "default", the type React Flow gives an edge that names none.
const edgeTypes: EdgeTypes = { default: BuilderEdge };

function sameData(a: BuilderNodeFlowData, b: BuilderNodeFlowData): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
}

/** The React Flow node for a view. The previous node object is kept when nothing it shows has
 *  changed, and its measured size is carried over when something has. A node already on the canvas
 *  stays selected or not as it is there, unless the editor's selection is being adopted. */
function toFlowNode(view: NodeView, previous: FlowNode | undefined, adoptSelection: boolean): FlowNode {
  const data = previous && sameData(previous.data, view.data) ? previous.data : view.data;
  const selected = adoptSelection || !previous ? view.selected : !!previous.selected;
  if (previous && previous.data === data && previous.type === view.kind && previous.position.x === view.x && previous.position.y === view.y && !!previous.selected === selected) {
    return previous;
  }
  return {
    ...(previous?.measured ? { measured: previous.measured } : null),
    id: view.id,
    type: view.kind,
    position: { x: view.x, y: view.y },
    selected,
    data,
    // A group box sits behind the layers and lets the pointer through, except on its label.
    ...(view.kind === "frame" ? { zIndex: -1, style: { pointerEvents: "none" as const } } : null),
  };
}

interface FlowCanvasProps {
  view: NodeView[];
  connections: Connection[];
  /** Layers can be moved, connected and deleted. They can always be selected and read. */
  editable: boolean;
  gridSnap: boolean;
  showMinimap: boolean;
  /** Moves when the editor, not the canvas, decided what is selected (editorState.ts). */
  selectionRevision: number;
  /** What the person picked on the canvas. */
  onSelect: (ids: string[]) => void;
  onMove: (positions: Record<string, { x: number; y: number }>) => void;
  onRemove: (nodeIds: string[], connectionIds: string[]) => void;
  onConnect: (from: string, fromPort: number, to: string, toPort: number) => void;
  onDropLayer: (layer: string, position: { x: number; y: number }) => void;
  /** The "+" on a connection: choose a layer to put there. */
  onInsertOn: (connectionId: string) => void;
  /** A double-click on empty canvas: choose a layer to put at that point. */
  onAddAt: (position: { x: number; y: number }) => void;
  /** What flows through each connection and what is wrong with it, by connection id (shapes/). */
  edgeShapes?: ReadonlyMap<string, EdgeShapeView>;
  /** Write every connection's shape on it, not only the hovered and the broken. */
  showShapes?: boolean;
}

export const FlowCanvas = memo(function FlowCanvas({
  view,
  connections,
  editable,
  gridSnap,
  showMinimap,
  selectionRevision,
  onSelect,
  onMove,
  onRemove,
  onConnect,
  onDropLayer,
  onInsertOn,
  onAddAt,
  edgeShapes,
  showShapes,
}: FlowCanvasProps) {
  const { screenToFlowPosition } = useReactFlow();
  const { resolvedTheme } = useTheme();
  const tool = useCanvasTool();
  const narrowSelection = useNarrowSelectionOnClick();

  const [flow, setFlow] = useState<{ of: NodeView[] | null; selection: number | null; nodes: FlowNode[] }>({ of: null, selection: null, nodes: [] });
  const [dragging, setDragging] = useState(false);
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(new Set());

  // Take the graph's latest picture — but not in the middle of a drag, whose positions are newer
  // than anything the graph has.
  if ((flow.of !== view || flow.selection !== selectionRevision) && !dragging) {
    const adoptSelection = flow.selection !== selectionRevision;
    const previous = new Map(flow.nodes.map((node) => [node.id, node]));
    const nodes = view.map((entry) => toFlowNode(entry, previous.get(entry.id), adoptSelection));
    const unchanged = nodes.length === flow.nodes.length && nodes.every((node, index) => node === flow.nodes[index]);
    setFlow({ of: view, selection: selectionRevision, nodes: unchanged ? flow.nodes : nodes });
    // A selection the editor made is of layers; connections picked before it are let go, so that
    // Delete removes what is shown as selected and nothing else.
    if (adoptSelection && selectedEdges.size > 0) setSelectedEdges(new Set());
  }

  const toCanvasPoint = useCallback(
    (clientX: number, clientY: number) => {
      const point = screenToFlowPosition({ x: clientX, y: clientY });
      const snap = (value: number) => (gridSnap ? Math.round(value / GRID) * GRID : Math.round(value));
      return { x: snap(point.x - NODE_WIDTH / 2), y: snap(point.y - 28) };
    },
    [gridSnap, screenToFlowPosition],
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      // Removal is the graph's to do; it arrives through onDelete as one step.
      const applied = changes.filter((change) => change.type !== "remove");
      if (applied.length > 0) setFlow((current) => ({ ...current, nodes: applyNodeChanges(applied, current.nodes) }));

      let nowDragging: boolean | null = null;
      const settled: Record<string, { x: number; y: number }> = {};
      for (const change of changes) {
        if (change.type !== "position" || !change.position) continue;
        if (change.dragging) nowDragging = true;
        else {
          settled[change.id] = change.position;
          nowDragging ??= false;
        }
      }
      if (nowDragging !== null) setDragging(nowDragging);
      if (Object.keys(settled).length > 0) onMove(settled);
    },
    [onMove],
  );

  const handleEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length === 0) return;
    setSelectedEdges((current) => {
      const next = new Set(current);
      for (const change of selections) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      return next;
    });
  }, []);

  const handleSelectionChange = useCallback(({ nodes }: OnSelectionChangeParams) => onSelect(nodes.map((node) => node.id)), [onSelect]);

  const handleDelete = useCallback(
    ({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) =>
      onRemove(
        nodes.map((node) => node.id),
        edges.map((edge) => edge.id),
      ),
    [onRemove],
  );

  const handleConnect = useCallback(
    (connection: FlowConnection) => onConnect(connection.source, Number(connection.sourceHandle ?? 0), connection.target, Number(connection.targetHandle ?? 0)),
    [onConnect],
  );

  const isValidConnection = useCallback(
    (connection: FlowConnection | Edge) => canConnect(connections, connection.source, connection.target, connection.targetHandle == null ? null : Number(connection.targetHandle)),
    [connections],
  );

  const removeConnection = useCallback((id: string) => onRemove([], [id]), [onRemove]);
  const edgeData = useMemo<BuilderEdgeData>(() => ({ editable, onDelete: removeConnection, onInsert: onInsertOn, showShapes: !!showShapes }), [editable, removeConnection, onInsertOn, showShapes]);
  const edges = useMemo<Edge<BuilderEdgeData>[]>(
    () =>
      connections.map((connection) => ({
        id: connection.id,
        source: connection.fromNode,
        sourceHandle: String(connection.fromPort),
        target: connection.toNode,
        targetHandle: String(connection.toPort),
        type: "default",
        selected: selectedEdges.has(connection.id),
        data: edgeShapes?.has(connection.id) ? { ...edgeData, info: edgeShapes.get(connection.id) } : edgeData,
      })),
    [connections, edgeData, edgeShapes, selectedEdges],
  );

  const handleDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();
      const layer = event.dataTransfer.getData(LAYER_DRAG_TYPE);
      if (layer && editable) onDropLayer(layer, toCanvasPoint(event.clientX, event.clientY));
    },
    [editable, onDropLayer, toCanvasPoint],
  );

  const handleDragOver = useCallback((event: DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDoubleClick = useCallback(
    (event: MouseEvent) => {
      if (!editable || !(event.target as HTMLElement).classList.contains("react-flow__pane")) return;
      onAddAt(toCanvasPoint(event.clientX, event.clientY));
    },
    [editable, onAddAt, toCanvasPoint],
  );

  return (
    <ReactFlow
      nodes={flow.nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={handleNodesChange}
      onEdgesChange={handleEdgesChange}
      onSelectionChange={handleSelectionChange}
      onNodeClick={narrowSelection}
      onDelete={handleDelete}
      onConnect={handleConnect}
      isValidConnection={isValidConnection}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDoubleClick={handleDoubleClick}
      deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
      nodesDraggable={editable}
      nodesConnectable={editable}
      snapToGrid={gridSnap}
      snapGrid={[GRID, GRID]}
      {...canvasToolProps(tool)}
      panOnScroll
      zoomOnDoubleClick={false}
      minZoom={0.2}
      maxZoom={2}
      elevateNodesOnSelect={false}
      connectionLineType={ConnectionLineType.Bezier}
      connectionLineStyle={{ stroke: "hsl(var(--primary))", strokeWidth: 2 }}
      colorMode={resolvedTheme === "dark" ? "dark" : "light"}
      className="!bg-transparent"
    >
      <Background gap={GRID} size={1.2} color="hsl(var(--foreground) / 0.1)" />
      {showMinimap && view.length > 0 && (
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          ariaLabel="Model map"
          nodeColor={(node) => categoryColor(getLayerDef((node.data as BuilderNodeFlowData).nodeType)?.category)}
          nodeStrokeWidth={0}
          nodeBorderRadius={6}
          bgColor="hsl(var(--card))"
          maskColor="hsl(var(--foreground) / 0.07)"
          style={{ width: 168, height: 112 }}
          className="!mb-[68px] !mr-4 overflow-hidden rounded-[10px] border border-border"
        />
      )}
    </ReactFlow>
  );
});
