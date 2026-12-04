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
import { Badge } from "../../ui/badge";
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
  Loader2,
  Save,
  HardDriveDownload,
  Undo2,
  Redo2,
  Terminal,
  Crosshair,
  Play,
  PanelRightClose,
  PanelRightOpen,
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
  // `materializing` is true while a result is being written to Data Hub (the dialog's Save button waits on it).
  const [materializing, setMaterializing] = useState(false);
  const [pendingSave, setPendingSave] = useState<{
    nodeName: string;
    df: DataFrame;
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

    // The name the canvas shows for the step (StepNode), not the transform's technical one.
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
    const stepNames = stepNamesLeadingTo(
      graph.nodes,
      graph.edges,
      targetNodeId,
      nameOf,
    );
    const baseName = plan.sources[0]
      ? `${plan.sources[0].name.replace(/\.[^.]+$/, "")} (prepared)`
      : "prepflow_output";
    const note = `PrepFlow: ${stepNames.join(" → ")}`;
    setSaveError(null);
    setPendingSave({
      nodeName: node ? nameOf(node) : "Result",
      df: freshResult.df,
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
      });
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


  return (
    <div className="flex h-full flex-col overflow-hidden bg-studio-bg">
      <div className="flex flex-wrap items-center gap-2 border-b border-studio-border bg-studio-panel px-3 py-2">
        <span className="text-sm font-semibold">PrepFlow</span>
        {runStatus === "running" && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            Running
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Select
            value={runtimeTarget}
            onValueChange={(value) =>
              setRuntimePreference(value as "browser" | "remote")
            }
          >
            <SelectTrigger
              className="h-7 w-[174px] text-xs"
              aria-label="PrepFlow execution runtime"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="browser">Browser · JavaScript</SelectItem>
              <SelectItem value="remote" disabled={!remoteAttached}>
                {remoteAttached
                  ? "Jupyter · Python"
                  : "Jupyter · connect first"}
              </SelectItem>
            </SelectContent>
          </Select>
          {runtimeTarget === "remote" && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleGeneratePython}
              disabled={!graph || remoteStatus === "running"}
              className="gap-1.5"
              title="Generate inspectable pandas/scikit-learn code and its requirements file"
            >
              <Terminal className="h-3.5 w-3.5" />
              Python
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={undoGraph}
            disabled={graphPast.length === 0}
            className="h-7 w-7 p-0"
            title="Undo"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={redoGraph}
            disabled={graphFuture.length === 0}
            className="h-7 w-7 p-0"
            title="Redo"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                title="Mark the prediction target column(s), feeds stratified split, SMOTE, target encoding, and Model Builder's Output node(s)"
              >
                <Crosshair className="w-3.5 h-3.5" />
                {targetColumns.length === 0
                  ? "Target"
                  : targetColumns.length === 1
                    ? `Target: ${targetColumns[0]}`
                    : `Targets: ${targetColumns.length}`}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-72 overflow-y-auto"
            >
              <DropdownMenuLabel>Prediction target column(s)</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {availableColumns.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  No columns resolved yet, attach or run a dataset first.
                </div>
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
          <Button
            size="sm"
            variant="outline"
            onClick={handleSave}
            disabled={!graph}
            className="gap-1.5"
            title="Save the active chain as a Model Builder-compatible preprocessing artifact"
          >
            <Save className="w-3.5 h-3.5" />
            Save workflow
          </Button>
          {getActiveProjectId() && graph && (
            <AddToPipelineMenu
              projectId={getActiveProjectId()!}
              what="this workflow"
              label="Add to pipeline"
              suggestedName={suggestedPipelineName(graph.name)}
              unavailable="Save the workflow first, then add it."
              step={() =>
                stepForAsset(getActiveProjectId()!, "prepFlow", graph.id)
              }
            />
          )}
          <Button
            size="sm"
            onClick={() => void handleRunFlow()}
            disabled={
              !graph ||
              runStatus === "running" ||
              materializing ||
              (runtimeTarget === "remote" && remoteStatus !== "ready")
            }
            className="gap-1.5"
          >
            <Play className="h-3.5 w-3.5" />
            {runStatus === "running" ? "Running…" : "Run flow"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleSaveResult}
            disabled={
              !graph ||
              displayResult?.status !== "ok" ||
              runStatus === "running" ||
              materializing
            }
            className="gap-1.5"
            title={
              runtimeTarget === "remote"
                ? "Save the current successful result as a dataset or a new version"
                : "Save the current successful result as a new dataset version or a new dataset"
            }
          >
            {runStatus === "running" || materializing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <HardDriveDownload className="w-3.5 h-3.5" />
            )}
            {runStatus === "running"
              ? "Running…"
              : materializing
                ? "Saving…"
                : "Save result"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setShowLog((v) => !v)}
            className={`gap-1.5 ${showLog ? "bg-muted" : ""}`}
          >
            <Terminal className="w-3.5 h-3.5" />
            Log
            {runLog.length > 0 && (
              <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                {runLog.length}
              </Badge>
            )}
          </Button>
        </div>
      </div>

      {activeDataset?.queryBacked && (
        <div className="mx-3 mt-2 flex items-center gap-1.5 rounded border border-dashed border-studio-border px-2 py-1 text-xs text-muted-foreground">
          <Database className="h-3 w-3" />
          This live database input is incomplete. Import a complete snapshot in
          Data Hub for exact statistics and full-flow processing.
        </div>
      )}

      <ResizablePanelGroup
        direction="horizontal"
        className="min-h-0 flex-1 overflow-hidden"
      >
        <ResizablePanel
          id="dataset-browser"
          order={1}
          defaultSize={18}
          minSize={12}
          maxSize={30}
        >
          <DatasetBrowserPanel
            activeDataset={activeDataset}
            onOpenDataHub={onOpenDataHub}
            onConfigure={setConfigNodeId}
          />
        </ResizablePanel>
        <ResizableHandle withHandle />

        <ResizablePanel id="prepflow-center" order={2} minSize={30}>
          <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex flex-shrink-0 items-center justify-between border-b border-studio-border bg-studio-panel px-3 py-1.5">
              <span className="text-[13px] font-medium text-muted-foreground">
                Workflow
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

        {showOutline && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel
              id="outline"
              order={3}
              defaultSize={20}
              minSize={14}
              maxSize={34}
            >
              <OutlinePanel onOpenNodeConfig={setConfigNodeId} />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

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
