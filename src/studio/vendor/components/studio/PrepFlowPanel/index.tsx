"use client";
import "./prepflow.css";
// Side-effect import: registers every transform (registry.ts's registerTransform) on the main
// thread. Without this, the registry is only ever populated inside the preprocessing Web Worker
// (worker-entry.ts) — a separate JS realm — so every main-thread lookup (NodePalette's
// getAllTransforms(), StepNode's getTransform(), graphRunner's requireTransform()) sees an empty
// registry: the Nodes palette renders nothing, existing Step nodes silently render null, and
// Run throws "Unknown transform id".
import "../../../lib/ml/preprocessing/transforms/index";
import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "../../ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../ui/select";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "../../ui/resizable";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "../../ui/dropdown-menu";
import {
  Database,
  Globe,
  Loader2,
  Save,
  HardDriveDownload,
  Undo2,
  Redo2,
  Terminal,
  Crosshair,
  Play,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  X,
} from "lucide-react";
import type { DataSource, ParsedDataset } from "../../../lib/dataHub/types";
import { usePrepFlowStore } from "../../../lib/ml/preprocessing/prepFlowStore";
import { useAttachedDatasetsBridge } from "../../../hooks/use-attached-datasets-bridge";
import { usePreprocessingWorker } from "../../../hooks/use-preprocessing-worker";
import { runGraph } from "../../../lib/ml/preprocessing/graph/graphRunner";
import {
  resolveDisplayNodeId,
  sourceDatasetIdsFeeding,
  stepNamesLeadingTo,
} from "../../../lib/ml/preprocessing/graph/graphUtils";
import { isSourceNode } from "../../../lib/ml/preprocessing/graph/types";
import { getTransform } from "../../../lib/ml/preprocessing/registry";
import { presentationFor } from "../../../lib/ml/preprocessing/nodePresentation";
import { stepTitle } from "../../../lib/dataHub/transform/stepNames";
import { serializeGraph } from "../../../lib/ml/preprocessing/graph/graphSerialization";
import { dataFrameToSchema } from "../../../lib/ml/preprocessing/graph/schemaAtNode";
import { flattenGraphToPipeline } from "../../../lib/ml/preprocessing/graph/flatten";
import { serializePrepFlow } from "../../../lib/ml/preprocessing/serialization";
import type {
  DataFrame,
  PreprocessingPipeline,
} from "../../../lib/ml/preprocessing/types";
import {
  getActiveProjectId,
  markDependentsStale,
  setActiveAsset,
  upsertAsset,
} from "../../../lib/project-store";
import { AddToPipelineMenu } from "../pipelines/AddToPipelineMenu";
import { HubButton } from "../datahub/ui/hub";
import { PriorityBar, useElementWidth, type BarItem, type BarMode } from "../shell/PriorityBar";
import {
  stepForAsset,
  suggestedPipelineName,
} from "../../../lib/pipelines/operations/addToPipeline";
import { nextVersionedName } from "../../../lib/dataHub/materialize";
import { useDatasetStore } from "../../../lib/dataHub/store/datasetStore";
import {
  planFlowSave,
  saveFlowResult,
  type FlowSavePlan,
} from "../../../lib/ml/preprocessing/saveFlowResult";
import { prepFlowEngine } from "../../../lib/ml/preprocessing/graph/engineSteps";
import { formatBytes } from "../datahub/ui/format";
import { toast } from "sonner";
import { SaveResultDialog, type SaveChoice } from "./SaveResultDialog";
import { DatasetBrowserPanel } from "./DatasetBrowserPanel";
import { PrepFlowCanvas } from "./canvas/PrepFlowCanvas";
import { OutlinePanel } from "./canvas/OutlinePanel";
import { NodeConfigPanel } from "./canvas/NodeConfigPanel";
import { StatusBar } from "./StatusBar";
import { usePrepFlowProject } from "@/hooks/use-prepflow-project";
import { useCustomSteps } from "@/lib/ml/preprocessing/customSteps/store";
import { assertDataSourceAvailable } from "@/lib/dataHub/dependencies";
import { useRemoteRuntimeStore } from "../../../lib/runtime/remoteRuntimeStore";
import {
  generatePrepFlowPython,
  PREPFLOW_REMOTE_RESULT_MARKER,
} from "../../../lib/ml/preprocessing/pythonCodeGenerator";
import { dfFromRecords } from "../../../lib/ml/preprocessing/types";
import {
  applyFileChanges,
  openWorkspaceFile,
} from "../../../lib/workspace-store";

interface PrepFlowPanelProps {
  projectId?: string | null;
  activeDataset: DataSource | null;
  /** All Data Hub sources, attachable to this workflow as Source nodes. */
  availableDatasets?: DataSource[];
  /** Kept for caller compatibility (project asset restore) — the graph canvas is the sole
   *  authoring surface now, so this legacy linear pipeline shape is no longer loaded on open. */
  initialPipeline?: PreprocessingPipeline;
  /** Called with a serialized PrepFlowArtifact when Save flattens the active chain (see
   *  flatten.ts) for Model Builder's inference-replay path. */
  onSave?: (artifact: unknown) => void;
  onOpenDataHub?: () => void;
  onSampleLoaded?: (datasetId: string, parsed: ParsedDataset) => void;
}

