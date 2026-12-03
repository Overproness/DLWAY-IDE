"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Edge, Node } from "@xyflow/react";
import { ArrowLeft, FileJson, History, ListTree, Network, Redo2, Save, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { HubButton, IconButton } from "@/components/studio/datahub/ui/hub";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { getOperationAdapter } from "@/lib/pipelines/adapters/registry";
import { getDefinition, getRevision, listDefinitionsByProject, publishRevision, saveDraft } from "@/lib/pipelines/definitions/revisionStore";
import { rememberPipelineNames } from "@/lib/pipelines/operations/pipelineNames";
import { portsOf } from "@/lib/pipelines/adapters/registry";
import { nodeFromAsset } from "@/lib/pipelines/operations/nodeFromAsset";
import type { AddStepRequest } from "@/lib/pipelines/operations/addToPipeline";
import { applyReplacement } from "@/lib/pipelines/assets/references";
import { normalizeParameters } from "@/lib/pipelines/parameters";
import type { PipelineParameter, PipelineRevision } from "@/lib/pipelines/types";
import { AssetDragPanel, type DraggedAssetPayload, type DraggedOperationPayload } from "./AssetDragPanel";
import { STEP_PALETTE } from "@/lib/pipelines/operations/stepPalette";
import { PipelineCanvas } from "./PipelineCanvas";
import { NodeConfigSheet } from "./NodeConfigSheet";
import { RunPanel } from "./RunPanel";
import { PinnedUpdatesBanner } from "./PinnedUpdatesBanner";
import { ComponentUpdatesBanner } from "./ComponentUpdatesBanner";
import { RevisionHistoryDialog } from "./RevisionHistoryDialog";
import { PipelineDetailsPopover } from "./PipelineDetailsPopover";
import { DefinitionEditorDialog } from "./DefinitionEditorDialog";
import { snapshotOf as snapshotOfState, type EditorState } from "./editorState";
import { useEditorHistory } from "./useEditorHistory";
import { ConnectionsEditor } from "./ConnectionsEditor";
import { OutlineView } from "./OutlineView";
import { nodeDisplayNames } from "./nodeSummary";
import { withWire } from "@/lib/pipelines/graph/connections";
import type { AppliedText } from "@/lib/pipelines/portability/workingCopy";
import { copyStepsText, pasteStepsText } from "@/lib/pipelines/portability/clipboard";
import type { Area } from "@/lib/studio/canvasPlacement";
import { toFlowGraph, toLayout, toPipelineGraph, type OperationNodeData } from "./graphMapping";
import { EMPTY_CANVAS, normalizeCanvas, type CanvasObjects } from "@/lib/pipelines/canvasObjects";

const DEFAULT_NAME = "Untitled pipeline";

function newNodeId(): string {
  return `node_${crypto.randomUUID().slice(0, 8)}`;
}

/** Everything a save would write, as one comparable string (see editorState.ts). */
function snapshotOf(name: string, nodes: Node<OperationNodeData>[], edges: Edge[], parameters: PipelineParameter[], description = "", tags: string[] = [], canvas: CanvasObjects = EMPTY_CANVAS): string {
  return snapshotOfState({ name, description, tags, nodes, edges, parameters, canvas });
}

interface PipelineEditorProps {
  projectId: string;
  /** Omit to start a brand-new, unsaved pipeline. */
  definitionId?: string;
  /** A run to show opened in the history (a clicked run alert). */
  focusRunId?: string;
  /** A step another module asked to add to this pipeline; it is put on the canvas once, unsaved, like one dropped there. */
  addStep?: AddStepRequest;
  onExit: () => void;
}

/** Assembles the 3-pane editor (existing-work drag panel | canvas | run panel) and owns the
 *  in-editor graph as plain useState — {name, nodes, edges} is far smaller than PrepFlow's own
 *  graph state, so a dedicated Zustand store isn't warranted here (see the plan). The graph is
 *  saved as the definition's draft (with canvas positions); Publish & Run saves it first. */
export function PipelineEditor({ projectId, definitionId, focusRunId, addStep, onExit }: PipelineEditorProps) {
  const [name, setName] = useState(DEFAULT_NAME);
  const [currentDefinitionId, setCurrentDefinitionId] = useState(definitionId);
  const [nodes, setNodes] = useState<Node<OperationNodeData>[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [parameters, setParameters] = useState<PipelineParameter[]>([]);
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  // Annotations and groups of steps on the canvas
  const [canvas, setCanvas] = useState<CanvasObjects>(EMPTY_CANVAS);
  const [configNodeId, setConfigNodeId] = useState<string | null>(null);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  // The steps as a picture (the canvas) or as a list (the outline): the same pipeline, either way.
  const [viewMode, setViewMode] = useState<"canvas" | "outline">("canvas");
  const rootRef = useRef<HTMLDivElement>(null);
  // Bumped when a step is added from outside, so the canvas brings it into view.
  const [fitSignal, setFitSignal] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Bumped when this pipeline is published, so what depends on its published revision looks again.
  const [publishedTick, setPublishedTick] = useState(0);
  // null while an existing pipeline is still loading; a new one starts out clean and empty.
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(() => (definitionId ? null : snapshotOf(DEFAULT_NAME, [], [], [])));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [leavePromptOpen, setLeavePromptOpen] = useState(false);

  const snapshot = useMemo(() => snapshotOf(name, nodes, edges, parameters, description, tags, canvas), [name, nodes, edges, parameters, description, tags, canvas]);
  const loading = savedSnapshot === null;
  const dirty = !loading && snapshot !== savedSnapshot;

  // Undo and redo over everything the editor holds (steps, wires, positions, settings, parameters, name, description, tags).
  const editorState = useMemo<EditorState>(() => ({ name, description, tags, nodes, edges, parameters, canvas }), [name, description, tags, nodes, edges, parameters, canvas]);
  const applyEditorState = useCallback((state: EditorState) => {
    setName(state.name);
    setDescription(state.description);
    setTags(state.tags);
    setNodes(state.nodes.map((n) => ({ ...n, selected: false })));
    setEdges(state.edges.map((e) => ({ ...e, selected: false })));
    setParameters(state.parameters);
    setCanvas(state.canvas);
  }, []);
  const { undo, redo, canUndo, canRedo } = useEditorHistory({ ready: !loading, state: editorState, stateKey: snapshot, apply: applyEditorState });

  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes — only while this editor is the one on screen and the focus isn't in a field or a dialog (they have their own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const root = rootRef.current;
      if (!root || root.offsetParent === null) return; // the Pipelines view is hidden
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog']")) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // What a "Run Pipeline" step should call the pipeline it runs on the canvas.
  useEffect(() => {
    void listDefinitionsByProject(projectId).then(rememberPipelineNames);
  }, [projectId]);

  useEffect(() => {
    if (!definitionId) return;
    let cancelled = false;
    (async () => {
      const definition = await getDefinition(definitionId);
      if (cancelled) return;
      if (!definition) {
        setSavedSnapshot(snapshotOf(DEFAULT_NAME, [], [], []));
        return;
      }
      // The draft is the working copy (with the positions the user left); a pipeline that was only
      // ever published falls back to its revision, laid out afresh.
      let flow: { nodes: Node<OperationNodeData>[]; edges: Edge[] } = { nodes: [], edges: [] };
      let loadedParameters: PipelineParameter[] = [];
      if (definition.draft) {
        flow = toFlowGraph(definition.draft.nodes, definition.draft.edges, definition.draft.layout);
        loadedParameters = definition.draft.parameters ?? [];
      } else if (definition.publishedRevisionId) {
        const revision = await getRevision(definition.publishedRevisionId);
        if (cancelled) return;
        if (revision) {
          flow = toFlowGraph(revision.nodes, revision.edges);
          loadedParameters = revision.parameterSchema ?? [];
        }
      }
      setName(definition.name);
      setDescription(definition.description ?? "");
      setTags(definition.tags ?? []);
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setParameters(loadedParameters);
      const loadedCanvas = normalizeCanvas(definition.draft?.canvas, flow.nodes.map((n) => n.id));
      setCanvas(loadedCanvas);
      setSavedSnapshot(snapshotOf(definition.name, flow.nodes, flow.edges, loadedParameters, definition.description ?? "", definition.tags ?? [], loadedCanvas));
    })();
    return () => {
      cancelled = true;
    };
  }, [definitionId]);

  // A step another module asked for ("Add to pipeline") goes on the canvas to the right of what is there, once the pipeline has loaded.
  const addedSteps = useRef(new Set<string>());
  useEffect(() => {
    if (!addStep || loading || addedSteps.current.has(addStep.token)) return;
    addedSteps.current.add(addStep.token);
    const adapter = getOperationAdapter(addStep.operationId);
    queueMicrotask(() => {
      setNodes((prev) => {
        const x = prev.length > 0 ? Math.max(...prev.map((n) => n.position.x)) + 340 : 80;
        const y = prev.length > 0 ? (prev.reduce((right, n) => (n.position.x >= right.position.x ? n : right)).position.y) : 120;
        const added: Node<OperationNodeData> = { id: newNodeId(), type: "operation", position: { x, y }, data: { operationId: addStep.operationId, operationVersion: adapter?.operationVersion ?? 1, config: addStep.config } };
        return [...prev, added];
      });
      if (!definitionId && addStep.suggestedName) setName((current) => (current === DEFAULT_NAME ? addStep.suggestedName! : current));
      setFitSignal((n) => n + 1);
    });
  }, [addStep, loading, definitionId]);

  const latest = useRef({ projectId, definitionId: currentDefinitionId, name, description, tags, nodes, edges, parameters, canvas, dirty });
  useEffect(() => {
    latest.current = { projectId, definitionId: currentDefinitionId, name, description, tags, nodes, edges, parameters, canvas, dirty };
  });
  const skipAutosaveRef = useRef(false);

  // Leaving the editor any way other than Discard (a project switch unmounts it) keeps the edits:
  // best-effort, since nothing can be awaited here.
  useEffect(
    () => () => {
      const s = latest.current;
      if (!s.dirty || skipAutosaveRef.current) return;
      const graph = toPipelineGraph(s.nodes, s.edges);
      void saveDraft({ projectId: s.projectId, definitionId: s.definitionId, name: s.name, description: s.description, tags: s.tags, nodes: graph.nodes, edges: graph.edges, parameters: s.parameters, layout: toLayout(s.nodes), canvas: s.canvas }).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** Saves the working copy and resolves to the definition's id. Failures surface in the header. */
  const save = useCallback(async (): Promise<string> => {
    setSaving(true);
    setSaveError(null);
    const savedSnapshotValue = snapshotOf(name, nodes, edges, parameters, description, tags, canvas);
    try {
      const graph = toPipelineGraph(nodes, edges);
      const definition = await saveDraft({ projectId, definitionId: currentDefinitionId, name, description, tags, nodes: graph.nodes, edges: graph.edges, parameters, layout: toLayout(nodes), canvas });
      setCurrentDefinitionId(definition.id);
      setSavedSnapshot(savedSnapshotValue);
      return definition.id;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      setSaving(false);
    }
  }, [projectId, currentDefinitionId, name, description, tags, nodes, edges, parameters, canvas]);

  /** Saves the working copy and publishes it as a new revision (a no-op revision-wise when nothing executable changed) — without running it. */
  const publish = useCallback(async () => {
    const definitionIdSaved = await save();
    const graph = toPipelineGraph(nodes, edges);
    const requiredCapabilities = [...new Set(graph.nodes.flatMap((n) => getOperationAdapter(n.operationId)?.requiredCapabilities ?? []))];
    await publishRevision({ projectId, definitionId: definitionIdSaved, name, nodes: graph.nodes, edges: graph.edges, parameterSchema: parameters, requiredCapabilities });
    setPublishedTick((n) => n + 1);
  }, [save, nodes, edges, projectId, name, parameters]);

  /** A past revision's steps become the working copy — on the canvas, unsaved. Steps that were already there keep their place. */
  const restoreRevision = useCallback(
    (revision: PipelineRevision) => {
      const flow = toFlowGraph(revision.nodes, revision.edges, toLayout(nodes));
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setParameters(revision.parameterSchema ?? []);
      setConfigNodeId(null);
      setFitSignal((n) => n + 1);
    },
    [nodes],
  );

  /** Text edited in the definition view, applied: its steps, wires, parameters and name replace the canvas's, unsaved. Steps already there keep their place. */
  const applyDefinition = useCallback(
    (applied: Extract<AppliedText, { ok: true }>) => {
      const flow = toFlowGraph(applied.nodes, applied.edges, { ...toLayout(nodes), ...applied.layout });
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setParameters(applied.parameters);
      setCanvas(applied.canvas);
      setName(applied.name);
      setConfigNodeId(null);
      setFitSignal((n) => n + 1);
    },
    [nodes],
  );

  const workingGraph = useMemo(() => {
    const graph = toPipelineGraph(nodes, edges);
    return { nodes: graph.nodes, edges: graph.edges, parameterSchema: normalizeParameters(parameters) ?? [] };
  }, [nodes, edges, parameters]);

  const handleBack = () => {
    if (dirty) setLeavePromptOpen(true);
    else onExit();
  };

  /** Where the next step goes when it is added by a button rather than dropped: to the right of everything on the canvas. */
  const nextPosition = (existing: Node<OperationNodeData>[]) => {
    if (existing.length === 0) return { x: 80, y: 120 };
    const rightmost = existing.reduce((right, n) => (n.position.x >= right.position.x ? n : right));
    return { x: rightmost.position.x + 300, y: rightmost.position.y };
  };

  const addNode = (operationId: string, config: unknown, position: { x: number; y: number }) => {
    const adapter = getOperationAdapter(operationId);
    const newNode: Node<OperationNodeData> = {
      id: newNodeId(),
      type: "operation",
      position,
      data: { operationId, operationVersion: adapter?.operationVersion ?? 1, config },
    };
    setNodes((prev) => [...prev, newNode]);
  };

  const handleDropOperation = (payload: DraggedOperationPayload, position: { x: number; y: number }) => {
    const step = STEP_PALETTE.find((s) => s.operationId === payload.operationId);
    if (step) addNode(step.operationId, step.defaultConfig(projectId), position);
  };

  /** The Add buttons of the side panel: the same steps as dragging, placed after the last one. */
  const handleAddOperation = (payload: DraggedOperationPayload) => {
    const step = STEP_PALETTE.find((s) => s.operationId === payload.operationId);
    if (!step) return;
    addNode(step.operationId, step.defaultConfig(projectId), nextPosition(nodes));
    setFitSignal((n) => n + 1);
  };
  const handleAddAsset = async (payload: DraggedAssetPayload) => {
    const made = await nodeFromAsset(projectId, payload.type, payload.assetId);
    if (!made) return;
    addNode(made.operationId, made.config, nextPosition(nodes));
    setFitSignal((n) => n + 1);
  };

  /** Wires one step's input to another's output (or disconnects it), from a list field instead of a dragged wire. */
  const wireInput = (nodeId: string, port: string, source: { nodeId: string; port: string } | null) => {
    setEdges((prev) => withWire(prev, nodeId, port, source) as Edge[]);
  };
  const removeStep = (nodeId: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== nodeId));
    setEdges((prev) => prev.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setConfigNodeId((current) => (current === nodeId ? null : current));
  };
  const stepNames = useMemo(() => nodeDisplayNames(nodes), [nodes]);

  // ── Copy, cut and paste of steps, as the text Export writes (lib/pipelines/portability/clipboard.ts) ──
  const workingCopy = () => {
    const graph = toPipelineGraph(nodes, edges);
    return { name, nodes: graph.nodes, edges: graph.edges, parameters, layout: toLayout(nodes), canvas };
  };
  const copySteps = (ids: string[], cut: boolean): string | null => {
    const text = copyStepsText(projectId, workingCopy(), new Set(ids));
    if (text === null) return null;
    if (cut) {
      const gone = new Set(ids);
      setNodes((prev) => prev.filter((n) => !gone.has(n.id)));
      setEdges((prev) => prev.filter((e) => !gone.has(e.source) && !gone.has(e.target)));
      setConfigNodeId((current) => (current && gone.has(current) ? null : current));
    }
    toast.success(`${cut ? "Cut" : "Copied"} ${ids.length} step${ids.length === 1 ? "" : "s"}, paste here, in another pipeline or in another project.`);
    return text;
  };
  const pasteSteps = async (text: string, place: { center: { x: number; y: number }; within: Area }) => {
    const pasted = await pasteStepsText(projectId, text, workingCopy(), { ...place, newId: newNodeId });
    if (!pasted.ok) {
      toast.error(`Nothing was pasted. ${pasted.message}`);
      return;
    }
    const flow = toFlowGraph(pasted.nodes, pasted.edges, pasted.layout);
    // The pasted steps become the selection, so they can be moved or deleted as one.
    setNodes((prev) => [...prev.map((n) => (n.selected ? { ...n, selected: false } : n)), ...flow.nodes.map((n) => ({ ...n, selected: true }))]);
    setEdges((prev) => [...prev.map((e) => (e.selected ? { ...e, selected: false } : e)), ...flow.edges]);
    setParameters(pasted.parameters);
    const summary = `Pasted ${pasted.nodes.length} step${pasted.nodes.length === 1 ? "" : "s"}`;
    if (pasted.notes.length > 0) toast.warning(`${summary}. Worth a look: ${pasted.notes.slice(0, 3).join(" ")}`);
    else toast.success(`${summary}.`);
  };

  const handleDropAsset = async (payload: DraggedAssetPayload, position: { x: number; y: number }) => {
    // Null when the asset was removed between drag start and drop, or can't be used (AssetDragPanel
    // already greys those out); nothing is added then.
    const made = await nodeFromAsset(projectId, payload.type, payload.assetId);
    if (made) addNode(made.operationId, made.config, position);
  };

  const configNode = nodes.find((n) => n.id === configNodeId) ?? null;
  // The dataset feeding the open node's input, when the node upstream reads a known one.
  const upstreamEdge = configNode ? edges.find((e) => e.target === configNode.id && (e.targetHandle ?? "primary") === "data") : undefined;
  const upstreamNode = upstreamEdge ? nodes.find((n) => n.id === upstreamEdge.source) : undefined;
  const upstreamDatasetId =
    upstreamNode?.data.operationId === "dataHub.readDataset" ? ((upstreamNode.data.config as { datasetId?: string } | undefined)?.datasetId ?? undefined) : undefined;

  return (
    <div ref={rootRef} className="flex h-full w-full flex-col overflow-hidden bg-studio-bg">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-studio-border px-3">
        <IconButton onClick={handleBack} title="Back to Pipelines">
          <ArrowLeft className="h-3.5 w-3.5" />
        </IconButton>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-7 w-64 border-none bg-transparent text-sm font-semibold shadow-none focus-visible:ring-1"
          placeholder={DEFAULT_NAME}
          disabled={loading}
        />
        <span className={`text-[11px] ${saveError ? "text-destructive" : "text-muted-foreground"}`} data-testid="save-status">
          {saveError ? `Couldn't save: ${saveError}` : loading ? "Loading…" : saving ? "Saving…" : dirty ? "Unsaved changes" : "Saved"}
        </span>
        <PipelineDetailsPopover description={description} tags={tags} onChange={(details) => (setDescription(details.description), setTags(details.tags))} disabled={loading} />
        <div className="flex-1" />
        <IconButton onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo || loading}>
          <Undo2 className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton onClick={redo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!canRedo || loading}>
          <Redo2 className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton onClick={() => setDefinitionOpen(true)} title="Definition: the pipeline as text" aria-label="Definition" disabled={loading}>
          <FileJson className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton onClick={() => setHistoryOpen(true)} title="Revision history" aria-label="Revision history" disabled={!currentDefinitionId}>
          <History className="h-3.5 w-3.5" />
        </IconButton>
        <HubButton variant="outline" size="sm" disabled={loading || saving || !dirty} onClick={() => void save().catch(() => {})}>
          <Save className="h-3 w-3" /> Save
        </HubButton>
      </div>

      <ComponentUpdatesBanner
        nodes={nodes.map((n) => ({ id: n.id, operationId: n.data.operationId, config: n.data.config }))}
        nameOf={(id) => stepNames.get(id) ?? id}
        onUpdate={(updates) => setNodes((prev) => prev.map((n) => { const u = updates.find((x) => x.nodeId === n.id); return u ? { ...n, data: { ...n.data, config: { ...(n.data.config as Record<string, unknown>), linkedRevisionId: u.currentRevisionId } } } : n; }))}
      />
      <PinnedUpdatesBanner projectId={projectId} definitionId={currentDefinitionId} onPublish={publish} checkKey={publishedTick} disabled={loading || saving} />

      <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1 overflow-hidden">
        <ResizablePanel id="pipelines-assets" order={1} defaultSize={18} minSize={12} maxSize={30}>
          <AssetDragPanel projectId={projectId} onAddAsset={(payload) => void handleAddAsset(payload)} onAddOperation={handleAddOperation} />
        </ResizablePanel>
        <ResizableHandle withHandle />

        <ResizablePanel id="pipelines-canvas" order={2} minSize={30}>
          <div className="flex h-full flex-col">
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-studio-border px-2" role="group" aria-label="How to show the steps">
              <button type="button" aria-pressed={viewMode === "canvas"} onClick={() => setViewMode("canvas")} className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${viewMode === "canvas" ? "bg-primary/15 font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                <Network className="h-3 w-3" /> Canvas
              </button>
              <button type="button" aria-pressed={viewMode === "outline"} onClick={() => setViewMode("outline")} className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${viewMode === "outline" ? "bg-primary/15 font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                <ListTree className="h-3 w-3" /> Outline
              </button>
              <span className="ml-2 text-[10px] text-muted-foreground">{nodes.length} step{nodes.length === 1 ? "" : "s"}</span>
            </div>
            <div className="min-h-0 flex-1">
          {viewMode === "outline" ? (
            <OutlineView projectId={projectId} nodes={nodes} edges={edges} onOpenSettings={setConfigNodeId} onRemove={removeStep} onWire={wireInput} />
          ) : (
          <PipelineCanvas
            nodes={nodes}
            edges={edges}
            onNodesUpdate={setNodes}
            onEdgesUpdate={setEdges}
            canvas={canvas}
            onCanvasUpdate={setCanvas}
            fitSignal={fitSignal}
            onOpenNodeConfig={setConfigNodeId}
            onDropAsset={(payload, position) => void handleDropAsset(payload, position)}
            onDropOperation={handleDropOperation}
            onCopySteps={copySteps}
            onPasteSteps={(text, place) => void pasteSteps(text, place)}
          />
          )}
            </div>
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />

        <ResizablePanel id="pipelines-run" order={3} defaultSize={22} minSize={16} maxSize={36}>
          <RunPanel projectId={projectId} definitionId={currentDefinitionId} focusRunId={focusRunId} name={name} nodes={nodes} edges={edges} parameters={parameters} onParametersChange={setParameters} onReplaceAsset={(nodeId, missing, choice) => setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, config: applyReplacement({ config: n.data.config }, missing, choice).config } } : n)))} busy={loading || saving} onSaveDraft={save} />
        </ResizablePanel>
      </ResizablePanelGroup>

      <DefinitionEditorDialog open={definitionOpen} onOpenChange={setDefinitionOpen} projectId={projectId} working={{ name, nodes: workingGraph.nodes, edges: workingGraph.edges, parameters: workingGraph.parameterSchema, layout: toLayout(nodes), canvas }} onApply={applyDefinition} />
      <RevisionHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} projectId={projectId} definitionId={currentDefinitionId} working={workingGraph} hasUnsavedChanges={dirty} onRestore={restoreRevision} />

      <NodeConfigSheet
        node={configNode}
        connectedPorts={edges.filter((e) => e.target === configNodeId).map((e) => e.targetHandle ?? "primary")}
        connections={configNode ? <ConnectionsEditor node={configNode} nodes={nodes} edges={edges} names={stepNames} onWire={(port, source) => wireInput(configNode.id, port, source)} /> : undefined}
        upstreamDatasetId={upstreamDatasetId}
        parameters={parameters}
        definitionId={currentDefinitionId}
        onClose={() => setConfigNodeId(null)}
        onChange={(nodeId, config) => {
          setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, config } } : n)));
          // A step whose ports follow its settings (a code step's extra inputs and outputs) can lose one: its wires go with it.
          const operationId = nodes.find((n) => n.id === nodeId)?.data.operationId;
          const ports = operationId ? portsOf(operationId, config) : undefined;
          if (ports) {
            setEdges((prev) =>
              prev.filter(
                (e) =>
                  (e.target !== nodeId || ports.inputs.some((p) => p.name === (e.targetHandle ?? "primary"))) &&
                  (e.source !== nodeId || ports.outputs.some((p) => p.name === (e.sourceHandle ?? "output"))),
              ),
            );
          }
        }}
        allSteps={nodes.map((n) => ({ id: n.id, operationId: n.data.operationId }))}
        onExtrasChange={(nodeId, extras) => setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, runAfter: extras.runAfter, onFailure: extras.onFailure, breakpoint: extras.breakpoint, comment: extras.comment } } : n)))}
        onRetryChange={(nodeId, retryPolicy) => setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, retryPolicy } } : n)))}
        onTimeoutChange={(nodeId, timeoutMs) => setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, timeoutMs } } : n)))}
        onBindingsChange={(nodeId, parameterBindings) => setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, parameterBindings } } : n)))}
      />

      <AlertDialog open={leavePromptOpen} onOpenChange={setLeavePromptOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save your changes?</AlertDialogTitle>
            <AlertDialogDescription>&ldquo;{name}&rdquo; has changes that aren&rsquo;t saved yet.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                skipAutosaveRef.current = true;
                onExit();
              }}
            >
              Discard
            </AlertDialogAction>
            <AlertDialogAction
              onClick={() => {
                void save()
                  .then(() => {
                    skipAutosaveRef.current = true; // just saved — the unmount hook would only repeat it
                    onExit();
                  })
                  .catch(() => {});
              }}
            >
              Save
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
