"use client";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, type DragEvent, type Dispatch, type SetStateAction } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  useReactFlow,
  useStore,
  Panel,
  applyNodeChanges,
  applyEdgeChanges,
  type Connection,
  type NodeChange,
  type EdgeChange,
  type NodeTypes,
  type EdgeTypes,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { canvasToolProps, useCanvasTool, useNarrowSelectionOnClick } from "@/components/studio/canvas/canvasTool";
import { CanvasToolPanel } from "@/components/studio/canvas/CanvasToolSwitch";
import { useCanvasClipboard } from "@/components/studio/canvas/useCanvasClipboard";
import type { Area } from "@/lib/studio/canvasPlacement";
import { portsOf } from "@/lib/pipelines/adapters/registry";
import { createKindResolver, portKindsCompatible } from "@/lib/pipelines/graph/portKinds";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { boxId, boxPosition, collapsedView, edgeKeyOf, groupFrame, groupSteps, normalizeGroups, setCollapsed, ungroup, type CanvasObjects } from "@/lib/pipelines/canvasObjects";
import { StickyNote, Group as GroupIcon } from "lucide-react";
import { AnnotationNode, GroupBoxNode, GroupFrameNode } from "./CanvasObjectNodes";
import { OperationNode } from "./OperationNode";
import { NodeActionsContext } from "./nodeActions";
import { DeletableEdge, type DeletableEdgeData } from "./DeletableEdge";
import type { OperationNodeData } from "./graphMapping";
import { PIPELINE_ASSET_DRAG_MIME, PIPELINE_OPERATION_DRAG_MIME, type DraggedAssetPayload, type DraggedOperationPayload } from "./AssetDragPanel";

const nodeTypes: NodeTypes = { operation: OperationNode, annotation: AnnotationNode, groupbox: GroupBoxNode, groupframe: GroupFrameNode };
const edgeTypes: EdgeTypes = { default: DeletableEdge };

interface PipelineCanvasProps {
  nodes: Node<OperationNodeData>[];
  edges: Edge[];
  /** Like React's own state setters: the canvas hands over what changed as a function of the current nodes (edges) and never keeps a
   *  copy of its own — so what it reports can't undo something added meanwhile, however the changes interleave. */
  onNodesUpdate: Dispatch<SetStateAction<Node<OperationNodeData>[]>>;
  onEdgesUpdate: Dispatch<SetStateAction<Edge[]>>;
  /** Annotations and groups of steps, and how they are changed. */
  canvas: CanvasObjects;
  onCanvasUpdate: Dispatch<SetStateAction<CanvasObjects>>;
  /** Bump to fit the whole graph in view (a step was added off-screen, say). */
  fitSignal?: number;
  onOpenNodeConfig: (nodeId: string) => void;
  onDropAsset: (payload: DraggedAssetPayload, position: { x: number; y: number }) => void;
  onDropOperation: (payload: DraggedOperationPayload, position: { x: number; y: number }) => void;
  /** The steps with these ids as clipboard text (and, for a cut, removed); null when there are none. */
  onCopySteps: (ids: string[], cut: boolean) => string | null;
  /** Clipboard text to add as steps around `center`, kept inside `within` — the part of the canvas on screen. */
  onPasteSteps: (text: string, place: { center: { x: number; y: number }; within: Area }) => void;
}