/** The look of the header's buttons (datahub/ui/hub.tsx HubButton, ghost) for a trigger another component draws (Add to pipeline). */
const HEADER_POPOVER_BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-foreground/[0.04] px-3 py-[5px] text-xs font-semibold text-foreground transition-colors hover:bg-foreground/[0.08] [&>svg]:h-3 [&>svg]:w-3";

// The canvas keeps at least this much room; the datasets rail and the applied-steps outline sit beside it only when there is
// room for them as well, and otherwise open over it.
const CANVAS_MIN = 480;
const RAIL_WIDTH = 236;
const OUTLINE_WIDTH = 280;

/** Main PrepFlow tab shell — the canvas-first, drag-and-drop node-graph editor. Every attached
 *  dataset is an undeletable Source node; transforms are dropped from the palette (in
 *  DatasetBrowserPanel's "Nodes" tab) as unconfigured nodes and wired up by drawing connections;
 *  every node's full parameter set is edited through NodeConfigPanel. Replaces the old "Add
 *  Step" linear-ledger UX entirely. */
export function PrepFlowPanel({
  projectId,
  activeDataset,
  availableDatasets,
  onSave,
  onOpenDataHub,
}: PrepFlowPanelProps) {
  usePrepFlowProject(projectId ?? getActiveProjectId());
  // The steps this project's people wrote are put in the registry, so a flow that uses them can draw and run them.
  const customStepsProject = projectId ?? getActiveProjectId();
  useEffect(() => {
    if (customStepsProject) void useCustomSteps.getState().load(customStepsProject);
  }, [customStepsProject]);
  const {
    graph,
    ensureGraph,
    attachedDatasetIds,
    attachDataset,
    reconcileSourceNodes,
    nodeResults,
    setNodeResult,
    updateNodeData,
    setAvailableDatasets,
    runStatus,
    setRunStatus,
    runLog,
    appendLog,
    clearLog,
    undoGraph,
    redoGraph,
    graphPast,
    graphFuture,
    selectedNodeId,
    setTargetColumns,
  } = usePrepFlowStore(
    useShallow((s) => ({
      graph: s.graph,
      ensureGraph: s.ensureGraph,
      attachedDatasetIds: s.attachedDatasetIds,
      attachDataset: s.attachDataset,
      reconcileSourceNodes: s.reconcileSourceNodes,
      nodeResults: s.nodeResults,
      setNodeResult: s.setNodeResult,
      updateNodeData: s.updateNodeData,
      setAvailableDatasets: s.setAvailableDatasets,
      runStatus: s.runStatus,
      setRunStatus: s.setRunStatus,
      runLog: s.runLog,
      appendLog: s.appendLog,
      clearLog: s.clearLog,
      undoGraph: s.undoGraph,
      redoGraph: s.redoGraph,
      graphPast: s.graphPast,
      graphFuture: s.graphFuture,
      selectedNodeId: s.selectedNodeId,
      setTargetColumns: s.setTargetColumns,
    })),
  );
  const [configNodeId, setConfigNodeId] = useState<string | null>(null);
  const closeConfigPanel = useCallback(() => setConfigNodeId(null), []);
  const [showLog, setShowLog] = useState(false);
  const [showOutline, setShowOutline] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [bodyRef, bodyWidth] = useElementWidth<HTMLDivElement>();
  const roomFor = (needed: number) => bodyWidth === 0 || bodyWidth >= needed;
  const railDocked = roomFor(RAIL_WIDTH + CANVAS_MIN);
  const outlineDocked = roomFor((railDocked ? RAIL_WIDTH : 0) + CANVAS_MIN + OUTLINE_WIDTH);
  // a share of the body, for the resizable panels, from a width in pixels
  const share = (px: number, min: number, max: number) => (bodyWidth > 0 ? Math.min(max, Math.max(min, (px / bodyWidth) * 100)) : min);
  // `materializing` is true while a result is being written to Data Hub (the dialog's Save button waits on it).
  const [materializing, setMaterializing] = useState(false);
  const [pendingSave, setPendingSave] = useState<{
    nodeName: string;
    df: DataFrame;
    /** A result the data engine holds: the query that makes every row (graph/engineSteps.ts). */
    engineSql?: string;
    plan: FlowSavePlan;
    defaultName: string;
    defaultLabel: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [attachWhenListed, setAttachWhenListed] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const remoteAttached = useRemoteRuntimeStore((state) =>
    Boolean(state.config),
  );
  const remoteStatus = useRemoteRuntimeStore((state) => state.status);
  const executeRemote = useRemoteRuntimeStore((state) => state.execute);
  const [runtimePreference, setRuntimePreference] = useState<
    "browser" | "remote" | null
  >(null);
  const runtimeTarget: "browser" | "remote" =
    runtimePreference === "browser" || !remoteAttached ? "browser" : "remote";
  // The heavy processing engine starts only when a worker-based step actually runs.
  const { runTransformStep } = usePreprocessingWorker({ lazy: true });

  useAttachedDatasetsBridge();

  useEffect(() => {
    ensureGraph();
  }, [ensureGraph]);

  useEffect(() => {
    setAvailableDatasets(availableDatasets ?? []);
  }, [availableDatasets, setAvailableDatasets]);

  // Every dataset already attached to the workflow auto-appears as a Source node (PLAN §3.1) —
  // the primary activeDataset gets attached on open so there's no manual "add dataset" step
  // required to get started.
  useEffect(() => {
    if (activeDataset && !attachedDatasetIds.includes(activeDataset.id)) {
      attachDataset(activeDataset.id, activeDataset.name);
    }
  }, [activeDataset, attachedDatasetIds, attachDataset]);

  // Defensive cleanup: collapses any duplicate/orphaned Source nodes back to exactly one per
  // attached dataset, and drops Source nodes for datasets Data Hub no longer has — see
  // reconcileSourceNodes' own comment for when this can otherwise happen. Re-runs on
  // availableDatasets too (not just attachedDatasetIds) since a dataset getting deleted in Data
  // Hub changes the former, not the latter.
  useEffect(() => {
    reconcileSourceNodes();
  }, [attachedDatasetIds, availableDatasets, reconcileSourceNodes]);

  // A dataset this panel just saved joins the canvas as a Source once the library has listed it. Attaching it sooner would have the clean-up above drop it again, since
  // it only keeps Source nodes for datasets the list has.
  useEffect(() => {
    if (
      !attachWhenListed ||
      !availableDatasets?.some((s) => s.id === attachWhenListed.id)
    )
      return;
    attachDataset(attachWhenListed.id, attachWhenListed.name);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAttachWhenListed(null);
  }, [attachWhenListed, availableDatasets, attachDataset]);

  const displayNodeId = useMemo(
    () => resolveDisplayNodeId(graph, selectedNodeId, nodeResults),
    [graph, selectedNodeId, nodeResults],
  );
  const displayResult = displayNodeId ? nodeResults[displayNodeId] : undefined;

  // Union of every attached Source node's resolved columns — populated by
  // useAttachedDatasetsBridge as soon as a dataset is attached, no Run required. Powers the
  // Target picker below without needing the user to run the graph first.
  const availableColumns = useMemo(() => {
    const names = new Set<string>();
    for (const datasetId of attachedDatasetIds) {
      const result = nodeResults[`source-${datasetId}`];
      if (result?.status === "ok")
        result.df.columns.forEach((c) => names.add(c.name));
    }
    return Array.from(names);
  }, [attachedDatasetIds, nodeResults]);

  const targetColumns = useMemo(
    () => graph?.targetColumns ?? [],
    [graph?.targetColumns],
  );
  const toggleTargetColumn = useCallback(
    (column: string) => {
      const next = targetColumns.includes(column)
        ? targetColumns.filter((c) => c !== column)
        : [...targetColumns, column];
      setTargetColumns(next);
    },
    [targetColumns, setTargetColumns],
  );

  const writeRemotePythonFiles = useCallback(() => {
    if (!graph) return null;
    const generated = generatePrepFlowPython(
      graph.nodes,
      graph.edges,
      nodeResults,
      graph.targetColumns,
    );
    applyFileChanges({
      [generated.filename]: generated.code,
      [generated.requirementsFilename]: generated.requirements,
    });
    // Applying changes can also mirror them to a user-opened folder. Let the editor commit its
    // state before asking it to reveal the new file.
    window.setTimeout(() => openWorkspaceFile(generated.filename), 100);
    return generated;
  }, [graph, nodeResults]);

  const handleGeneratePython = useCallback(() => {
    const generated = writeRemotePythonFiles();
    if (!generated) return;
    if (generated.unsupportedTransformIds.length > 0) {
      appendLog(
        `Generated Python, but these browser-file transforms cannot run remotely: ${generated.unsupportedTransformIds.join(", ")}.`,
      );
    } else {
      appendLog(
        `Generated ${generated.filename} and ${generated.requirementsFilename}.`,
      );
    }
  }, [appendLog, writeRemotePythonFiles]);

  const runRemoteGraph = useCallback(async () => {
    if (!graph) return;
    const runProjectId = getActiveProjectId();
    const generated = generatePrepFlowPython(
      graph.nodes,
      graph.edges,
      nodeResults,
      graph.targetColumns,
    );
    if (generated.unsupportedTransformIds.length > 0) {
      throw new Error(
        `These steps read browser-only media files and must use Browser runtime: ${generated.unsupportedTransformIds.join(", ")}.`,
      );
    }
    appendLog(
      "Sending native pandas/scikit-learn PrepFlow code to the attached kernel…",
    );
    await new Promise<void>((resolve, reject) => {
      let output = "";
      let error = "";
      executeRemote(
        `${generated.executionPreamble}\n${generated.code}`,
        {
          onOutput(text) {
            output += text;
          },
          onError(text) {
            error += `${text}\n`;
          },
          onDone() {
            if (getActiveProjectId() !== runProjectId || usePrepFlowStore.getState().graph?.id !== graph.id) { resolve(); return; }
            if (error.trim()) {
              reject(new Error(error.trim()));
              return;
            }
            const markerIndex = output.lastIndexOf(
              PREPFLOW_REMOTE_RESULT_MARKER,
            );
            if (markerIndex < 0) {
              reject(
                new Error(
                  "The remote kernel finished without returning PrepFlow results.",
                ),
              );
              return;
            }
            try {
              const humanOutput = output.slice(0, markerIndex).trim();
              if (humanOutput)
                humanOutput.split("\n").filter(Boolean).forEach(appendLog);
              const encoded = output
                .slice(markerIndex + PREPFLOW_REMOTE_RESULT_MARKER.length)
                .trim()
                .split(/\s/)[0];
              const bytes = Uint8Array.from(atob(encoded), (character) =>
                character.charCodeAt(0),
              );
              const payload = JSON.parse(
                new TextDecoder().decode(bytes),
              ) as Record<string, { records?: unknown; log?: unknown }>;
              for (const [nodeId, value] of Object.entries(payload)) {
                if (!Array.isArray(value.records)) continue;
                setNodeResult(nodeId, {
                  status: "ok",
                  df: dfFromRecords(value.records as Record<string, unknown>[]),
                  log: Array.isArray(value.log) ? value.log.map(String) : [],
                });
                updateNodeData(nodeId, {
                  status: "executed",
                  errorMessage: undefined,
                });
              }
              resolve();
            } catch (reason) {
              reject(
                reason instanceof Error
                  ? reason
                  : new Error("Could not decode remote PrepFlow results."),
              );
            }
          },
        },
        600_000,
      );
    });
  }, [
    appendLog,
    executeRemote,
    graph,
    nodeResults,
    setNodeResult,
    updateNodeData,
  ]);

  const handleSave = () => {
    if (!graph) return;

    // Computed unconditionally, outside the try/catch below: serializeGraph is a pure mapper over
    // already-valid in-memory nodes/edges and cannot fail the way flattenGraphToPipeline can (it
    // hard-throws for any multi-input/join/union node — see flatten.ts). Persisting this is what
    // lets a Pipelines "prepFlow.runGraph" adapter run this graph headlessly later, even for a
    // multi-source graph the legacy flatten path below can never produce a linear artifact for.
    const sourceNodes = graph.nodes.filter(isSourceNode);
    const serializedGraph = {
      ...serializeGraph(graph.nodes, graph.edges),
      outputNodeId: displayNodeId ?? undefined,
      targetColumns,
      primarySourceDatasetId:
        sourceNodes.length === 1 ? sourceNodes[0].data.datasetId : undefined,
    };

    let artifact: ReturnType<typeof serializePrepFlow> | undefined;
    let legacyInputDatasetId: string | undefined;
    try {
      if (!displayNodeId || displayResult?.status !== "ok")
        throw new Error(
          "Run the flow to create a fitted Model Builder artifact; the workflow itself is saved.",
        );
      const { pipeline, inputDatasetId, inputDatasetName } =
        flattenGraphToPipeline(graph, displayNodeId, graph.name);
      legacyInputDatasetId = inputDatasetId;
      const inputResult = nodeResults[`source-${inputDatasetId}`];
      const inputDf =
        inputResult?.status === "ok" ? inputResult.df : displayResult.df;
      const inputSchema = dataFrameToSchema(
        inputDf,
        inputDatasetId,
        inputDatasetName,
      );
      const outputSchema = dataFrameToSchema(
        displayResult.df,
        inputDatasetId,
        `${inputDatasetName} output`,
      );
      artifact = serializePrepFlow(
        pipeline,
        inputSchema,
        outputSchema,
        inputDf.rowCount,
        inputDatasetId,
        inputDatasetName,
      );
    } catch (err) {
      // Multi-input (join/union) graphs can't flatten to the legacy linear format — no longer
      // fatal to Save: serializedGraph above already lets this workflow run headlessly from
      // Pipelines even without it, so only the legacy artifact (and Model Builder's inference-
      // replay path, which consumes it) is skipped, not the whole save.
      console.warn(
        "PrepFlow Save: legacy flatten skipped:",
        err instanceof Error ? err.message : err,
      );
    }

    const asset = upsertAsset({
      id: graph.id,
      type: "prepFlow",
      name: graph.name,
      status: graph.nodes.some(
        (node) =>
          node.data.kind === "step" && node.data.status === "not_configured",
      )
        ? "draft"
        : "ready",
      module: "prepFlow",
      inputs: legacyInputDatasetId
        ? [legacyInputDatasetId]
        : attachedDatasetIds,
      // upsertAsset shallow-merges metadata into the existing asset, so a re-save whose graph no
      // longer flattens must clear a previously saved artifact explicitly — omitting the key would
      // leave the old one sitting next to a graph it no longer describes.
      metadata: artifact
        ? { artifact, graph: serializedGraph, editorGraph: serializedGraph }
        : { artifact: undefined, graph: serializedGraph, editorGraph: serializedGraph },
    });
    if (asset) {
      setActiveAsset("prepFlowId", asset.id);
      markDependentsStale(asset.id);
    }
    if (artifact) onSave?.(artifact);
  };

  // Saving always runs the whole graph fresh first (so a result is never from before the last settings change), shows the result in the preview like any run, and only then asks where it goes. Cancelling
  // that question, or the graph failing to run, leaves nothing saved or changed. The result is saved as the next version of the dataset it was made from, or as a new dataset: see saveFlowResult.ts.
  const handleRunFlow = async (): Promise<boolean> => {
    if (!graph || materializing || runStatus === "running") return false;
    const incomplete = (availableDatasets ?? []).filter(
      (source) =>
        attachedDatasetIds.includes(source.id) &&
        source.queryBacked &&
        source.access !== "cursor",
    );
    if (incomplete.length) {
      appendLog(
        "Import a complete snapshot in Data Hub before running a flow with live database inputs.",
      );
      setShowLog(true);
      return false;
    }
    const unconfigured = graph.nodes.find(
      (n) =>
        n.data.kind === "step" &&
        n.data.enabled &&
        n.data.status === "not_configured",
    );
    if (unconfigured) {
      setConfigNodeId(unconfigured.id);
      return false;
    }
    const runProject = getActiveProjectId();
    const isCurrentRun = () => getActiveProjectId() === runProject && usePrepFlowStore.getState().graph?.id === graph.id;
    setRunStatus("running");
    clearLog();
    try {
      if (attachedDatasetIds.length === 0) throw new Error("Attach a dataset in the left panel before running this workflow.");
      for (const id of attachedDatasetIds) {
        const source = availableDatasets?.find((item) => item.id === id);
        if (!source) throw new Error(`Input dataset "${id}" is missing. Restore it in Data Hub; your workflow is preserved.`);
        await assertDataSourceAvailable(source);
        if (usePrepFlowStore.getState().nodeResults[`source-${id}`]?.status !== "ok") throw new Error(`Input dataset "${source.name}" is not ready. Refresh its Source node before running.`);
      }
      if (!isCurrentRun()) return false;
      if (runtimeTarget === "remote") {
        await runRemoteGraph();
      } else {
        await runGraph(
          graph.nodes,
          graph.edges,
          nodeResults,
          {
            onNodeResult: (nodeId, result) => { if (isCurrentRun()) setNodeResult(nodeId, result); },
            onNodeStart: (nodeId) => {
              if (!isCurrentRun()) throw new Error("The project changed during the run.");
              usePrepFlowStore.getState().setRunningNodeId(nodeId);
            },
            onNodeStatus: (nodeId, status, errorMessage) => {
              if (isCurrentRun()) updateNodeData(nodeId, { status, errorMessage });
            },
          },
          graph.targetColumns,
          { ready: true, runTransformStep },
        );
      }
      if (!isCurrentRun()) return false;
      const failed = graph.nodes.find(
        (n) =>
          n.data.kind === "step" &&
          usePrepFlowStore.getState().nodeResults[n.id]?.status === "error",
      );
      if (failed) {
        appendLog(
          "A step needs attention. Open its settings to review the error.",
        );
        setRunStatus("error");
        usePrepFlowStore.getState().setRunningNodeId(null);
        setConfigNodeId(failed.id);
        return false;
      }
      appendLog("Flow run complete.");
      usePrepFlowStore.getState().setRunningNodeId(null);
      setRunStatus("done");
    } catch (e) {
      if (!isCurrentRun()) return false;
      appendLog(`Error: ${String(e)}`);
      usePrepFlowStore.getState().setRunningNodeId(null);
      if (getActiveProjectId() === runProject) setRunStatus("error");
      return false;
    }

    return true;
  };

  const handleSaveResult = async () => {
    if (!graph || materializing || runStatus === "running") return;
    const selected = selectedNodeId
      ? graph.nodes.find((n) => n.id === selectedNodeId)
      : undefined;
    if (
      selected?.data.kind === "step" &&
      nodeResults[selected.id]?.status !== "ok"
    ) {
      appendLog("Run this step before saving its result.");
      setShowLog(true);
      return;
    }

    // Read the just-written store state directly rather than the pre-run `nodeResults`/
    // `displayNodeId` closure above, which still reflect the graph as it was before this run.
    const freshResults = usePrepFlowStore.getState().nodeResults;
    const targetNodeId = resolveDisplayNodeId(
      graph,
      selectedNodeId,
      freshResults,
    );
    const freshResult = targetNodeId ? freshResults[targetNodeId] : undefined;
    if (!targetNodeId || freshResult?.status !== "ok") {
      appendLog(
        "Nothing to save, select a node with a successful result first.",
      );
      return;
    }

    // The name the canvas shows for the step (StepNode).
    const stepName = (transformId: string) => {
      const transform = getTransform(transformId);
      return transform ? presentationFor(transform).name : transformId;
    };
    const nameOf = (node: (typeof graph.nodes)[number]) =>
      node.data.kind === "step"
        ? (node.data.label ?? stepName(node.data.transformId))
        : node.data.kind === "source"
          ? node.data.datasetName
          : "Result";
    const node = graph.nodes.find((n) => n.id === targetNodeId);
    const feeding = sourceDatasetIdsFeeding(
      graph.nodes,
      graph.edges,
      targetNodeId,
    );
    const datasetState = useDatasetStore.getState();
    const readVersionIds: Record<string, string | undefined> = {};
    const readVersionNumbers: Record<string, number | undefined> = {};
    for (const id of feeding) {
      const read = freshResults[`source-${id}`];
      if (read?.status === "ok" && read.version) {
        readVersionIds[id] = read.version.id;
        readVersionNumbers[id] = read.version.number;
      }
    }
    const plan = planFlowSave({
      feeding,
      sources: availableDatasets ?? [],
      datasets: datasetState.datasets,
      versions: datasetState.versions,
      readVersionIds,
      readVersionNumbers,
    });
    // The history names say what each step did and to which columns, in the words the Transform window uses.
    const stepNames = stepNamesLeadingTo(
      graph.nodes,
      graph.edges,
      targetNodeId,
      (n) =>
        n.data.kind === "step"
          ? stepTitle(n.data, stepName(n.data.transformId))
          : nameOf(n),
    );
    const baseName = plan.sources[0]
      ? `${plan.sources[0].name.replace(/\.[^.]+$/, "")} (prepared)`
      : "prepflow_output";
    const note = `PrepFlow: ${stepNames.join(" → ")}`;
    setSaveError(null);
    setPendingSave({
      nodeName: node ? nameOf(node) : "Result",
      df: freshResult.df,
      engineSql: freshResult.engine?.sql,
      plan,
      defaultName: nextVersionedName(
        baseName,
        (availableDatasets ?? []).map((s) => s.name),
      ),
      defaultLabel:
        stepNames.length > 0
          ? note.length > 110
            ? `${note.slice(0, 109)}…`
            : note
          : "PrepFlow",
    });
  };

  const confirmSave = async (choice: SaveChoice) => {
    if (!pendingSave || !graph) return;
    const projectId = getActiveProjectId();
    if (!projectId) {
      setSaveError("Open a project first.");
      return;
    }
    setMaterializing(true);
    setSaveError(null);
    appendLog(
      choice.target.kind === "version"
        ? "Saving the result as a new version…"
        : `Saving "${choice.target.name}"…`,
    );
    try {
      const saved = await saveFlowResult({
        projectId,
        df: pendingSave.df,
        target: choice.target,
        inputs: pendingSave.plan.sources.map((s) => ({
          datasetId: s.datasetId,
          versionId: s.versionId,
        })),
        targetColumns: graph.targetColumns,
        label: choice.label || undefined,
        engineSql: pendingSave.engineSql,
      }, pendingSave.engineSql ? await prepFlowEngine() : undefined);
      // A new dataset reaches this panel's list a moment later, when the library re-reads the project; it is added to the canvas then (see the effect above).
      if (saved.created)
        setAttachWhenListed({ id: saved.datasetId, name: saved.datasetName });
      const shape = `${saved.rowCount.toLocaleString()} rows × ${saved.columnCount} columns, ${formatBytes(saved.bytes)}`;
      const headline = saved.created
        ? `Saved the new dataset “${saved.datasetName}”`
        : `Saved as v${saved.versionNumber} of “${saved.datasetName}”`;
      appendLog(`${headline}: ${shape}.`);
      toast.success(headline, { description: shape });
      setPendingSave(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendLog(`Error saving: ${message}`);
      setSaveError(message);
    } finally {
      setMaterializing(false);
    }
  };


  // The header: one row that never wraps. PrepFlow's name and what it is working on at the left, its actions at the right with
  // Run flow last; when the row is narrow the actions give way to their icons and then to the "More" menu (shell/PriorityBar).
  const busy = runStatus === "running" || materializing;
  const canRun = !!graph && !busy && !(runtimeTarget === "remote" && remoteStatus !== "ready");
  const canSaveResult = !!graph && displayResult?.status === "ok" && !busy;
  const pipelineProjectId = getActiveProjectId();
  const targetLabel =
    targetColumns.length === 0
      ? "Target"
      : targetColumns.length === 1
        ? `Target: ${targetColumns[0]}`
        : `Targets: ${targetColumns.length}`;
  const headerItems: BarItem[] = [
    {
      id: "identity",
      priority: 95,
      shrink: true,
      render: () => (
        <div className="flex min-w-[5.5rem] flex-col justify-center leading-none">
          <span className="font-display text-[14px] font-semibold tracking-tight text-foreground">PrepFlow</span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
            {busy && <Loader2 aria-hidden className="h-3 w-3 shrink-0 animate-spin" />}
            <span className="truncate">
              {runStatus === "running" ? "Running the flow…" : materializing ? "Saving the result…" : (activeDataset?.name ?? "No dataset yet")}
            </span>
          </span>
        </div>
      ),
    },
    { id: "spacer", priority: 0, spacer: true, render: () => null },
    {
      id: "runtime",
      priority: 75,
      compact: true,
      render: (mode: BarMode) => (
        <Select value={runtimeTarget} onValueChange={(value) => setRuntimePreference(value as "browser" | "remote")}>
          <SelectTrigger
            aria-label="PrepFlow execution runtime"
            title={runtimeTarget === "remote" ? "Runs on the attached Jupyter kernel, in Python" : "Runs in this browser, in JavaScript"}
            className={`h-8 gap-2 rounded-[9px] border-border bg-foreground/[0.03] px-2.5 text-[12px] font-medium ${mode === "full" ? "w-[11.25rem]" : "w-auto"}`}
          >
            {mode === "full" ? (
              <SelectValue />
            ) : runtimeTarget === "remote" ? (
              <Terminal aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <Globe aria-hidden className="h-3.5 w-3.5" />
            )}
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="browser">Browser · JavaScript</SelectItem>
            <SelectItem value="remote" disabled={!remoteAttached}>
              {remoteAttached ? "Jupyter · Python" : "Jupyter · connect first"}
            </SelectItem>
          </SelectContent>
        </Select>
      ),
    },
    ...(runtimeTarget === "remote"
      ? [
          {
            id: "python",
            priority: 35,
            compact: true,
            menu: { label: "Python code", icon: <Terminal />, onSelect: () => void handleGeneratePython(), disabled: !graph || remoteStatus === "running", detail: "pandas and scikit-learn, with requirements" },
            render: (mode: BarMode) => (
              <HubButton aria-label="Python code" onClick={handleGeneratePython} disabled={!graph || remoteStatus === "running"} title="Generate inspectable pandas/scikit-learn code and its requirements file">
                <Terminal aria-hidden className="h-3 w-3" />
                {mode === "full" && <span>Python</span>}
              </HubButton>
            ),
          },
        ]
      : []),
    {
      id: "undo",
      priority: 45,
      menu: { label: "Undo", icon: <Undo2 />, onSelect: undoGraph, disabled: graphPast.length === 0 },
      render: () => (
        <HubButton aria-label="Undo" title="Undo" onClick={undoGraph} disabled={graphPast.length === 0} className="px-2">
          <Undo2 aria-hidden className="h-3.5 w-3.5" />
        </HubButton>
      ),
    },
    {
      id: "redo",
      priority: 44,
      menu: { label: "Redo", icon: <Redo2 />, onSelect: redoGraph, disabled: graphFuture.length === 0 },
      render: () => (
        <HubButton aria-label="Redo" title="Redo" onClick={redoGraph} disabled={graphFuture.length === 0} className="px-2">
          <Redo2 aria-hidden className="h-3.5 w-3.5" />
        </HubButton>
      ),
    },
    {
      id: "target",
      priority: 60,
      compact: true,
      render: (mode: BarMode) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <HubButton
              aria-label={targetLabel}
              title="Mark the prediction target column(s), feeds stratified split, SMOTE, target encoding, and Model Builder's Output node(s)"
            >
              <Crosshair aria-hidden className="h-3 w-3" />
              {mode === "full" ? (
                <span className="max-w-[10rem] truncate">{targetLabel}</span>
              ) : (
                targetColumns.length > 0 && <span className="font-mono text-[10.5px] text-muted-foreground">{targetColumns.length}</span>
              )}
            </HubButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
            <DropdownMenuLabel>Prediction target column(s)</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {availableColumns.length === 0 ? (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">No columns resolved yet, attach or run a dataset first.</div>
            ) : (
              availableColumns.map((column) => (
                <DropdownMenuCheckboxItem
                  key={column}
                  checked={targetColumns.includes(column)}
                  onCheckedChange={() => toggleTargetColumn(column)}
                  onSelect={(e) => e.preventDefault()}
                >
                  {column}
                </DropdownMenuCheckboxItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
    {
      id: "save-workflow",
      priority: 55,
      compact: true,
      menu: { label: "Save workflow", icon: <Save />, onSelect: () => void handleSave(), disabled: !graph, detail: "A preprocessing artifact for Model Builder" },
      render: (mode: BarMode) => (
        <HubButton aria-label="Save workflow" onClick={handleSave} disabled={!graph} title="Save the active chain as a Model Builder-compatible preprocessing artifact">
          <Save aria-hidden className="h-3 w-3" />
          {mode === "full" && <span>Save workflow</span>}
        </HubButton>
      ),
    },
    ...(pipelineProjectId && graph
      ? [
          {
            id: "pipeline",
            priority: 40,
            compact: true,
            render: (mode: BarMode) => (
              <AddToPipelineMenu
                projectId={pipelineProjectId}
                what="this workflow"
                label={mode === "full" ? "Add to pipeline" : undefined}
                suggestedName={suggestedPipelineName(graph.name)}
                unavailable="Save the workflow first, then add it."
                step={() => stepForAsset(pipelineProjectId, "prepFlow", graph.id)}
                className={HEADER_POPOVER_BUTTON}
              />
            ),
          },
        ]
      : []),
    {
      id: "log",
      priority: 50,
      compact: true,
      menu: { label: showLog ? "Hide the log" : "Show the log", icon: <Terminal />, onSelect: () => setShowLog((v) => !v), detail: runLog.length > 0 ? `${runLog.length} lines` : undefined },
      render: (mode: BarMode) => (
        <HubButton aria-label="Log" aria-pressed={showLog} onClick={() => setShowLog((v) => !v)} className={showLog ? "bg-foreground/[0.1]" : undefined} title="What the last run and save did">
          <Terminal aria-hidden className="h-3 w-3" />
          {mode === "full" && <span>Log</span>}
          {runLog.length > 0 && <span className="rounded bg-foreground/[0.08] px-1 font-mono text-[10px] font-medium text-muted-foreground">{runLog.length}</span>}
        </HubButton>
      ),
    },
    {
      id: "save-result",
      priority: 70,
      compact: true,
      menu: { label: "Save result", icon: <HardDriveDownload />, onSelect: () => void handleSaveResult(), disabled: !canSaveResult, detail: "As a dataset or a new version" },
      render: (mode: BarMode) => (
        <HubButton
          aria-label="Save result"
          onClick={handleSaveResult}
          disabled={!canSaveResult}
          title={
            runtimeTarget === "remote"
              ? "Save the current successful result as a dataset or a new version"
              : "Save the current successful result as a new dataset version or a new dataset"
          }
        >
          {materializing ? <Loader2 aria-hidden className="h-3 w-3 animate-spin" /> : <HardDriveDownload aria-hidden className="h-3 w-3" />}
          {mode === "full" && <span>{materializing ? "Saving…" : "Save result"}</span>}
        </HubButton>
      ),
    },
    {
      id: "run",
      priority: 100,
      render: () => (
        <HubButton variant="gradient" onClick={() => void handleRunFlow()} disabled={!canRun} busy={runStatus === "running"} title="Run every step of the flow on the active dataset">
          {runStatus !== "running" && <Play aria-hidden className="h-3 w-3" />}
          {runStatus === "running" ? "Running…" : "Run flow"}
        </HubButton>
      ),
    },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden bg-studio-bg">
      <header className="flex h-[52px] shrink-0 items-center border-b border-studio-border bg-studio-panel px-4">
        <PriorityBar items={headerItems} gap={6} moreBefore="run" moreLabel="More PrepFlow actions" />
      </header>

      {activeDataset?.queryBacked && (
        <div className="mx-3 mt-2 flex items-center gap-1.5 rounded border border-dashed border-studio-border px-2 py-1 text-xs text-muted-foreground">
          <Database className="h-3 w-3" />
          This live database input is incomplete. Import a complete snapshot in
          Data Hub for exact statistics and full-flow processing.
        </div>
      )}

      <div ref={bodyRef} className="relative flex min-h-0 flex-1 overflow-hidden">
      <ResizablePanelGroup
        direction="horizontal"
        className="min-h-0 flex-1 overflow-hidden"
      >
        {railDocked && (
          <>
            <ResizablePanel
              id="dataset-browser"
              order={1}
              defaultSize={share(RAIL_WIDTH, 12, 30)}
              minSize={share(200, 8, 30)}
              maxSize={30}
            >
              <DatasetBrowserPanel
                activeDataset={activeDataset}
                onOpenDataHub={onOpenDataHub}
                onConfigure={setConfigNodeId}
              />
            </ResizablePanel>
            <ResizableHandle withHandle />
          </>
        )}

        <ResizablePanel id="prepflow-center" order={2} minSize={30}>
          <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex flex-shrink-0 items-center justify-between border-b border-studio-border bg-studio-panel px-3 py-1.5">
              <span className="flex items-center gap-2">
                {!railDocked && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRailOpen((open) => !open)}
                    aria-expanded={railOpen}
                    className="h-8 gap-2 text-[13px]"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                    Datasets
                  </Button>
                )}
                <span className="text-[13px] font-medium text-muted-foreground">
                  Workflow
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowOutline((value) => !value)}
                aria-expanded={showOutline}
                className="h-8 gap-2 text-[13px]"
              >
                {showOutline ? (
                  <PanelRightClose className="h-4 w-4" />
                ) : (
                  <PanelRightOpen className="h-4 w-4" />
                )}
                Applied steps
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              <PrepFlowCanvas onOpenNodeConfig={setConfigNodeId} />
            </div>

            {showLog && (
              <div className="h-32 flex-shrink-0 overflow-auto border-t border-studio-border bg-studio-bg p-2">
                {runLog.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No messages yet. Choose Run flow to execute your steps.
                  </p>
                ) : (
                  <div className="space-y-0.5 font-mono text-xs">
                    {runLog.map((line, i) => (
                      <p
                        key={i}
                        className={
                          line.startsWith("Error") ? "text-red-600" : ""
                        }
                      >
                        {line}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </ResizablePanel>

        {showOutline && outlineDocked && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel
              id="outline"
              order={3}
              defaultSize={share(OUTLINE_WIDTH, 14, 34)}
              minSize={share(220, 10, 34)}
              maxSize={34}
            >
              <OutlinePanel onOpenNodeConfig={setConfigNodeId} />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      {/* Without room beside the canvas, the rail and the outline open over it, the canvas still in view at the side. */}
      {!railDocked && railOpen && (
        <div className="absolute inset-y-0 left-0 z-30 flex w-[min(260px,calc(100%-2.5rem))] flex-col border-r border-border bg-background shadow-[12px_0_32px_-12px_rgba(0,0,0,0.45)]">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-studio-border px-3">
            <span className="text-[12px] font-medium text-muted-foreground">Datasets and steps</span>
            <button type="button" aria-label="Close" onClick={() => setRailOpen(false)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground">
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <DatasetBrowserPanel
              activeDataset={activeDataset}
              onOpenDataHub={onOpenDataHub}
              onConfigure={setConfigNodeId}
            />
          </div>
        </div>
      )}
      {showOutline && !outlineDocked && (
        <div className="absolute inset-y-0 right-0 z-30 flex w-[min(300px,calc(100%-2.5rem))] flex-col border-l border-border bg-background shadow-[-12px_0_32px_-12px_rgba(0,0,0,0.45)]">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-studio-border px-3">
            <span className="text-[12px] font-medium text-muted-foreground">Applied steps</span>
            <button type="button" aria-label="Close applied steps" onClick={() => setShowOutline(false)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground">
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <OutlinePanel onOpenNodeConfig={setConfigNodeId} />
          </div>
        </div>
      )}
      </div>

      <NodeConfigPanel
        nodeId={configNodeId}
        onClose={closeConfigPanel}
        onOpenDataHub={onOpenDataHub}
      />
      <SaveResultDialog
        open={pendingSave !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSave(null);
        }}
        nodeName={pendingSave?.nodeName ?? ""}
        rows={pendingSave?.df.rowCount ?? 0}
        columns={pendingSave?.df.columns.length ?? 0}
        plan={pendingSave?.plan ?? { sources: [], defaultKind: "dataset" }}
        defaultName={pendingSave?.defaultName ?? ""}
        defaultLabel={pendingSave?.defaultLabel ?? ""}
        existingNames={(availableDatasets ?? []).map((s) => s.name)}
        saving={materializing}
        error={saveError}
        onSave={(choice) => void confirmSave(choice)}
      />
      <StatusBar />
    </div>
  );
}
