"use client";

// Model Builder's workspace: a model drawn as a graph of layers, and trained from it.
//
// The frame is quiet — a header, the canvas with the model's name on it, a one-line dock — and
// everything dense is one step away: the layer rail to browse and drag from, the inspector for the
// selected layer, and the dock's tabs for the run, the per-layer resources, the problems and the
// generated code.
//
// State lives in two hooks: useBuilderGraph (the graph, its history, what the project stores, the
// generated code) and useTrainingRun (the run on the Studio's one runner). This file lays the
// pieces out and wires what a person does to those hooks; each piece is its own file beside it.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ReactFlowProvider, useReactFlow, useViewport } from "@xyflow/react";
import { Boxes, Braces, Check, Code2, Cpu, Grid3x3, LayoutList, ListPlus, Lock, Map as MapIcon, Maximize, Minus, PanelLeftOpen, Play, Plus, Redo2, Ruler, ScanLine, SlidersHorizontal, Square, Undo2, Unlock } from "lucide-react";
import { worstFor, xrayByNode, xrayFindings } from "@/lib/xray/view";
import type { XrayFrame } from "@/lib/xray/rules";
import { exp, XrayDepthStrip } from "./XrayViews";
import { topoSort } from "./tfCodeGenerator";
import { toast } from "sonner";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { stepForAsset, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";
import { readSavedModel } from "@/lib/ml/readSavedModel";
import { builderRunContext, modelNameForVersion } from "@/lib/ml/runContext";
import { asSeed, freshSeed } from "@/lib/repro/seed";
import { looksLikeGpuLoss } from "@/lib/training/gpuLoss";
import { newGroupId, seedsFor } from "@/lib/experiments/groups";
import { startFor } from "@/lib/repro/capsule/builder";
import { summaryOf } from "@/lib/dataHub/integrity/builder";
import { blockingOf } from "@/lib/dataHub/integrity/scan";
import { useIntegrity } from "./useIntegrity";
import { enqueueTraining } from "@/lib/studio/trainingQueue";
import { assertDatasetAvailable } from "@/lib/dataHub/dependencies";
import { getActiveProject } from "@/lib/project-store";
import { OPEN_VIEW_EVENT, consumeOpenViewRequest, peekOpenViewRequest, requestOpenView, type OpenViewRequest } from "@/lib/studioNavigation";
import { cn } from "@/lib/utils";
import { applyFileChanges, requestSavedModels } from "@/lib/workspace-store";
import { useCanvasToolShortcuts } from "../canvas/canvasTool";
import { CanvasToolSwitch } from "../canvas/CanvasToolSwitch";
import { useCanvasClipboard, writeClipboardText } from "../canvas/useCanvasClipboard";
import { formatBytes, formatCompact, plural } from "../datahub/ui/format";
import { Callout, HubButton } from "../datahub/ui/hub";
import { CLASSICAL_ALGORITHM_TYPES, isClassicalGraph } from "./classicalCodeGenerator";
import { outputHeadConfig } from "./datasetHints";
import { ModelIdentity } from "./ModelIdentity";
import { PriorityBar, useElementWidth, type BarItem, type BarMode } from "../shell/PriorityBar";
import { DOCK_MAX_HEIGHT, DOCK_MIN_HEIGHT, Dock, type DockState, type DockTab } from "./Dock";
import { EmptyCanvas } from "./EmptyCanvas";
import { type EdgeShapeView } from "./BuilderEdge";
import { FlowCanvas, type NodeView } from "./FlowCanvas";
import { findTail } from "./graph";
import { Inspector } from "./Inspector";
import { LayerRail } from "./LayerRail";
import { getLayerDef, isFrozen } from "./layerRegistry";
import { FIT_VIEW, formatShape, isAnnotation, nodeSummary, nodeTitle } from "./nodeMeta";
import { QuickAdd, type QuickAddTarget } from "./QuickAdd";
import { Suggestions, type CursorSource } from "./Suggestions";
import { JsonDialog, PreTrainDialog, TrainingDialog, type JsonMode, type MemoryCheckInfo } from "./dialogs";
import { fixesToFit, memoryWithFixes, suggestMemoryFixes, type MemoryFix } from "./memoryEstimate";
import type { RemoteRuntimeStatus, RuntimeTarget, SharedDataset } from "./types";
import { ExportPortableDialog } from "@/components/studio/portable/ExportPortableDialog";
import { PortabilityBadge } from "./PortabilityBadge";
import { useActiveDesign } from "./useActiveDesign";
import { Floating, MOD_KEY, ToolButton, ToolDivider, readStored, writeStored } from "./ui";
import { CanvasCommandBar } from "./CanvasCommandBar";
import type { Proposal } from "./canvasProposal";
import { proposalNodeViews } from "./proposalPreview";
import { ResumeOffer } from "./BrowserCheckpoints";
import { HeldQueueOffer } from "./HeldQueue";
import { isHubType } from "./hubGraph";
import { useBuilderGraph, type Generated, type HeadSummary, type HubSummary } from "./useBuilderGraph";
import { useSavedModels } from "./useStartingModel";
import { useTrainingRun } from "./useTrainingRun";
import { compactShape, type GraphFix, type NodeShapes } from "./shapes";
import { useShapeCheck } from "./useShapeCheck";
import { fixesOf, validateGraph, type GraphProblem } from "./validation";
import { engineLabelValues, wholeTableStandIn, type WholeTable } from "@/lib/portable/data/exportFromEngine";
import { prepareWholeTableRun } from "@/lib/ml/wholeTableRun";

// The graph's types are used across the Studio (code generators, pipelines, tests) under this
// module's name.
export type { BuilderNodeData, Connection, SharedDataset } from "./types";
export type { CursorSource } from "./Suggestions";

const RAIL_KEY = "dlway:builder:rail";
// Widths of the panels beside the canvas (LayerRail.tsx, Inspector.tsx), and the least the canvas keeps.
const RAIL_WIDTH = 236;
const INSPECTOR_WIDTH = 320;
const CANVAS_MIN = 480;
/** What a layer's card shows for its shape: the engine's; "?" when it waits on an earlier problem; the approximate one when the engine does not check this graph. */
/** No shapes are written on the connections of a preview: they are the current graph's, not the proposal's. */
const NO_EDGE_SHAPES = new Map<string, EdgeShapeView>();

function shapeChip(shapes: NodeShapes | undefined, unchecked: boolean, approximate: number[]): string | null {
  if (unchecked || !shapes) return formatShape(approximate);
  if (shapes.output) return compactShape(shapes.output);
  if (shapes.build === "not-a-layer") return shapes.inputs[0] ? compactShape(shapes.inputs[0]) : formatShape(approximate);
  return "?";
}

const MINIMAP_KEY = "dlway:builder:minimap";
const SHAPES_KEY = "dlway:builder:shapes";
const DOCK_KEY = "dlway:builder:dock";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isDockState = (value: unknown): value is DockState => {
  const state = value as Partial<DockState> | null;
  return !!state && typeof state.open === "boolean" && typeof state.height === "number" && ["run", "runs", "monitor", "resources", "problems", "code", "compare", "explain", "errors", "tune"].includes(String(state.tab));
};

interface BuilderCanvasProps {
  onGenerateCode?: (code: string, filename?: string) => void;
  sharedDataset?: SharedDataset | null;
  runtimeTarget?: RuntimeTarget;
  remoteRuntimeStatus?: RemoteRuntimeStatus;
  /** The view's own header controls: which dataset, which runtime. */
  datasetControl?: ReactNode;
  runtimeControl?: ReactNode;
  /** The selected source, when it is read in pages and so cannot be trained on as it is. */
  cursorSource?: CursorSource | null;
}

export function BuilderCanvas(props: BuilderCanvasProps) {
  return (
    <ReactFlowProvider>
      <Workspace {...props} />
    </ReactFlowProvider>
  );
}

/** How a Hugging Face block's card reads: the model's size, what its adapter trains, and the band over a frozen backbone. For a head on an
 *  encoder the Pretrained model is the frozen backbone, and its card says how many numbers it makes of a text. */
function hubCard(type: string, hub: HubSummary | null, head: HeadSummary | null): { shape: string | null; note?: string; band?: string } | null {
  if (head && isHubType(type)) {
    if (type !== "hf_pretrained") return { shape: null };
    // The note shares a column with the title, so it is short; the band says "frozen", and the status line the encoder's size.
    return { shape: head.dimension ? String(head.dimension) : null, note: head.input === "image" ? "per picture" : "per text", band: "Frozen backbone" };
  }
  if (!hub || !isHubType(type)) return null;
  if (type === "hf_pretrained") return { shape: hub.parameters ? formatCompact(hub.parameters) : null, ...(hub.parameters ? { note: "parameters" } : null), ...(hub.hasAdapter ? { band: "Frozen backbone" } : null) };
  if (type === "hf_lora" && hub.figures) {
    const trainable = hub.figures.trainable ?? hub.figures.lora;
    const share = hub.parameters ? (trainable / hub.parameters) * 100 : null;
    return { shape: `${hub.figures.trainable === null ? "≥" : ""}${formatCompact(trainable)}`, note: share !== null ? `${share < 10 ? share.toFixed(1) : Math.round(share)}% trainable` : "trainable" };
  }
  return { shape: null };
}

function BuilderMark() {
  return (
    <span aria-hidden className="hub-gradient grid h-6 w-6 shrink-0 place-items-center rounded-[7px] text-primary-foreground">
      <Boxes className="h-3.5 w-3.5" />
    </span>
  );
}

// A leaf of its own, so only this readout follows every pan and zoom frame.
function ZoomReadout() {
  const { zoom } = useViewport();
  return <span className="w-10 text-center font-mono text-[11px] tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>;
}

function Workspace({ onGenerateCode, sharedDataset, runtimeTarget = "browser", remoteRuntimeStatus = "disconnected", datasetControl, runtimeControl, cursorSource }: BuilderCanvasProps) {
  const dataset = sharedDataset ?? null;
  const { fitView, zoomIn, zoomOut, getNode, setCenter, getZoom } = useReactFlow();
  const training = useTrainingRun();
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const b = useBuilderGraph({ dataset, runtimeTarget, onGenerateCode, runLocked: training.active, canvas });
  // Before a run, the data is checked for what makes results look better than they are (lib/dataHub/integrity): copies between training and test, a feature that is the answer, a patient on both sides.
  const integrity = useIntegrity(dataset, b.graph.nodes, b.training.seed);
  const root = useRef<HTMLDivElement>(null);
  useCanvasToolShortcuts(canvas);

  // "Export portable project" from the command palette: this view opens the dialog, since it holds the model as drawn and the dataset it is bound to.
  const { graphId } = useActiveDesign();
  // "Open in Desktop" (Scale to GPU) is the same dialog with another intent, asked for from the header, the palette or the Train dialog.
  const portableIntent = (tab: string | undefined): "export" | "desktop" | null => (tab === "portable-export" ? "export" : tab === "portable-desktop" ? "desktop" : null);
  const [exportIntent, setExportIntent] = useState<"export" | "desktop" | "code" | null>(() => portableIntent(peekOpenViewRequest("model")?.tab));
  useEffect(() => {
    if (portableIntent(peekOpenViewRequest("model")?.tab)) consumeOpenViewRequest("model");
    const onRequest = (event: Event) => {
      const request = (event as CustomEvent<OpenViewRequest>).detail;
      const intent = request?.view === "model" ? portableIntent(request.tab) : null;
      if (!intent) return;
      consumeOpenViewRequest("model");
      setExportIntent(intent);
    };
    window.addEventListener(OPEN_VIEW_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onRequest);
  }, []);

  const [railOpen, setRailOpen] = useState(() => readStored(RAIL_KEY, true, isBoolean));
  const [showMinimap, setShowMinimap] = useState(() => readStored(MINIMAP_KEY, false, isBoolean));
  const [showShapes, setShowShapes] = useState(() => readStored(SHAPES_KEY, false, isBoolean));
  // TensorFlow.js's second opinion on the shapes, asked for from the Problems tab and when the check before training opens.
  const shapeCheck = useShapeCheck(b.graph, dataset);
  const [dock, setDockState] = useState<DockState>(() => {
    const stored = readStored<DockState>(DOCK_KEY, { open: false, tab: "run", height: 264 }, isDockState);
    return { ...stored, open: false, height: Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_MAX_HEIGHT, stored.height)) };
  });
  const [trainingOpen, setTrainingOpenState] = useState(false);
  const savedModels = useSavedModels();
  // The project folder's models are only known once the editor has been asked, so it is asked when the
  // person opens the settings in which they can choose one.
  const setTrainingOpen = useCallback((open: boolean) => {
    setTrainingOpenState(open);
    if (open) requestSavedModels();
  }, []);
  const [jsonMode, setJsonMode] = useState<JsonMode | null>(null);
  const [preTrainOpen, setPreTrainOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState<QuickAddTarget | null>(null);

  const setDock = useCallback((next: DockState) => {
    setDockState(next);
    writeStored(DOCK_KEY, next);
  }, []);
  const openDock = useCallback(
    (tab: DockTab) => {
      setDockState((current) => {
        const next = { ...current, open: true, tab };
        writeStored(DOCK_KEY, next);
        return next;
      });
    },
    [],
  );
  const toggleRail = useCallback((open: boolean) => {
    setRailOpen(open);
    writeStored(RAIL_KEY, open);
  }, []);
  // The rail is memoized; what it is handed keeps its identity between renders.
  const foldRail = useCallback(() => toggleRail(false), [toggleRail]);

  const remoteUnavailable = runtimeTarget === "remote" && remoteRuntimeStatus !== "ready";
  const empty = b.nodes.length === 0;
  const { nodes, connections, selected, estimate, reachable, portability, overBudget } = b;
  // A model TensorFlow.js refused when the checker saw no fault is an error to train on, said in its own words.
  const problems = useMemo<GraphProblem[]>(
    () => (shapeCheck.result?.status === "tfjs-refused" ? [...b.problems, { id: "tfjs-refused", severity: "error", fails: true, message: `TensorFlow.js says: ${shapeCheck.result.message} (the shape checker did not find this; it is a gap in DLWAY's checker.)` }] : b.problems),
    [b.problems, shapeCheck.result],
  );
  const codeFilename = runtimeTarget === "remote" ? "generated_model.py" : "generated_model.js";
  const classical = useMemo(() => {
    const node = nodes.find((candidate) => CLASSICAL_ALGORITHM_TYPES.has(candidate.type));
    return node ? (getLayerDef(node.type)?.label ?? node.type) : null;
  }, [nodes]);

  // ── The X-ray of the last run with it on (M10) ────────────────────────────
  const [showXray, setShowXray] = useState(false);
  const xrayFrames = training.run.xray;
  const xrayRunning = training.run.running;
  const xrayEpochs = training.run.epochs;
  const xrayRows = dataset?.records.length ? Math.round(dataset.records.length * 0.8) : null;
  const xray = useMemo(() => (xrayFrames.length ? xrayByNode(xrayFrames as unknown as XrayFrame[], nodes) : null), [xrayFrames, nodes]);
  // The message the last run stopped with, for the canvas bar's "why did training fail?".
  const runLines = training.run.lines;
  const lastRunError = useMemo(() => {
    if (xrayRunning) return null;
    const line = [...runLines].reverse().find((l) => /^\[error\]/.test(l));
    return line ? line.replace(/^\[error\]\s*/, "") : null;
  }, [runLines, xrayRunning]);
  const xrayFound = useMemo(
    () => (xrayFrames.length ? xrayFindings({ frames: xrayFrames, epochs: xrayEpochs, nodes, connections, batchSize: b.training.batchSize, rows: xrayRows, running: xrayRunning }) : []),
    [xrayFrames, xrayEpochs, nodes, connections, b.training.batchSize, xrayRows, xrayRunning],
  );

  // ── What the canvas draws ─────────────────────────────────────────────────
  const view = useMemo<NodeView[]>(() => {
    const chosen = new Set(selected);
    const worst = new Map<string, "error" | "warning">();
    for (const problem of problems) {
      if (problem.nodeId && (problem.severity === "error" || !worst.has(problem.nodeId))) worst.set(problem.nodeId, problem.severity);
    }
    // Where TensorFlow.js built a layer differently from the checker, the canvas shows TensorFlow.js's shape.
    const tfjsShape = new Map<string, string>();
    if (shapeCheck.result?.status === "differ") for (const difference of shapeCheck.result.differences) tfjsShape.set(difference.nodeId, compactShape(difference.tfjs));
    const unportable = new Map<string, string>();
    for (const blocker of portability.blockers) if (blocker.nodeId && !unportable.has(blocker.nodeId)) unportable.set(blocker.nodeId, blocker.message);
    return nodes.map((node) => {
      const def = getLayerDef(node.type);
      const layer = estimate?.perLayerParams.get(node.id);
      // A shape means something for a layer an Input reaches that passes a tensor on (or is an Output head).
      const measured = !!def && !!layer && reachable.has(node.id) && def.category !== "Utility" && def.category !== "Loss" && def.category !== "Optimizer";
      const kind = node.type === "comment" ? "note" : node.type === "group_box" ? "frame" : "layer";
      const hubData = hubCard(node.type, b.hub, b.head);
      return {
        id: node.id,
        kind,
        x: node.x,
        y: node.y,
        selected: chosen.has(node.id),
        data: {
          nodeType: node.type,
          title: nodeTitle(node),
          summary: nodeSummary(node.type, node.config),
          shape: hubData ? hubData.shape : tfjsShape.get(node.id) ?? (measured ? shapeChip(b.shapeReport.nodes.get(node.id), !!b.shapeReport.unchecked, layer.outputShape) : null),
          ...(tfjsShape.has(node.id) ? { note: "TF.js says" } : null),
          params: !hubData && measured ? layer.params : null,
          ...(hubData?.note ? { note: hubData.note } : null),
          ...(hubData?.band ? { band: hubData.band } : null),
          problem: worst.get(node.id) ?? null,
          ...(showXray && xray && kind === "layer"
            ? { xrayLevel: xray.get(node.id)?.level ?? null, xrayText: xray.get(node.id)?.grad != null ? `gradient norm ${exp(xray.get(node.id)!.grad!)}` : undefined, xrayFinding: worstFor(xrayFound, node.id) }
            : null),
          ...(isFrozen(node) ? { frozen: true } : null),
          ...(unportable.has(node.id) ? { unportable: unportable.get(node.id) } : null),
          ...(b.shapeReport.nodes.get(node.id)?.build === "skipped" || b.shapeReport.nodes.get(node.id)?.build === "placeholder" ? { build: b.shapeReport.nodes.get(node.id)!.build as "skipped" | "placeholder" } : null),
          ...(node.type === "input" ? { dataset } : null),
          ...(kind === "frame"
            ? { width: Math.max(100, Math.min(2000, Number(node.config.width) || 400)), height: Math.max(100, Math.min(2000, Number(node.config.height) || 300)) }
            : null),
        },
      };
    });
  }, [b.head, b.hub, b.shapeReport, dataset, estimate, nodes, portability, problems, reachable, selected, shapeCheck.result, showXray, xray, xrayFound]);

  const depthLayers = useMemo(
    () => (showXray && xray ? topoSort(nodes, connections).flatMap((node) => { const entry = xray.get(node.id); return entry ? [{ nodeId: node.id, title: nodeTitle(node), xray: entry }] : []; }) : []),
    [showXray, xray, nodes, connections],
  );

  // A proposal from the command bar that is waiting for Apply is drawn in place of the canvas: the graph it would leave, its new layers dashed (proposalPreview.ts).
  const [preview, setPreview] = useState<Proposal | null>(null);
  const previewView = useMemo(() => (preview ? proposalNodeViews(preview, dataset) : null), [preview, dataset]);

  // What flows through each connection, and what is wrong with it.
  const { shapeReport, applyShapeFix: applyEdgeFix } = b;
  const edgeShapes = useMemo(() => {
    const views = new Map<string, EdgeShapeView>();
    for (const [id, edge] of shapeReport.edges) {
      const issues = shapeReport.issues.filter((issue) => issue.connectionId === id);
      views.set(id, {
        shape: edge.shape ? compactShape(edge.shape) : edge.shape === null && !shapeReport.unchecked ? "?" : null,
        ...(edge.severity ? { severity: edge.severity } : null),
        issues: issues.map((issue) => ({ id: issue.id, severity: issue.severity, message: issue.message, ...(issue.detail ? { detail: issue.detail } : null), fixes: issue.fixes.map((fix) => ({ label: fix.label, apply: () => applyEdgeFix(fix) })) })),
      });
    }
    return views;
  }, [shapeReport, applyEdgeFix]);

  // ── Selection ─────────────────────────────────────────────────────────────
  const { select, updateConfig } = b;
  const showNode = useCallback(
    (id: string) => {
      select([id]);
      const node = getNode(id);
      if (node) void setCenter(node.position.x + (node.measured?.width ?? 224) / 2, node.position.y + (node.measured?.height ?? 56) / 2, { zoom: Math.max(getZoom(), 0.8), duration: 240 });
    },
    [getNode, getZoom, select, setCenter],
  );
  const { applyShapeFix } = b;
  const applyFix = useCallback(
    (problem: GraphProblem, fix?: GraphFix) => {
      const chosen = fix ?? fixesOf(problem)[0];
      if (chosen) applyShapeFix(chosen);
    },
    [applyShapeFix],
  );

  const single = selected.length === 1 ? nodes.find((node) => node.id === selected[0]) : undefined;
  const singleInput = single ? connections.find((connection) => connection.toNode === single.id) : undefined;

  // ── Adding ────────────────────────────────────────────────────────────────
  const { addLayer, addLayers, insertLayer, loadTemplate, readOnly } = b;
  const openQuickAdd = useCallback(() => {
    if (readOnly) return;
    // Say where the layer will go before it is chosen: after the selection, else the model's end.
    const chosen = selected.length === 1 ? nodes.find((node) => node.id === selected[0]) : undefined;
    const anchor = chosen && (getLayerDef(chosen.type)?.outputs ?? 0) > 0 ? chosen : findTail({ nodes, connections });
    setQuickAdd({ kind: "append", after: anchor ? nodeTitle(anchor) : null });
  }, [connections, nodes, readOnly, selected]);
  const insertOn = useCallback(
    (connectionId: string) => {
      const connection = connections.find((candidate) => candidate.id === connectionId);
      const from = connection && nodes.find((node) => node.id === connection.fromNode);
      const to = connection && nodes.find((node) => node.id === connection.toNode);
      if (from && to) setQuickAdd({ kind: "insert", connectionId, between: [nodeTitle(from), nodeTitle(to)] });
    },
    [connections, nodes],
  );
  const addAt = useCallback((position: { x: number; y: number }) => setQuickAdd({ kind: "at", position }), []);
  const chooseLayer = (layer: string, target: QuickAddTarget) => {
    if (target.kind === "insert") insertLayer(target.connectionId, layer);
    else if (target.kind === "at") addLayer(layer, { position: target.position });
    else addLayer(layer);
    setQuickAdd(null);
  };
  const dropLayer = useCallback((layer: string, position: { x: number; y: number }) => addLayer(layer, { position }), [addLayer]);
  const addFromRail = useCallback((layer: string) => addLayer(layer), [addLayer]);

  // ── Room ──────────────────────────────────────────────────────────────────
  // The canvas is the work: it keeps at least CANVAS_MIN pixels. The rail and the inspector sit beside it only while
  // that holds, and lie over it otherwise. Measured, so it follows the editor area, not the window.
  const [frameRef, frameWidth] = useElementWidth<HTMLDivElement>();
  const roomy = (needed: number) => frameWidth === 0 || frameWidth >= needed;
  const railDocked = railOpen && roomy(RAIL_WIDTH + CANVAS_MIN);
  const inspectorDocked = roomy((railDocked ? RAIL_WIDTH : 0) + CANVAS_MIN + INSPECTOR_WIDTH);
  // Over the canvas, the rail is shown on request and put away once a layer is added.
  const [railOverlay, setRailOverlay] = useState(false);
  const showRail = useCallback(() => {
    if (roomy(RAIL_WIDTH + CANVAS_MIN)) toggleRail(true);
    else setRailOverlay(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameWidth, toggleRail]);
  const hideRailOverlay = useCallback(() => setRailOverlay(false), []);
  const addFromRailOverlay = useCallback(
    (layer: string) => {
      addLayer(layer);
      setRailOverlay(false);
    },
    [addLayer],
  );
  const loadTemplateOverlay = useCallback(
    (...args: Parameters<typeof loadTemplate>) => {
      setRailOverlay(false);
      return loadTemplate(...args);
    },
    [loadTemplate],
  );

  // ── Training ──────────────────────────────────────────────────────────────
  const { generate, pinned, persist: persistGraph, prepareHeadRun } = b;
  const { start, starting } = training;
  const running = training.run.running;
  // A Hugging Face graph is written as a script and run elsewhere: there is nothing here to train.
  const hubGraph = !!b.hub;
  // A head on an encoder trains in the browser whatever the runtime is set to: its code is TF.js, and the encoder runs on this page. First the
  // encoder reads the texts (downloaded the first time), which takes a moment and is said as it goes.
  const [embedding, setEmbedding] = useState<string | null>(null);
  const canTrain = !pinned && !empty && !(remoteUnavailable && !b.head) && !running && !training.busyElsewhere && !starting && !hubGraph && !embedding;

  // A table the data engine holds, with more rows than the page does: Train reads every row of it from the engine, a page at a time (lib/ml/wholeTableRun.ts).
  const { codegenOptions } = b;
  const trainWholeTable = useCallback(
    async (source: NonNullable<CursorSource["wholeTable"]>, tableName: string, totalRows: number) => {
      void totalRows;
      if (runtimeTarget !== "browser") {
        toast.error("A table this big is trained in the browser or with PyTorch in this app, not on the attached kernel. Switch the runtime to Browser, or materialize a sample.");
        return;
      }
      if (b.head) {
        toast.error("A head on an encoder reads each text or picture one at a time, so it is trained on a sample of the table. Materialize a sample first.");
        return;
      }
      const projectId = getActiveProject()?.id;
      if (!projectId) return;
      if (problems.some((problem) => problem.severity === "error" || problem.fails) || overBudget) {
        toast.error("Fix the problems with this model before training.");
        openDock("problems");
        return;
      }
      const reading = toast.loading(`Reading ${tableName} in the data engine…`);
      let table: WholeTable;
      try {
        await assertDatasetAvailable(projectId, source.datasetId, source.versionId);
        table = await source.open();
        // What the data says of the graph (the target is a column, the Input is as wide as the features, the last layer has as many units as there are classes) is checked
        // against the table's columns and the classes the engine counted: there are no rows here to read them from.
        const labels = await engineLabelValues(table, b.graph.nodes, tableName);
        const found = validateGraph(b.graph, wholeTableStandIn({ name: tableName, headers: source.headers, mlSchema: source.mlSchema, labelValues: labels }), {}, undefined, runtimeTarget).filter((problem) => problem.severity === "error" || problem.fails);
        if (found.length > 0) {
          toast.error(found[0].message, { description: found.length > 1 ? `And ${found.length - 1} more problem${found.length === 2 ? "" : "s"} with this model.` : undefined, duration: 12000 });
          return;
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The table could not be read.");
        return;
      } finally {
        toast.dismiss(reading);
      }
      if (getActiveProject()?.id !== projectId) return;
      const runModelName = modelNameForVersion(b.training.modelName, source.versionNumber, source.currentVersionNumber);
      const runSeed = asSeed(b.training.seed) ?? freshSeed();
      const prepared = await prepareWholeTableRun({
        table,
        name: tableName,
        headers: source.headers,
        mlSchema: source.mlSchema,
        nodes: b.graph.nodes,
        connections: b.graph.connections,
        options: { ...codegenOptions, modelName: runModelName, seed: runSeed },
        splitSeed: runSeed,
        onStage: (label) => toast.loading(`${label}…`, { id: reading }),
      }).finally(() => toast.dismiss(reading));
      if (!prepared.ok) {
        toast.error(prepared.error, { duration: 12000 });
        openDock("problems");
        return;
      }
      if (getActiveProject()?.id !== projectId) {
        await prepared.cleanup();
        return;
      }
      onGenerateCode?.(prepared.code, prepared.filename);
      openDock("run");
      const saved = persistGraph();
      const design = { nodes: b.graph.nodes, connections: b.graph.connections, training: { ...b.training, modelName: runModelName, runSeed } };
      const context = builderRunContext({
        modelGraphId: saved?.id ?? null,
        design,
        datasetId: source.datasetId,
        datasetName: tableName,
        datasetVersionId: source.versionId ?? null,
        datasetVersionNumber: source.versionNumber ?? null,
        capsule: null,
      });
      await shapeCheck.cancel();
      const started = await start(prepared.code, prepared.filename, { ...prepared.dataset, pull: prepared.pull, release: prepared.cleanup, notes: [...prepared.notes, ...prepared.warnings.map((warning) => `Warning: ${warning}`)] }, { context });
      if (!started) {
        await prepared.cleanup();
        return;
      }
      toast.success(`Training in the browser on all ${prepared.totalRows.toLocaleString()} rows, a page at a time.`);
      if ((b.training.repeats ?? 1) > 1) toast.message("One run was made: several runs from one Train are not made for a table this big.");
    },
    [b.graph, b.head, b.training, codegenOptions, onGenerateCode, openDock, overBudget, persistGraph, problems, runtimeTarget, shapeCheck, start],
  );

  const train = useCallback(
    async (confirmed: boolean) => {
      if (!canTrain) return;
      if (!dataset && cursorSource?.wholeTable) {
        await trainWholeTable(cursorSource.wholeTable, cursorSource.name, cursorSource.totalRows);
        return;
      }
      const dataBlocking = integrity.report ? blockingOf(integrity.report).length > 0 : false;
      const blocked = problems.some((problem) => problem.severity === "error" || problem.fails) || (estimate?.warnings.length ?? 0) > 0 || !dataset || overBudget || (dataBlocking && !confirmed);
      if (blocked && !confirmed) {
        setPreTrainOpen(true);
        // The check before training is also the moment to ask TensorFlow.js whether the shapes shown are the ones it builds.
        if (!shapeCheck.result && !shapeCheck.running) shapeCheck.check();
        return;
      }
      const projectId = getActiveProject()?.id;
      try {
        if (!projectId || !dataset?.datasetId) throw new Error("Choose an available dataset before training.");
        await assertDatasetAvailable(projectId, dataset.datasetId, dataset.versionId);
        if (getActiveProject()?.id !== projectId) throw new Error("The project changed. Start training again in the current project.");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The training dataset is unavailable.");
        return;
      }
      // Trained on an older version of the dataset, the model is named for it (modelNameForVersion).
      const runModelName = modelNameForVersion(b.training.modelName, dataset?.versionNumber, dataset?.currentVersionNumber);
      // A run that does not pin its seed gets a new one, and keeps it with the run: that is what lets the run be done again (lib/repro).
      const runSeed = asSeed(b.training.seed) ?? freshSeed();
      // Several runs sharing one hold-out: it is drawn from the first run's seed, and every run of the group keeps it.
      const splitSeed = b.training.sameSplit && (b.training.repeats ?? 1) > 1 && !isClassicalGraph(b.graph.nodes) ? runSeed : undefined;
      const nameOverride = { ...(runModelName === b.training.modelName ? null : { modelName: runModelName }), seed: runSeed, ...(splitSeed !== undefined ? { splitSeed } : null) };
      let generated: Generated;
      let runDataset: typeof dataset = dataset;
      if (b.head) {
        const noun = b.head.input === "image" ? "pictures" : "texts";
        const progress = toast.loading("Loading the encoder…");
        setEmbedding(`Reading the ${noun}…`);
        const prepared = await prepareHeadRun((phase) => {
          const message =
            phase.phase === "loading"
              ? `Loading the encoder${phase.file ? `: ${phase.file.split("/").pop()}` : ""}${typeof phase.progress === "number" ? ` ${Math.round(phase.progress)}%` : ""}`
              : `Reading the ${noun} with the encoder: ${phase.done.toLocaleString()} of ${phase.total.toLocaleString()}`;
          toast.loading(message, { id: progress });
          setEmbedding(message);
        }, undefined, nameOverride);
        toast.dismiss(progress);
        setEmbedding(null);
        if (!prepared.ok) {
          toast.error(prepared.error);
          openDock("problems");
          return;
        }
        generated = prepared.generated;
        runDataset = prepared.dataset as typeof dataset;
        if (prepared.dropped > 0) toast(`${prepared.dropped.toLocaleString()} row${prepared.dropped === 1 ? "" : "s"} with no ${b.head.input === "image" ? "picture" : "text"} or no class were left out.`);
        if (prepared.unreadable > 0) toast(`${prepared.unreadable.toLocaleString()} picture${prepared.unreadable === 1 ? "" : "s"} could not be read (the file is not in this browser's storage), so ${prepared.unreadable === 1 ? "its row was" : "their rows were"} left out.`);
      } else {
        generated = generate(nameOverride);
      }
      if (!generated.ok) {
        toast.error(`Training code cannot be generated: ${generated.error}`);
        openDock("problems");
        return;
      }
      // A run that starts from a saved model is handed its weights; without them it would quietly start from nothing.
      let startModel: unknown = null;
      if (b.training.startFrom && runtimeTarget === "browser") {
        startModel = b.start.artifact ?? (await readSavedModel(b.training.startFrom));
        if (!startModel) {
          toast.error(`${b.start.name ?? "The saved model"} could not be read, so the run did not start. Choose another model in Training, or start from random weights.`);
          openDock("problems");
          return;
        }
      }
      if (getActiveProject()?.id !== projectId) return;
      if (generated.requirements && generated.requirementsFilename) applyFileChanges({ [generated.requirementsFilename]: generated.requirements });
      onGenerateCode?.(generated.code, generated.filename);
      openDock("run");
      // The run is bound now to the project, graph (as it is on the canvas) and dataset version it starts with;
      // it may end after the person has opened another project or model.
      const saved = persistGraph();
      // What was known about the data when the run began, and whether the person went on regardless: kept with the run.
      const integrityNote = integrity.report ? { integrity: summaryOf(integrity.report, blockingOf(integrity.report).length > 0) } : null;
      // Several runs from one Train: this is the first of a group, and the others are queued below with the next seeds.
      const repeats = runtimeTarget === "browser" && !b.head && !!dataset?.datasetId && !!dataset.versionId ? Math.max(1, Math.min(10, Math.floor(b.training.repeats ?? 1))) : 1;
      const groupId = repeats > 1 ? newGroupId() : null;
      const shared = groupId && splitSeed !== undefined ? { splitSeed } : null;
      const design = { nodes: b.graph.nodes, connections: b.graph.connections, training: { ...b.training, modelName: runModelName, runSeed, ...(groupId ? { group: groupId } : null), ...shared, ...integrityNote } };
      // What this run is made of, for its capsule (lib/repro). A run that cannot describe itself is still a run.
      const capsule =
        runtimeTarget === "browser" && !b.head && runDataset
          ? await startFor({
              code: generated.code,
              filename: generated.filename,
              modelGraphId: saved?.id ?? null,
              nodes: design.nodes,
              connections: design.connections,
              training: design.training as unknown as Record<string, unknown>,
              dataset: { datasetId: dataset?.datasetId ?? null, versionId: dataset?.versionId ?? null, versionNumber: dataset?.versionNumber ?? null, name: runDataset.name, headers: runDataset.headers, records: runDataset.records as Record<string, unknown>[] },
            }).catch(() => null)
          : null;
      const context = builderRunContext({
        modelGraphId: saved?.id ?? null,
        design,
        datasetId: dataset?.datasetId ?? null,
        datasetName: dataset?.name ?? null,
        datasetVersionId: dataset?.versionId ?? null,
        datasetVersionNumber: dataset?.versionNumber ?? null,
        capsule,
      });
      // The shape check asked for when the check before training opened may still hold TensorFlow.js, and the runner refuses a run while it does.
      if (runtimeTarget === "browser" || b.head) await shapeCheck.cancel();
      const started = await start(generated.code, generated.filename, runDataset, { ...(startModel ? { startModel } : null), context });
      if (started && groupId && dataset?.datasetId && dataset.versionId) {
        // The rest of the group, one after another, each with its own seed; they are copies of this run's design and settings.
        for (const seed of seedsFor(runSeed, repeats).slice(1)) {
          enqueueTraining({
            projectId,
            label: `${runModelName} on ${dataset.name}${dataset.versionNumber ? ` v${dataset.versionNumber}` : ""}, seed ${seed}`,
            modelName: runModelName,
            modelGraphId: saved?.id ?? null,
            design: structuredClone({ nodes: b.graph.nodes, connections: b.graph.connections, training: { ...b.training, modelName: runModelName, runSeed: seed, group: groupId, repeats, ...shared } }),
            datasetId: dataset.datasetId,
            datasetName: dataset.name,
            versionId: dataset.versionId,
            versionNumber: dataset.versionNumber ?? null,
            currentVersionNumber: dataset.currentVersionNumber ?? null,
          });
        }
        toast.message(`${repeats - 1} more run${repeats === 2 ? "" : "s"} queued with seeds ${seedsFor(runSeed, repeats).slice(1).join(", ")}.`, { description: "They start one after another. The Runs tab shows the group's mean and interval." });
      }
      if (started) {
        toast.success(b.head ? "Training the layers on the encoder's vectors, in the browser." : runtimeTarget === "remote" ? "Training sent to the attached Python kernel." : "Training started in the browser.");
      }
    },
    [b.graph, b.head, prepareHeadRun, persistGraph, b.start.artifact, b.start.name, b.training, canTrain, cursorSource, dataset, estimate, generate, integrity.report, onGenerateCode, openDock, overBudget, problems, runtimeTarget, shapeCheck, start, trainWholeTable],
  );
  const trainNow = useCallback(() => void train(false), [train]);

  // ── Queue ─────────────────────────────────────────────────────────────────
  // While a run is going (here, or in another project) another can be asked for: it is copied now — the
  // graph as drawn, the settings, the dataset version chosen — and starts when the runner is free.
  // A head on an encoder is not queued: the queue generates plain TF.js code from the copied graph, and the encoder has to read the texts first.
  const queueable = !pinned && !empty && !hubGraph && !b.head && runtimeTarget === "browser" && !!dataset?.datasetId && !!dataset.versionId && (running || training.busyElsewhere);
  const queueTrain = useCallback(() => {
    const open = getActiveProject();
    if (!queueable || !open || !dataset?.datasetId || !dataset.versionId) return;
    const blocked = problems.some((problem) => problem.severity === "error" || problem.fails) || overBudget;
    if (blocked) {
      toast.error("Fix the problems with this model before queueing it.");
      openDock("problems");
      return;
    }
    const runModelName = modelNameForVersion(b.training.modelName, dataset.versionNumber, dataset.currentVersionNumber);
    const runSeed = asSeed(b.training.seed) ?? freshSeed();
    const generated = generate({ ...(runModelName === b.training.modelName ? null : { modelName: runModelName }), seed: runSeed });
    if (!generated.ok) {
      toast.error(`Training code cannot be generated: ${generated.error}`);
      openDock("problems");
      return;
    }
    const saved = persistGraph();
    const label = `${runModelName} on ${dataset.name}${dataset.versionNumber ? ` v${dataset.versionNumber}` : ""}`;
    enqueueTraining({
      projectId: open.id,
      label,
      modelName: runModelName,
      modelGraphId: saved?.id ?? null,
      design: structuredClone({ nodes: b.graph.nodes, connections: b.graph.connections, training: { ...b.training, modelName: runModelName, runSeed } }),
      datasetId: dataset.datasetId,
      datasetName: dataset.name,
      versionId: dataset.versionId,
      versionNumber: dataset.versionNumber ?? null,
      currentVersionNumber: dataset.currentVersionNumber ?? null,
    });
    openDock("runs");
    toast.success(`Queued ${label}. It starts when the current run ends.`);
  }, [b.graph, persistGraph, b.training, dataset, generate, openDock, overBudget, problems, queueable]);

  // ── Memory ────────────────────────────────────────────────────────────────
  // When a run needs more than its budget, the check before training shows where the memory goes
  // and what would lower it. The fixes are worked out only then: each one is tried on a copy of
  // the graph, so its saving is the one this model would get.
  const { graph, applyMemoryFixes, memoryBudget } = b;
  const batchSize = b.training.batchSize;
  const memoryCheck = useMemo<MemoryCheckInfo | null>(() => {
    if (!overBudget || !b.memory) return null;
    const fixes = suggestMemoryFixes(graph, batchSize, memoryBudget.bytes);
    return {
      memory: b.memory,
      budget: memoryBudget,
      fixes,
      chosen: fixesToFit(graph, batchSize, fixes, memoryBudget.bytes),
      after: (chosen) => memoryWithFixes(graph, batchSize, chosen),
    };
  }, [b.memory, batchSize, graph, memoryBudget, overBudget]);

  // "Apply & train": the run starts from the graph the fixes leave, which is there on the next render.
  const trainWhenApplied = useRef(false);
  const applyAndTrain = useCallback(
    (fixes: MemoryFix[]) => {
      if (applyMemoryFixes(fixes)) trainWhenApplied.current = true;
      else void train(true);
    },
    [applyMemoryFixes, train],
  );
  useEffect(() => {
    if (!trainWhenApplied.current) return;
    trainWhenApplied.current = false;
    void train(true);
  }, [graph, batchSize, train]);

  // "Resume from epoch N" (BrowserCheckpoints.tsx): the run starts with the resume setting on, which is there on the next render, and the setting is put back as soon as the
  // run has been generated. Left on, every later run would start from the end of the last one and train for no epochs.
  const resumeThenTrain = useRef(false);
  const setTrainingSettings = b.setTraining;
  const resumeRun = useCallback(() => {
    resumeThenTrain.current = true;
    setTrainingSettings({ resume: true });
  }, [setTrainingSettings]);
  const resumeSetting = b.training.resume;
  useEffect(() => {
    if (!resumeThenTrain.current || !resumeSetting) return;
    resumeThenTrain.current = false;
    trainNow();
    setTrainingSettings({ resume: false });
  }, [resumeSetting, trainNow, setTrainingSettings]);

  // After the GPU was lost (M7): the same run again with half the batch, from the checkpoint when there is one. The training starts once the new batch size is in the settings.
  const gpuLost = !training.active && training.run.finishedAt !== null && training.run.lines.some(looksLikeGpuLoss);
  const retryAt = useRef<{ batch: number; resume: boolean } | null>(null);
  const batchSetting = b.training.batchSize;
  const retrySmaller = useCallback(
    (batch: number, resume: boolean) => {
      retryAt.current = { batch, resume };
      setTrainingSettings({ batchSize: batch, ...(resume ? { resume: true } : null) });
    },
    [setTrainingSettings],
  );
  useEffect(() => {
    const asked = retryAt.current;
    if (!asked || asked.batch !== batchSetting || (asked.resume && !resumeSetting)) return;
    retryAt.current = null;
    trainNow();
    if (asked.resume) setTrainingSettings({ resume: false });
  }, [batchSetting, resumeSetting, trainNow, setTrainingSettings]);

  // ── Keyboard ──────────────────────────────────────────────────────────────
  const { undo, redo, duplicateSelected, selectAll } = b;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // This view stays mounted while another is shown; its shortcuts are its own.
      if (!root.current || root.current.offsetParent === null) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      const key = event.key.toLowerCase();
      if (key === "k" && !event.shiftKey) {
        event.preventDefault();
        openQuickAdd();
        return;
      }
      // In a text field these keys edit the text.
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (key === "y") {
        event.preventDefault();
        redo();
      } else if (key === "d") {
        event.preventDefault();
        duplicateSelected();
      } else if (key === "a") {
        event.preventDefault();
        selectAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [duplicateSelected, openQuickAdd, redo, selectAll, undo]);

  // ── Clipboard ─────────────────────────────────────────────────────────────
  // Copying puts the selected layers on the clipboard as the JSON an export writes, and pasting
  // reads such JSON back — copied here, in another project, or sent by someone
  // (../canvas/useCanvasClipboard.ts). A paste lands where the pointer is over the canvas.
  const { copySelection, pasteJson, remove } = b;
  const copyAsJson = (cut: boolean): string | null => {
    const copied = copySelection();
    if (!copied) return null;
    // On a canvas that cannot be edited, a cut is still a copy.
    const removing = cut && !readOnly;
    if (removing) remove(selected);
    toast.success(`${removing ? "Cut" : "Copied"} ${plural(copied.layers, "layer")} as JSON, paste with ${MOD_KEY} V.`);
    return copied.json;
  };
  useCanvasClipboard(canvas, {
    copy: () => copyAsJson(false),
    cut: () => copyAsJson(true),
    paste: (text, at) => {
      const problem = pasteJson(text, at);
      if (problem) toast.error(`Nothing was pasted. ${problem}`);
    },
  });

  /** The inspector's copy button: the same JSON, written through the clipboard API. */
  const copyLayers = useCallback(async () => {
    const copied = copySelection();
    if (!copied) return;
    if (await writeClipboardText(copied.json)) toast.success(`Copied ${plural(copied.layers, "layer")} as JSON, paste with ${MOD_KEY} V.`);
    else toast.error(`The browser did not let the page write to the clipboard. Click the canvas and press ${MOD_KEY} C instead.`);
  }, [copySelection]);

  // ── Status ────────────────────────────────────────────────────────────────
  const errors = problems.filter((problem) => problem.severity === "error").length;
  const warnings = problems.length - errors;
  const layerCount = nodes.filter((node) => !isAnnotation(node.type)).length;
  const lastEpoch = training.run.epochs[training.run.epochs.length - 1];
  const whyReadOnly = pinned
    ? "Pinned by Research, shown here, edited there."
    : training.active
      ? "The canvas is locked while this model trains."
      : b.userLocked
        ? "The canvas is locked. Unlock it in the toolbar to edit."
        : null;

  const project = getActiveProject();

  // What the model adds up to, under its name in the header.
  const facts = (
    <>
      {training.active && (
        <span className="shrink-0 text-hub-success">
          training
          {lastEpoch ? ` · epoch ${lastEpoch.epoch}${lastEpoch.totalEpochs ? ` / ${lastEpoch.totalEpochs}` : ""}` : ""}
        </span>
      )}
      {training.active && <span aria-hidden>·</span>}
      <span className="shrink-0">{plural(layerCount, "layer")}</span>
      {b.head?.parameters && (
        <>
          <span aria-hidden>·</span>
          <span className="truncate" title="The encoder's own parameters, which are not changed">{formatCompact(b.head.parameters)} encoder params, frozen</span>
        </>
      )}
      {b.hub && b.hub.parameters && (
        <>
          <span aria-hidden>·</span>
          <span className="truncate">
            {formatCompact(b.hub.parameters)} params
            {b.hub.figures?.trainable ? ` · ${b.hub.figures.trainable === null ? "" : "≈ "}${formatCompact(b.hub.figures.trainable)} trainable` : ""}
          </span>
        </>
      )}
      {estimate && estimate.totalParams > 0 && (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">
            {formatCompact(estimate.totalParams)} params
            {estimate.frozenParams > 0 && ` · ${formatCompact(estimate.trainableParams)} trainable`}
          </span>
          <span aria-hidden>·</span>
          <span
            className={cn("shrink-0", overBudget && "text-hub-warn")}
            title={`Estimated training memory at batch ${b.training.batchSize}: parameters (weights, gradients, optimizer state) and the activations kept for the backward pass.${overBudget ? " More than the memory budget." : ""}`}
          >
            ~{formatBytes(b.memory ? b.memory.totalBytes : estimate.estimatedVRAMBytes)}
          </span>
        </>
      )}
    </>
  );

  const generateCode = () => {
    if (b.publishCode()?.ok) openDock("code");
  };

  // The canvas tools, one row in the bottom right corner (shell/PriorityBar): settings that are rarely changed go
  // into the toolbar's own menu first, then the labels of Fit and Lock; the pointer tools, undo and zoom stay.
  const onOff = (on: boolean) => (on ? "on" : "off");
  const toggleMinimap = () => {
    setShowMinimap(!showMinimap);
    writeStored(MINIMAP_KEY, !showMinimap);
  };
  const toggleShapes = () => {
    setShowShapes(!showShapes);
    writeStored(SHAPES_KEY, !showShapes);
  };
  const toolItems: BarItem[] = [
    { id: "pointer", priority: 90, render: () => <CanvasToolSwitch /> },
    {
      id: "history",
      priority: 85,
      render: () => (
        <div className="flex items-center gap-0.5">
          <ToolDivider />
          <ToolButton onClick={undo} disabled={!b.canUndo || readOnly} title={`Undo (${MOD_KEY} Z)`} aria-label="Undo">
            <Undo2 className="h-3.5 w-3.5" />
          </ToolButton>
          <ToolButton onClick={redo} disabled={!b.canRedo || readOnly} title={`Redo (${MOD_KEY} Shift Z)`} aria-label="Redo">
            <Redo2 className="h-3.5 w-3.5" />
          </ToolButton>
          <ToolDivider />
        </div>
      ),
    },
    {
      id: "layout",
      priority: 30,
      menu: { label: "Arrange the layers", icon: <LayoutList />, onSelect: b.layout, disabled: readOnly || empty, detail: "Top to bottom" },
      render: () => (
        <ToolButton onClick={b.layout} disabled={readOnly || empty} title="Arrange the layers top to bottom">
          Layout
        </ToolButton>
      ),
    },
    {
      id: "snap",
      priority: 26,
      menu: { label: "Snap to the grid", icon: <Grid3x3 />, onSelect: () => b.setGridSnap(!b.gridSnap), detail: onOff(b.gridSnap) },
      render: () => (
        <ToolButton active={b.gridSnap} onClick={() => b.setGridSnap(!b.gridSnap)} title="Snap layers to the grid while dragging">
          Snap
        </ToolButton>
      ),
    },
    {
      id: "lock",
      priority: 40,
      compact: true,
      menu: { label: b.userLocked ? "Unlock the canvas" : "Lock the canvas", icon: b.userLocked ? <Lock /> : <Unlock />, onSelect: () => b.setUserLocked(!b.userLocked), disabled: pinned, detail: b.userLocked ? "locked against edits" : undefined },
      render: (mode) => (
        <ToolButton active={b.userLocked} onClick={() => b.setUserLocked(!b.userLocked)} disabled={pinned} title={b.userLocked ? "Unlock the canvas" : "Lock the canvas against edits"} aria-label={b.userLocked ? "Unlock the canvas" : "Lock the canvas"}>
          {b.userLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
          {mode === "full" && "Lock"}
        </ToolButton>
      ),
    },
    {
      id: "minimap",
      priority: 22,
      menu: { label: "Minimap", icon: <MapIcon />, onSelect: () => toggleMinimap(), detail: onOff(showMinimap) },
      render: () => (
        <ToolButton active={showMinimap} onClick={toggleMinimap} title="Show a map of the whole model" aria-label="Minimap">
          <MapIcon className="h-3.5 w-3.5" />
        </ToolButton>
      ),
    },
    {
      id: "shapes",
      priority: 21,
      menu: { label: "Shapes on connections", icon: <Ruler />, onSelect: () => toggleShapes(), detail: onOff(showShapes) },
      render: () => (
        <ToolButton active={showShapes} onClick={toggleShapes} title="Write the shape of what flows through every connection" aria-label="Shapes on connections">
          <Ruler className="h-3.5 w-3.5" />
        </ToolButton>
      ),
    },
    ...(xray
      ? [
          {
            id: "xray",
            priority: 20,
            menu: { label: "X-ray view", icon: <ScanLine />, onSelect: () => setShowXray(!showXray), detail: onOff(showXray) },
            render: () => (
              <ToolButton active={showXray} onClick={() => setShowXray(!showXray)} title="X-ray: colour each layer by its gradient from the last run's probes" aria-label="X-ray view">
                <ScanLine className="h-3.5 w-3.5" />
              </ToolButton>
            ),
          },
        ]
      : []),
    {
      id: "zoom",
      priority: 80,
      compact: true,
      render: (mode) => (
        <div className="flex items-center gap-0.5">
          <ToolDivider />
          <ToolButton onClick={() => void zoomOut({ duration: 120 })} title="Zoom out" aria-label="Zoom out">
            <Minus className="h-3.5 w-3.5" />
          </ToolButton>
          {mode === "full" && <ZoomReadout />}
          <ToolButton onClick={() => void zoomIn({ duration: 120 })} title="Zoom in" aria-label="Zoom in">
            <Plus className="h-3.5 w-3.5" />
          </ToolButton>
        </div>
      ),
    },
    {
      id: "fit",
      priority: 70,
      compact: true,
      menu: { label: "Fit the model in view", icon: <Maximize />, onSelect: () => void fitView({ ...FIT_VIEW, duration: 220 }), disabled: empty },
      render: (mode) => (
        <ToolButton onClick={() => void fitView({ ...FIT_VIEW, duration: 220 })} disabled={empty} title="Fit the model in view" aria-label="Fit the model in view">
          <Maximize className="h-3 w-3" />
          {mode === "full" && "Fit"}
        </ToolButton>
      ),
    },
  ];

  // The header is one row that never wraps (shell/PriorityBar): when the editor area is narrow, the secondary
  // actions lose their labels first, then move into the "More" menu; the model, its data and Train stay.
  const headerItems: BarItem[] = [
    {
      // The activity bar already says which module this is: the title is the first thing to give way.
      id: "module",
      priority: 5,
      compact: true,
      render: (mode) => (
        <div className="flex items-center gap-2.5">
          <BuilderMark />
          {mode === "full" && <h1 className="shrink-0 font-display text-[14px] font-semibold tracking-tight text-foreground">Model Builder</h1>}
        </div>
      ),
    },
    {
      id: "identity",
      priority: 95,
      shrink: true,
      render: () => <ModelIdentity name={b.training.modelName} onRename={(modelName) => b.setTraining({ modelName })} editable={!pinned} facts={facts} locked={training.active} empty={empty} />,
    },
    // The Training dialog points at this badge, so it stays (as its icon alone when the header is narrow).
    ...(!empty ? [{ id: "portability", priority: 30, render: () => <PortabilityBadge portability={portability} onSelectNode={showNode} /> }] : []),
    ...(!empty && shapeCheck.result?.status === "agree"
      ? [
          {
            id: "shapes-checked",
            priority: 15,
            compact: true,
            drop: true,
            render: (mode: BarMode) => (
              <span
                title="TensorFlow.js built this model and every layer has the shape and weights shown on the canvas. Any edit puts the question back."
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] border border-hub-success/40 bg-hub-success/[0.08] px-2.5 text-[12px] font-medium text-hub-success"
              >
                <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={2.5} />
                {mode === "full" ? <span>Shapes checked by TF.js</span> : <span className="sr-only">Shapes checked by TF.js</span>}
              </span>
            ),
          },
        ]
      : []),
    ...(!empty && !pinned && !classical && portability.portable
      ? [
          {
            id: "gpu",
            priority: 25,
            compact: true,
            menu: { label: "Scale to GPU", icon: <Cpu />, onSelect: () => setExportIntent("desktop"), disabled: training.active, detail: "Train it on this computer's GPU" },
            render: (mode: BarMode) => (
              <HubButton aria-label="Scale to GPU" onClick={() => setExportIntent("desktop")} disabled={training.active} title="Write this model and its data to the project folder and train it on this computer's GPU in DLWAY Desktop">
                <Cpu aria-hidden className="h-3 w-3" />
                {mode === "full" && <span>Scale to GPU</span>}
              </HubButton>
            ),
          },
        ]
      : []),
    { id: "spacer", priority: 0, spacer: true, render: () => null },
    { id: "dataset", priority: 80, shrink: true, render: () => <div className="flex min-w-[9.5rem] items-center gap-2">{datasetControl}</div> },
    {
      id: "training",
      priority: 50,
      compact: true,
      menu: { label: "Training settings", icon: <SlidersHorizontal />, onSelect: () => setTrainingOpen(true), disabled: pinned, detail: `${plural(b.training.epochs, "epoch")} · batch ${b.training.batchSize}` },
      render: (mode) => (
        <HubButton aria-label="Training" onClick={() => setTrainingOpen(true)} disabled={pinned} title="Epochs, batch size, early stopping and checkpoints">
          <SlidersHorizontal aria-hidden className="h-3 w-3" />
          {mode === "full" && <span>Training</span>}
        </HubButton>
      ),
    },
    {
      id: "code",
      priority: 45,
      compact: true,
      menu: { label: "Generate code", icon: <Code2 />, onSelect: generateCode, disabled: pinned || empty },
      render: (mode) => (
        <HubButton
          aria-label="Generate Code"
          disabled={pinned || empty}
          title={pinned ? "Edit this pinned model in Research Configuration or Code." : "Save the graph and record its training code as a project asset"}
          onClick={generateCode}
        >
          <Code2 aria-hidden className="h-3 w-3" />
          {mode === "full" && <span>Generate Code</span>}
        </HubButton>
      ),
    },
    {
      id: "json",
      priority: 40,
      compact: true,
      menu: { label: "Model JSON", icon: <Braces />, onSelect: () => setJsonMode("export"), detail: "Export or import the model" },
      render: (mode) => (
        <HubButton onClick={() => setJsonMode("export")} title="Export or import the model as JSON" aria-label="Model JSON">
          <Braces aria-hidden className="h-3 w-3" />
          {mode === "full" && <span>JSON</span>}
        </HubButton>
      ),
    },
    ...(!pinned && !empty && project?.id
      ? [
          {
            // Its own popover cannot move into the More menu, so a very narrow header leaves it out until there is room.
            id: "pipeline",
            priority: 12,
            drop: true,
            render: () => (
              <AddToPipelineMenu
                projectId={project.id}
                what="this model graph"
                suggestedName={suggestedPipelineName(b.training.modelName.trim() || "Model")}
                unavailable="Add some layers to the graph first."
                className="grid h-[28px] w-[30px] shrink-0 place-items-center rounded-lg border border-border bg-foreground/[0.04] text-foreground transition-colors hover:bg-foreground/[0.08] [&>svg]:h-3.5 [&>svg]:w-3.5"
                step={() => {
                  // Saved as it is right now, so the pipeline trains what is on the canvas.
                  const asset = b.persist();
                  return asset ? stepForAsset(project.id, "modelGraph", asset.id) : null;
                }}
              />
            ),
          },
        ]
      : []),
    {
      id: "runtime",
      priority: 75,
      render: () => (
        <>
        {hubGraph ? (
          <span
            title="A Hugging Face model is fine-tuned by a Python script, on a GPU machine or in Colab. It cannot run in the browser, so the browser runtime is not available for this graph."
            className="flex h-[28px] shrink-0 items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-2.5 text-xs text-muted-foreground"
          >
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-hub-warn" />
            Browser unavailable · script
          </span>
        ) : b.head ? (
          <span
            title={`The encoder reads each ${b.head.input === "image" ? "picture" : "text"} once, in this browser, and the layers after it are trained on what it reads. The encoder's own weights are not changed. It runs here whatever runtime is chosen.`}
            className="flex h-[28px] shrink-0 items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-2.5 text-xs text-muted-foreground"
          >
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-hub-success" />
            Runs in the browser · encoder frozen
          </span>
        ) : (
          runtimeControl
        )}
        </>
      ),
    },
    {
      id: "train",
      priority: 100,
      render: () => (
        <div className="flex items-center gap-2">
        {hubGraph ? (
          <HubButton variant="gradient" onClick={() => openDock("code")} title="The script that fine-tunes this model, with its requirements, rows and a notebook for Colab">
            <Code2 aria-hidden className="h-3 w-3" />
            Get the script
          </HubButton>
        ) : running ? (
          <>
            <HubButton variant="outline" disabled={!queueable} onClick={queueTrain} title="Add another run to the queue: the model as drawn now, on the dataset version chosen. It starts when this one ends.">
              <ListPlus aria-hidden className="h-3 w-3" />
              Queue
            </HubButton>
            <HubButton variant="danger" onClick={training.stop} title="Stop the run">
              <Square aria-hidden className="h-2.5 w-2.5 fill-current" />
              Stop
            </HubButton>
          </>
        ) : (
          <HubButton
            variant="gradient"
            busy={starting || !!embedding}
            disabled={!canTrain}
            onClick={trainNow}
            title={
              training.busyElsewhere
                ? `A model is still training in “${training.elsewhere}”. It is saved there when it finishes; train this one after.`
                : b.head
                ? `Read the ${b.head.input === "image" ? "pictures" : "texts"} with the encoder, then train the layers on what it reads, in this browser`
                : remoteUnavailable
                ? `The Jupyter kernel is ${remoteRuntimeStatus}. Wait until it is ready.`
                : pinned
                  ? "A pinned architecture is run from Research."
                  : empty
                    ? "Add layers to train a model."
                    : runtimeTarget === "remote"
                      ? "Generate the Python script and run it on the attached kernel"
                      : "Generate the TF.js script and run it in this browser"
            }
          >
            {!starting && !embedding && <Play aria-hidden className="h-3 w-3 fill-current" />}
            {embedding ? "Reading…" : "Train"}
          </HubButton>
        )}
        {!running && training.busyElsewhere && !hubGraph && (
          <HubButton variant="outline" disabled={!queueable} onClick={queueTrain} title="Add this run to the queue. It starts when the run in the other project ends.">
            <ListPlus aria-hidden className="h-3 w-3" />
            Queue
          </HubButton>
        )}
        </div>
      ),
    },
  ];

  return (
    <div ref={root} className="hub-surface relative flex h-full min-h-0 flex-1 flex-col overflow-hidden text-foreground">
      <header className="@container flex h-[52px] shrink-0 items-center border-b border-border/70 px-4">
        <PriorityBar items={headerItems} gap={6} moreBefore="runtime" moreLabel="More model actions" />
      </header>

      {pinned && (
        <div className="shrink-0 border-b border-border/70 px-4 py-2">
          <Callout
            tone="accent"
            actions={
              <>
                <HubButton size="sm" variant="outline" onClick={() => requestOpenView({ view: "research" })}>
                  Open Research
                </HubButton>
                <HubButton size="sm" variant="outline" onClick={() => requestOpenView({ view: "code" })}>
                  Open Code
                </HubButton>
              </>
            }
          >
            Pinned Research architecture · source code is authoritative. Edit the model in Research Configuration or Code.
          </Callout>
        </div>
      )}

      {!pinned && <HeldQueueOffer />}

      {!pinned && runtimeTarget === "browser" && !classical && !b.hub && !b.head && <ResumeOffer modelName={b.training.modelName} running={training.active} canResume={canTrain} onResume={resumeRun} gpuLost={gpuLost} batchSize={b.training.batchSize} onRetrySmaller={retrySmaller} />}

      {/* The canvas keeps room to work in. The layer rail and the inspector sit beside it while there is room for
          all three, and lie over it when there is not (a narrow editor area in the desktop app, a small window). */}
      <div ref={frameRef} className="relative flex min-h-0 flex-1">
        {railDocked && <LayerRail disabled={readOnly} onAdd={addFromRail} onLoadTemplate={loadTemplate} onCollapse={foldRail} onQuickAdd={openQuickAdd} />}

        <div ref={setCanvas} className="@container relative min-w-0 flex-1 bg-studio-bg/60">
          <FlowCanvas
            view={previewView ?? view}
            connections={preview ? preview.graph.connections : connections}
            editable={!readOnly && !preview}
            gridSnap={b.gridSnap}
            showMinimap={showMinimap}
            selectionRevision={b.selectionRevision}
            onSelect={b.selectOnCanvas}
            onMove={b.moveNodes}
            onRemove={b.remove}
            onConnect={b.connect}
            onDropLayer={dropLayer}
            onInsertOn={insertOn}
            onAddAt={addAt}
            edgeShapes={preview ? NO_EDGE_SHAPES : edgeShapes}
            showShapes={showShapes && !preview}
          />
          {showXray && !preview && <XrayDepthStrip layers={depthLayers} onSelect={showNode} />}

          {empty && <EmptyCanvas disabled={readOnly} onQuickAdd={openQuickAdd} onImport={() => setJsonMode("import")} onLoadTemplate={loadTemplate} />}

          {/* Along the top of the canvas, laid out together so neither covers the other: "Tell the canvas…" on the
              right (edits by sentence, checked on a copy and applied as one undo step, canvasProposal.ts), what the
              dataset suggests on the left. When both do not fit on one line, the suggestions go under. */}
          <div className="pointer-events-none absolute inset-x-4 top-4 z-20 flex flex-row-reverse flex-wrap items-start gap-3">
            {!empty && !b.hub && !b.head && !classical && (
              <div className="pointer-events-none w-[min(27rem,100%)]">
                <CanvasCommandBar graph={graph} selected={selected} dataset={dataset} training={b.training} disabled={readOnly} disabledReason={whyReadOnly} onApply={b.applyProposal} onPreview={setPreview} lastRunError={lastRunError} xray={xrayFound} />
              </div>
            )}
            {!b.hub && !b.head && (
              <div className="pointer-events-none mr-auto min-w-0 flex-1 basis-[240px]">
              <Suggestions
                dataset={dataset}
                cursor={cursorSource ?? null}
                nodes={nodes}
                disabled={readOnly}
                onAddInput={(shape) => addLayer("input", { config: { shape } })}
                onAddOutputs={(columns) => addLayers(columns.map((column) => ({ layer: "output", config: outputHeadConfig(dataset, column) })))}
                onAddOutput={() => addLayer("output")}
                onShowNode={showNode}
              />
              </div>
            )}
            {preview && (
              <div className="basis-full">
                <span className="inline-block rounded-md border border-primary/40 bg-background/90 px-2.5 py-1 font-mono text-[11px] text-primary shadow-sm">
                  Previewing a change that is not applied yet: dashed layers are new
                </span>
              </div>
            )}
          </div>

          {/* With the rail out of the way, the two things it offered stay within reach. */}
          {!railDocked && !railOverlay && (
            <Floating className="absolute left-4 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center gap-0.5 p-1">
              <ToolButton onClick={showRail} title="Show the layer rail" aria-label="Show the layer rail" className="w-7 justify-center px-0">
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </ToolButton>
              <ToolButton onClick={openQuickAdd} disabled={readOnly} title={`Add a layer (${MOD_KEY} K)`} aria-label="Add a layer" className="w-7 justify-center px-0 text-foreground">
                <Plus className="h-3.5 w-3.5" />
              </ToolButton>
            </Floating>
          )}

          {/* Along the bottom: the model's state on the left, the canvas tools on the right. One row; the tools give
              way into their own "More" menu before anything overlaps. */}
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex items-end gap-3">
            {!empty && (
              // A backing of its own: layers pass underneath it as the canvas pans.
              <div className="flex min-w-0 max-w-[45%] shrink items-center gap-x-2 rounded-lg bg-background/75 px-1 py-0.5 font-mono text-[11px] text-muted-foreground backdrop-blur-sm">
                <button
                  type="button"
                  onClick={() => openDock("problems")}
                  className="pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                  title="Show the problems"
                >
                  <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", errors > 0 ? "bg-hub-danger" : warnings > 0 ? "bg-hub-warn" : "bg-hub-success")} />
                  {errors > 0 ? plural(errors, "error") : warnings > 0 ? plural(warnings, "warning") : "no problems"}
                  {errors > 0 && warnings > 0 && ` · ${plural(warnings, "warning")}`}
                </button>
                <span aria-hidden className="shrink-0">·</span>
                <span className="truncate pr-1" title={whyReadOnly ?? undefined}>{whyReadOnly ? whyReadOnly : b.savedAt ? `saved ${new Date(b.savedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : project ? "not saved yet" : "no project open"}</span>
              </div>
            )}
            <div className="pointer-events-auto ml-auto min-w-0 flex-1">
              <PriorityBar
                items={toolItems}
                align="end"
                gap={2}
                moreLabel="Canvas tools"
                moreWidth={28}
                moreClassName="h-7 rounded-[7px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:bg-primary/[0.14] data-[state=open]:text-primary"
                groupClassName="rounded-[11px] border border-border bg-card/90 p-1 shadow-[0_8px_30px_hsl(240_20%_4%/0.18)] backdrop-blur-md"
              />
            </div>
          </div>
        </div>

        {/* The inspector: beside the canvas, or over its right side when the canvas would be too narrow. */}
        <div className={cn(inspectorDocked ? "contents" : "absolute inset-y-0 right-0 z-30 flex max-w-[calc(100%-2.5rem)] bg-background shadow-[-12px_0_32px_hsl(240_20%_4%/0.35)]")}>
        <Inspector
          nodes={nodes}
          selected={selected}
          inputShape={singleInput ? (estimate?.perLayerParams.get(singleInput.fromNode)?.outputShape ?? null) : null}
          estimate={single ? (estimate?.perLayerParams.get(single.id) ?? null) : null}
          shapes={single && !b.shapeReport.unchecked ? (b.shapeReport.nodes.get(single.id) ?? null) : null}
          reached={!!single && reachable.has(single.id)}
          problems={single ? problems.filter((problem) => problem.nodeId === single.id) : []}
          dataset={dataset}
          hub={b.hub}
          head={b.head}
          disabled={readOnly}
          disabledReason={whyReadOnly}
          onUpdate={updateConfig}
          onRemove={b.remove}
          onDuplicate={duplicateSelected}
          onCopy={() => void copyLayers()}
          onFreezeAbove={b.freezeAbove}
          onUnfreeze={b.unfreeze}
          frozenCount={b.frozenCount}
          onClose={() => select([])}
          onApplyFix={applyFix}
          xray={single && xray?.get(single.id) ? { layer: xray.get(single.id)!, findings: xrayFound.filter((finding) => finding.nodeIds.includes(single.id)) } : null}
        />
        </div>

        {/* The rail over the canvas, when there is no room for it beside. Adding a layer puts it away. */}
        {railOverlay && !railDocked && (
          <div className="absolute inset-y-0 left-0 z-30 flex max-w-[calc(100%-2.5rem)] bg-background shadow-[12px_0_32px_hsl(240_20%_4%/0.35)]">
            <LayerRail disabled={readOnly} onAdd={addFromRailOverlay} onLoadTemplate={loadTemplateOverlay} onCollapse={hideRailOverlay} onQuickAdd={openQuickAdd} />
          </div>
        )}
      </div>

      <Dock
        state={dock}
        onChange={setDock}
        training={training}
        nodes={nodes}
        estimate={estimate}
        warmStart={b.start.plan}
        memory={b.memory}
        memoryBudget={b.memoryBudget}
        runtimeTarget={runtimeTarget}
        reachable={reachable}
        problems={problems}
        portability={portability}
        code={b.code}
        hub={b.hub}
        onExport={pinned || b.hub ? undefined : () => setExportIntent("code")}
        dataset={dataset}
        onApplyTuning={updateConfig}
        connections={connections}
        trainingSettings={b.training}
        onApplyTrainingSettings={b.setTraining}
        onApplyGraphFix={b.applyShapeFix}
        onApplyAndCompare={(runId, fix) => {
          const projectId = getActiveProject()?.id;
          if (!projectId) return;
          void import("@/lib/ml/applyAndCompare").then(({ applyAndCompare }) => {
            const result = applyAndCompare(projectId, runId, fix);
            if (result.ok) {
              openDock("runs");
              toast.success(`Queued ${result.label}.`, { description: "When it ends, the Runs tab shows it against the run before the fix. The open design is unchanged." });
            } else toast.error(result.reason);
          });
        }}
        modelName={b.training.modelName}
        codeFilename={codeFilename}
        pinned={pinned}
        selected={selected}
        canTrain={canTrain}
        onTrain={trainNow}
        shapeCheck={shapeCheck}
        onSelectNode={showNode}
        onApplyFix={applyFix}
        canEdit={!readOnly}
      />

      <QuickAdd target={quickAdd} onClose={() => setQuickAdd(null)} onChoose={chooseLayer} onLoadTemplate={loadTemplate} />
      <TrainingDialog
        open={trainingOpen}
        onOpenChange={setTrainingOpen}
        training={b.training}
        setTraining={b.setTraining}
        dataset={dataset}
        runtimeTarget={runtimeTarget}
        classical={classical}
        models={savedModels.filter((model) => !model.encoder)}
        encoderModels={savedModels.filter((model) => model.encoder).length}
        start={b.start}
        nodes={nodes}
        onShowCode={() => {
          setTrainingOpen(false);
          openDock("code");
        }}
        onTrainOnGpu={pinned || classical ? undefined : () => setExportIntent("desktop")}
        gpuBlockedNote={portability.portable ? null : "Browser only for now: see the badge in the header for what keeps this design from running on the GPU."}
      />
      <JsonDialog
        mode={jsonMode}
        onModeChange={setJsonMode}
        exportJson={b.exportJson}
        fileName={`${b.training.modelName.trim().replace(/[^\w.-]+/g, "-") || "model"}.model.json`}
        canImport={!readOnly}
        onImport={b.importJson}
        onAdd={b.pasteJson}
      />
      <PreTrainDialog
        open={preTrainOpen}
        onOpenChange={setPreTrainOpen}
        nodes={nodes}
        estimate={estimate}
        memory={b.memory}
        memoryCheck={memoryCheck}
        problems={problems}
        runtimeTarget={runtimeTarget}
        noDataset={!dataset}
        canEdit={!readOnly}
        onApplyFix={applyFix}
        onShowLayer={showNode}
        onShowProblems={() => openDock("problems")}
        onTrain={() => void train(true)}
        onApplyAndTrain={applyAndTrain}
        integrity={integrity.report}
        onOpenDataHub={() => requestOpenView({ view: "data" })}
      />
      {exportIntent && (
        <ExportPortableDialog
          open
          intent={exportIntent}
          onOpenChange={(open) => !open && setExportIntent(null)}
          design={
            graphId && !pinned && nodes.length > 0
              ? { id: graphId, name: b.training.modelName.trim() || "Untitled model graph", graph: { nodes, connections }, training: b.training }
              : null
          }
          designNote={pinned ? "This model is a Research architecture, written as code in Research. Export it from there." : !graphId ? "The model is saved as you draw it. Add a layer, then export." : "The canvas has no layers yet."}
          dataset={dataset && dataset.records.length > 0 && !cursorSource ? dataset : null}
          wholeTable={cursorSource?.wholeTable ? { name: cursorSource.name, totalRows: cursorSource.totalRows, ...cursorSource.wholeTable } : null}
          datasetNote={cursorSource && !cursorSource.wholeTable ? "This dataset is read in pages from a database, so its rows are not all here. Bring it in as a table first (Data Hub)." : "Choose a dataset in the Model Builder: the exported project carries the data the model trains on."}
        />
      )}
    </div>
  );
}