function PipelineCanvasInner({ nodes, edges, onNodesUpdate, onEdgesUpdate, canvas, onCanvasUpdate, fitSignal, onOpenNodeConfig, onDropAsset, onDropOperation, onCopySteps, onPasteSteps }: PipelineCanvasProps) {
  const { screenToFlowPosition, fitView } = useReactFlow();
  // Without this React Flow keeps its light colours in dark theme, where the zoom buttons cannot be seen.
  const { resolvedTheme } = useTheme();
  const canvasElement = useStore((state) => state.domNode);

  // Copy, cut and paste of the selected steps. A paste lands where the pointer is over the canvas,
  // else in the middle of what is shown.
  const selectedIds = () => nodes.filter((node) => node.selected).map((node) => node.id);
  useCanvasClipboard(canvasElement, {
    copy: () => onCopySteps(selectedIds(), false),
    cut: () => onCopySteps(selectedIds(), true),
    paste: (text, at) => {
      const rect = canvasElement?.getBoundingClientRect();
      if (!rect) return;
      const from = screenToFlowPosition({ x: rect.left + 24, y: rect.top + 56 });
      const to = screenToFlowPosition({ x: rect.right - 24, y: rect.bottom - 24 });
      onPasteSteps(text, {
        center: screenToFlowPosition(at ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }),
        within: { left: from.x, top: from.y, right: to.x, bottom: to.y },
      });
    },
  });
  // Select or hand (components/studio/canvas): what dragging on empty canvas does.
  const tool = useCanvasTool();
  const narrowSelection = useNarrowSelectionOnClick();

  // Fit the graph in view when asked, once the node that prompted it has been drawn.
  useEffect(() => {
    if (!fitSignal) return;
    const frame = requestAnimationFrame(() => void fitView({ duration: 250, padding: 0.25 }));
    return () => cancelAnimationFrame(frame);
  }, [fitSignal, fitView]);

  // React Flow reports one gesture as several changes in the same tick (deleting a node removes the node AND its edges), and
  // measures nodes as they appear. Each change is handed over as an update of the current state, so they queue up in order
  // and none can undo another — or a step added from outside in between.
  // Groups (collapsed into one box, or framed) and annotations are drawn from the canvas objects; only the steps are the graph.
  const nodeIds = useMemo(() => nodes.map((n) => n.id), [nodes]);
  const groups = useMemo(() => normalizeGroups(canvas.groups, nodeIds), [canvas.groups, nodeIds]);
  const positions = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n.position])), [nodes]);
  const asPipelineEdge = (e: Edge) => ({ sourceNodeId: e.source, sourcePort: e.sourceHandle ?? "output", targetNodeId: e.target, targetPort: e.targetHandle ?? "primary" });
  const view = useMemo(() => collapsedView(groups, edges.map(asPipelineEdge)), [groups, edges]);
  const labelOf = useCallback((nodeId: string, port: string) => `${operationLabel(nodes.find((n) => n.id === nodeId)?.data.operationId ?? "")} · ${port}`, [nodes]);

  const displayNodes = useMemo(() => {
    const out: Node[] = [];
    const rename = (id: string) => (name: string) => onCanvasUpdate((c) => ({ ...c, groups: c.groups.map((g) => (g.id === id ? { ...g, name } : g)) }));
    for (const g of groups) {
      if (g.collapsed) continue;
      const frame = groupFrame(g, positions);
      if (!frame) continue;
      out.push({
        id: `frame:${g.id}`, type: "groupframe", position: { x: frame.x, y: frame.y }, style: { width: frame.width, height: frame.height }, zIndex: -2, draggable: false, selectable: false, focusable: false,
        data: { groupId: g.id, name: g.name, onRename: rename(g.id), onCollapse: () => onCanvasUpdate((c) => ({ ...c, groups: setCollapsed(c.groups, g.id, true) })), onUngroup: () => onCanvasUpdate((c) => ({ ...c, groups: ungroup(c.groups, g.id) })) },
      });
    }
    for (const a of canvas.annotations) {
      out.push({
        id: `note:${a.id}`, type: "annotation", position: { x: a.x, y: a.y }, style: { width: a.width, height: a.height }, zIndex: -1,
        data: {
          text: a.text,
          color: a.color,
          onChange: (patch: { text?: string; color?: typeof a.color }) => onCanvasUpdate((c) => ({ ...c, annotations: c.annotations.map((x) => (x.id === a.id ? { ...x, ...patch } : x)) })),
          onResize: (size: { width: number; height: number }) => onCanvasUpdate((c) => ({ ...c, annotations: c.annotations.map((x) => (x.id === a.id ? { ...x, ...size } : x)) })),
          onRemove: () => onCanvasUpdate((c) => ({ ...c, annotations: c.annotations.filter((x) => x.id !== a.id) })),
        },
      });
    }
    for (const n of nodes) if (!view.hidden.has(n.id)) out.push(n);
    for (const box of view.boxes) {
      const g = groups.find((x) => x.id === box.groupId)!;
      out.push({
        id: boxId(box.groupId), type: "groupbox", position: boxPosition(g, positions),
        data: {
          groupId: box.groupId, name: box.name, size: box.size, inputs: box.inputs, outputs: box.outputs,
          labelOf: (port: { nodeId: string; port: string }) => labelOf(port.nodeId, port.port),
          onRename: rename(box.groupId),
          onExpand: () => onCanvasUpdate((c) => ({ ...c, groups: setCollapsed(c.groups, box.groupId, false) })),
          onUngroup: () => onCanvasUpdate((c) => ({ ...c, groups: ungroup(c.groups, box.groupId) })),
        },
      });
    }
    return out;
  }, [groups, positions, canvas.annotations, nodes, view, labelOf, onCanvasUpdate]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const ours: NodeChange[] = [];
      for (const c of changes) {
        const id = "id" in c ? c.id : "";
        if (id.startsWith("note:")) {
          const noteId = id.slice(5);
          if (c.type === "position" && c.position) onCanvasUpdate((cv) => ({ ...cv, annotations: cv.annotations.map((a) => (a.id === noteId ? { ...a, x: Math.round(c.position!.x), y: Math.round(c.position!.y) } : a)) }));
          else if (c.type === "remove") onCanvasUpdate((cv) => ({ ...cv, annotations: cv.annotations.filter((a) => a.id !== noteId) }));
        } else if (id.startsWith("group:")) {
          const groupId = id.slice(6);
          const group = groups.find((g) => g.id === groupId);
          if (c.type === "position" && c.position && group) {
            const at = boxPosition(group, positions);
            const dx = c.position.x - at.x;
            const dy = c.position.y - at.y;
            const members = new Set(group.nodeIds);
            if (dx !== 0 || dy !== 0) onNodesUpdate((current) => current.map((n) => (members.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)));
          } else if (c.type === "remove") onCanvasUpdate((cv) => ({ ...cv, groups: ungroup(cv.groups, groupId) }));
        } else if (id.startsWith("frame:")) {
          // the frame follows its steps
        } else {
          ours.push(c);
        }
      }
      if (ours.length === 0) return;
      onNodesUpdate((current) => applyNodeChanges(ours, current) as Node<OperationNodeData>[]);
      const removed = new Set(ours.filter((c) => c.type === "remove").map((c) => c.id));
      if (removed.size > 0) onEdgesUpdate((current) => current.filter((e) => !removed.has(e.source) && !removed.has(e.target)));
    },
    [onNodesUpdate, onEdgesUpdate, onCanvasUpdate, groups, positions],
  );

  const selectedSteps = nodes.filter((n) => n.selected).map((n) => n.id);
  const groupSelected = () => {
    const made = groupSteps(canvas.groups, selectedSteps, `group_${crypto.randomUUID().slice(0, 8)}`, "Group");
    if (made.ok) onCanvasUpdate((c) => ({ ...c, groups: made.groups }));
  };
  const addNote = () => {
    const rect = canvasElement?.getBoundingClientRect();
    const at = rect ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 3 }) : { x: 80, y: 40 };
    onCanvasUpdate((c) => ({ ...c, annotations: [...c.annotations, { id: `note_${crypto.randomUUID().slice(0, 8)}`, x: Math.round(at.x - 110), y: Math.round(at.y), width: 220, height: 110, color: "yellow", text: "" }] }));
  };

  const onEdgesChange = useCallback((changes: EdgeChange[]) => onEdgesUpdate((current) => applyEdgeChanges(changes, current)), [onEdgesUpdate]);

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || !connection.targetHandle) return;
      const edge: Edge = {
        id: `e-${crypto.randomUUID()}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
      };
      // Reject a second edge into an already-connected input port — every registered adapter's
      // input ports this pass are single-connection (no join/union-style multi-input operation
      // exists yet in the Pipelines catalogue).
      onEdgesUpdate((current) => (current.some((e) => e.target === connection.target && e.targetHandle === connection.targetHandle) ? current : [...current, edge]));
    },
    [onEdgesUpdate],
  );

  // A wire may only join compatible artifact kinds (a Dataset can't feed a model input), and
  // never a node to itself — rejected while drawing, rather than only reported later in the Run panel.
  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      if (connection.source === connection.target) return false;
      const dataOf = (nodeId: string) => nodes.find((n) => n.id === nodeId)?.data;
      const sourcePort = portsOf(dataOf(connection.source)?.operationId ?? "", dataOf(connection.source)?.config)?.outputs.find((p) => p.name === connection.sourceHandle);
      const targetPort = portsOf(dataOf(connection.target)?.operationId ?? "", dataOf(connection.target)?.config)?.inputs.find((p) => p.name === connection.targetHandle);
      if (!sourcePort || !targetPort) return false;
      // What comes out of a control step (Branch, Merge) is whatever went in, so the wire's real kind is found by following it back.
      const kindOf = createKindResolver(
        nodes.map((n) => ({
          id: n.id,
          operationId: n.data.operationId,
          config: n.data.config,
        })),
        edges.map((e) => ({
          sourceNodeId: e.source,
          sourcePort: e.sourceHandle ?? "",
          targetNodeId: e.target,
          targetPort: e.targetHandle ?? "",
        })),
      );
      return portKindsCompatible(kindOf(connection.source, sourcePort.name) ?? sourcePort.kind, targetPort.kind);
    },
    [nodes, edges],
  );

  const onDragOver = useCallback((e: DragEvent) => {
    if (e.dataTransfer.types.includes(PIPELINE_ASSET_DRAG_MIME) || e.dataTransfer.types.includes(PIPELINE_OPERATION_DRAG_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  }, []);

  const onDrop = useCallback(
    (e: DragEvent) => {
      const assetRaw = e.dataTransfer.getData(PIPELINE_ASSET_DRAG_MIME);
      const operationRaw = e.dataTransfer.getData(PIPELINE_OPERATION_DRAG_MIME);
      if (!assetRaw && !operationRaw) return;
      e.preventDefault();
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      if (assetRaw) onDropAsset(JSON.parse(assetRaw) as DraggedAssetPayload, position);
      else onDropOperation(JSON.parse(operationRaw) as DraggedOperationPayload, position);
    },
    [screenToFlowPosition, onDropAsset, onDropOperation],
  );

  // An edge's delete button removes it from whatever the edges are by then. A wire to or from a collapsed group runs to its box (and cannot be removed from there).
  const viewByKey = new Map(view.edges.map((v) => [v.edgeKey, v]));
  const displayEdges: Edge[] = edges.flatMap((e) => {
    const ve = viewByKey.get(edgeKeyOf(asPipelineEdge(e)));
    if (!ve) return []; // inside a collapsed group
    const moved = ve.source !== e.source || ve.target !== e.target;
    return [
      {
        ...e,
        ...(moved ? { source: ve.source, sourceHandle: ve.sourceHandle, target: ve.target, targetHandle: ve.targetHandle, deletable: false } : {}),
        data: {
          ...(e.data as DeletableEdgeData | undefined),
          readOnly: moved,
          onDelete: (edgeId: string) => onEdgesUpdate((current) => current.filter((x) => x.id !== edgeId)),
        },
      },
    ];
  });

  const actions = useMemo(() => ({ openSettings: onOpenNodeConfig }), [onOpenNodeConfig]);

  return (
    <NodeActionsContext.Provider value={actions}>
      <ReactFlow
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onNodeClick={narrowSelection}
        onNodeDoubleClick={(_, node) => onOpenNodeConfig(node.id)}
        onDragOver={onDragOver}
        onDrop={onDrop}
        deleteKeyCode={["Backspace", "Delete"]}
        elevateNodesOnSelect={false}
        {...canvasToolProps(tool)}
        fitView
        colorMode={resolvedTheme === "dark" ? "dark" : "light"}
        className="bg-studio-bg"
      >
        <Background gap={16} />
        <CanvasToolPanel />
        <Panel position="top-left" className="flex gap-1.5">
          <button type="button" className="flex items-center gap-1 rounded-md border border-studio-border bg-studio-panel px-2 py-1 text-[11px] hover:bg-foreground/5" onClick={addNote} title="Add a coloured note to the canvas">
            <StickyNote className="h-3 w-3" /> Note
          </button>
          <button
            type="button"
            className="flex items-center gap-1 rounded-md border border-studio-border bg-studio-panel px-2 py-1 text-[11px] hover:bg-foreground/5 disabled:opacity-40"
            onClick={groupSelected}
            disabled={selectedSteps.length < 2}
            title={selectedSteps.length < 2 ? "Select two or more steps to group them" : "Group the selected steps, so they can be collapsed into one box"}
          >
            <GroupIcon className="h-3 w-3" /> Group
          </button>
        </Panel>
        <Controls />
        <MiniMap pannable zoomable className="!bg-studio-panel" />
      </ReactFlow>
    </NodeActionsContext.Provider>
  );
}

export function PipelineCanvas(props: PipelineCanvasProps) {
  return (
    <ReactFlowProvider>
      <PipelineCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
