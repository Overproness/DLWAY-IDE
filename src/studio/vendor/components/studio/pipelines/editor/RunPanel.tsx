"use client";
import { useEffect, useMemo, useState } from "react";
import type { Edge, Node } from "@xyflow/react";
import { ChevronDown, ChevronRight, Play, Square } from "lucide-react";
import { Callout, Dot, HubButton, hubSelectClass, Panel, SectionLabel } from "@/components/studio/datahub/ui/hub";
import { getOperationAdapter } from "@/lib/pipelines/adapters/registry";
import { validatePipelineGraph } from "@/lib/pipelines/graph/validate";
import { publishRevision } from "@/lib/pipelines/definitions/revisionStore";
import { queryRunsByProject } from "@/lib/pipelines/runs/store";
import { awaitRunTerminal, cancelRun, startRun } from "@/lib/pipelines/runtime/coordinator";
import { runSweep, type SweepAxis, type SweepOutcome, type SweepRunResult } from "@/lib/pipelines/runtime/sweep";
import { normalizeParameters, resolveRunParameters, validateParameterDefinitions } from "@/lib/pipelines/parameters";
import type { PipelineParameter, PipelineRun, PipelineRunStatus, ValidateIssue } from "@/lib/pipelines/types";
import { toPipelineGraph, type OperationNodeData } from "./graphMapping";
import { humanizeNodeIds, nodeDisplayNames } from "./nodeSummary";
import { findUnresolved, type Unresolved } from "@/lib/pipelines/assets/references";
import { CompareRunsDialog } from "./CompareRunsDialog";
import { CompareModelsDialog } from "@/components/studio/ml/CompareModelsDialog";
import { MissingAssetsSection } from "./MissingAssetsSection";
import { ParametersDialog } from "./ParametersDialog";
import { ParametersSection } from "./ParametersSection";
import { RunDetails, type RerunMode } from "./RunDetails";
import { RunEstimateSection } from "./RunEstimateSection";
import { ScheduleSection } from "./ScheduleSection";
import { SweepDialog } from "./SweepDialog";

const STATUS_TONE: Record<PipelineRunStatus, "accent" | "neutral" | "success" | "warn" | "danger"> = {
  queued: "neutral",
  validating: "neutral",
  running: "accent",
  cancelling: "warn",
  succeeded: "success",
  succeeded_with_warnings: "warn",
  gated: "warn",
  failed: "danger",
  cancelled: "neutral",
  interrupted: "danger",
  blocked: "warn",
};

const ACTIVE_STATUSES = new Set<PipelineRunStatus>(["queued", "validating", "running", "cancelling"]);

interface RunPanelProps {
  projectId: string;
  definitionId?: string;
  /** A run to open in the history as soon as it is listed. */
  focusRunId?: string;
  name: string;
  nodes: Node<OperationNodeData>[];
  edges: Edge[];
  /** The pipeline's parameters (defined here, bound to step settings in each step's sheet). */
  parameters: PipelineParameter[];
  onParametersChange: (parameters: PipelineParameter[]) => void;
  /** A missing asset was replaced (or a missing version sent back to "latest") in one step's settings. */
  onReplaceAsset: (nodeId: string, missing: Unresolved, choice?: string) => void;
  /** True while the editor is loading or saving — running waits for it. */
  busy: boolean;
  /** Saves the editor's working copy as the definition's draft; resolves to the definition id. */
  onSaveDraft: () => Promise<string>;
}

// Module-level (not a closure inside the component) so the history-loading effect below can depend
// on it without an exhaustive-deps false positive, and so handleRun can reuse the exact same query
// after a run completes.
async function loadRunHistory(projectId: string, definitionId: string): Promise<PipelineRun[]> {
  const all = await queryRunsByProject(projectId);
  return all.filter((r) => r.definitionId === definitionId).sort((a, b) => b.createdAt - a.createdAt);
}

/** Validation preview + publish/run trigger + run history, mirroring PrepFlowPanel's own
 *  right-side result/status panel role but for a whole graph instead of one node. "Publish & Run"
 *  saves the draft, publishes it (reusing the published revision when nothing executable changed)
 *  and starts a run of that revision; while it runs, the panel follows each step and can cancel it. */
export function RunPanel({ projectId, definitionId, focusRunId, name, nodes, edges, parameters, onParametersChange, onReplaceAsset, busy, onSaveDraft }: RunPanelProps) {
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [starting, setStarting] = useState(false);
  // Reuse the result of a step whose inputs and settings haven't changed. Off re-runs every step.
  const [reuseResults, setReuseResults] = useState(true);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  // The run Cancel was pressed for — per run, so a later (scheduled) run starts with Cancel enabled.
  const [cancelRequestedFor, setCancelRequestedFor] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(focusRunId ?? null);
  const [runIssues, setRunIssues] = useState<ValidateIssue[]>([]);
  // What was typed for the coming run's parameters (blank = the default), and whether the definitions dialog is open.
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [editingParameters, setEditingParameters] = useState(false);
  // Where the coming run starts ("" = the whole pipeline); earlier steps then reuse their last results.
  const [fromNodeId, setFromNodeId] = useState("");
  // A parameter sweep (several runs, one per value) in progress, and the two dialogs around comparing runs.
  const [sweeping, setSweeping] = useState(false);
  const [sweepOpen, setSweepOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareModelsOpen, setCompareModelsOpen] = useState(false);

  // A run the scheduler started (nothing here clicked Run) is followed and can be cancelled too.
  const scheduledRunId = runs.find((r) => ACTIVE_STATUSES.has(r.status))?.id ?? null;
  const followedRunId = activeRunId ?? scheduledRunId;
  const followingRun = followedRunId !== null;
  const cancelRequested = followedRunId !== null && cancelRequestedFor === followedRunId;
  const running = starting || followingRun || sweeping;

  const preview = useMemo(() => {
    const graph = toPipelineGraph(nodes, edges);
    return validatePipelineGraph({
      id: "preview",
      projectId,
      definitionId: definitionId ?? "preview",
      revisionNumber: 0,
      contentHash: "",
      nodes: graph.nodes,
      edges: graph.edges,
      dependencySnapshots: [],
      requiredCapabilities: [],
      createdAt: 0,
    });
  }, [nodes, edges, projectId, definitionId]);

  // The steps and wires as the engine sees them, for the heads-up above the Run button.
  const graphForEstimate = useMemo(() => toPipelineGraph(nodes, edges), [nodes, edges]);

  // The values this run would use, and anything about them (or the bindings) that would stop it.
  const runOverrides = useMemo(() => {
    const known = new Set(parameters.map((p) => p.name));
    return Object.fromEntries(Object.entries(paramValues).filter(([key, value]) => value !== "" && known.has(key)));
  }, [paramValues, parameters]);
  // Steps whose settings point at assets this project doesn't have (typically after an import).
  const missingAssets = useMemo(() => findUnresolved(projectId, toPipelineGraph(nodes, edges).nodes), [projectId, nodes, edges]);
  const startFrom = nodes.some((n) => n.id === fromNodeId) ? fromNodeId : "";
  const parameterProblems = useMemo(() => {
    const definitions = validateParameterDefinitions(parameters);
    if (definitions.length > 0) return definitions;
    const graph = toPipelineGraph(nodes, edges);
    const resolved = resolveRunParameters({ nodes: graph.nodes, parameterSchema: normalizeParameters(parameters) }, runOverrides);
    return resolved.ok ? [] : resolved.issues;
  }, [parameters, nodes, edges, runOverrides]);

  useEffect(() => {
    // No reset-to-[] branch: definitionId only ever goes from unset to set (the first save), never
    // back — runs' own useState([]) init already covers the unset case.
    if (!definitionId) return;
    let cancelled = false;
    const load = () =>
      loadRunHistory(projectId, definitionId).then((rows) => {
        if (!cancelled) setRuns(rows);
      });
    void load();
    // Follow a run in flight closely; otherwise look now and then, so a run the scheduler starts shows up.
    const timer = setInterval(() => void load(), followingRun ? 800 : 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [definitionId, projectId, followingRun]);

  const handleRun = async () => {
    if (!preview.ok || nodes.length === 0 || running || busy || parameterProblems.length > 0) return;
    setStarting(true);
    setRunIssues([]);
    setCancelRequestedFor(null);
    let runId: string | null = null;
    try {
      const graph = toPipelineGraph(nodes, edges);
      const requiredCapabilities = [...new Set(graph.nodes.flatMap((n) => getOperationAdapter(n.operationId)?.requiredCapabilities ?? []))];
      const savedDefinitionId = await onSaveDraft();
      const revision = await publishRevision({ projectId, definitionId: savedDefinitionId, name, nodes: graph.nodes, edges: graph.edges, parameterSchema: parameters, requiredCapabilities });

      const result = await startRun({ projectId, revisionId: revision.id, reuseResults, parameterValues: runOverrides, fromNodeId: startFrom || undefined });
      if (!result.ok) {
        setRunIssues(result.issues);
        setRuns(await loadRunHistory(projectId, revision.definitionId));
        return;
      }
      runId = result.runId;
      setActiveRunId(runId);
      setExpandedRunId(runId);
      setStarting(false);
      await awaitRunTerminal(runId);
      setRuns(await loadRunHistory(projectId, revision.definitionId));
    } catch (err) {
      // Publishing can refuse (invalid parameters); saving reports its own failure in the header.
      setRunIssues([{ severity: "error", message: err instanceof Error ? err.message : String(err) }]);
    } finally {
      setStarting(false);
      if (runId) setActiveRunId(null);
    }
  };

  /** Runs a finished run's revision again: replay (same source data), current (read the data now), or retry (from the step that didn't finish). */
  const handleRerun = async (from: PipelineRun, mode: RerunMode, fromNodeId?: string) => {
    if (running || busy) return;
    setStarting(true);
    setRunIssues([]);
    setCancelRequestedFor(null);
    let runId: string | null = null;
    try {
      const result = await startRun({
        projectId,
        revisionId: from.revisionId,
        reuseResults,
        parameterValues: from.parameterValues,
        ...(mode === "replay" ? { replayOfRunId: from.id } : {}),
        ...(mode === "retry" && fromNodeId ? { fromNodeId } : {}),
      });
      if (!result.ok) {
        setRunIssues(result.issues);
        setRuns(await loadRunHistory(projectId, from.definitionId));
        return;
      }
      runId = result.runId;
      setActiveRunId(runId);
      setExpandedRunId(runId);
      setStarting(false);
      await awaitRunTerminal(runId);
      setRuns(await loadRunHistory(projectId, from.definitionId));
    } catch (err) {
      setRunIssues([{ severity: "error", message: err instanceof Error ? err.message : String(err) }]);
    } finally {
      setStarting(false);
      if (runId) setActiveRunId(null);
    }
  };

  /** Publishes the pipeline as it is, then runs it once per combination of the axes' values (the other parameters as typed). */
  const startSweep = async (
    axes: SweepAxis[],
    hooks: { onProgress: (results: SweepRunResult[], active: number | null) => void; signal: AbortSignal },
    paired = false,
  ): Promise<SweepOutcome> => {
    setSweeping(true);
    setRunIssues([]);
    try {
      const graph = toPipelineGraph(nodes, edges);
      const requiredCapabilities = [...new Set(graph.nodes.flatMap((n) => getOperationAdapter(n.operationId)?.requiredCapabilities ?? []))];
      const savedDefinitionId = await onSaveDraft();
      const revision = await publishRevision({ projectId, definitionId: savedDefinitionId, name, nodes: graph.nodes, edges: graph.edges, parameterSchema: parameters, requiredCapabilities });
      const swept = new Set(axes.map((a) => a.parameter.name));
      const fixed = Object.fromEntries(Object.entries(runOverrides).filter(([key]) => !swept.has(key)));
      const outcome = await runSweep({ projectId, revisionId: revision.id, axes, paired, fixed, reuseResults, onProgress: hooks.onProgress, signal: hooks.signal });
      setRuns(await loadRunHistory(projectId, revision.definitionId));
      return outcome;
    } finally {
      setSweeping(false);
    }
  };

  const handleCancel = () => {
    if (!followedRunId || cancelRequested) return;
    setCancelRequestedFor(followedRunId);
    cancelRun(followedRunId);
  };

  const nodeNames = useMemo(() => nodeDisplayNames(nodes), [nodes]);
  const previewErrors = preview.issues.filter((issue) => issue.severity === "error");

  return (
    <aside className="flex h-full w-full flex-col gap-3 overflow-y-auto bg-studio-sidebar p-3">
      <div>
        <SectionLabel>Run</SectionLabel>
        <HubButton
          variant="gradient"
          size="lg"
          busy={starting}
          disabled={!preview.ok || nodes.length === 0 || running || busy || parameterProblems.length > 0}
          onClick={() => void handleRun()}
          className="mt-2 w-full"
        >
          <Play className="h-3.5 w-3.5" /> {running ? "Running…" : startFrom ? "Publish & Run from here" : "Publish & Run"}
        </HubButton>
        <RunEstimateSection projectId={projectId} nodes={graphForEstimate.nodes} edges={graphForEstimate.edges} />
        <label className="mt-2 flex items-start gap-1.5 text-[11px] text-muted-foreground">
          <input type="checkbox" className="mt-0.5" checked={reuseResults} disabled={running} onChange={(e) => setReuseResults(e.target.checked)} />
          <span>Reuse results of steps whose inputs and settings haven&rsquo;t changed (split, fit and apply preprocessing).</span>
        </label>
        <label className="mt-2 block text-[11px] text-muted-foreground">
          <span>Start from</span>
          <select
            aria-label="Start from step"
            className={`${hubSelectClass} mt-0.5 w-full`}
            value={startFrom}
            disabled={running || runs.length === 0}
            title={runs.length === 0 ? "Run the whole pipeline once first" : undefined}
            onChange={(e) => setFromNodeId(e.target.value)}
          >
            <option value="">The whole pipeline</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {nodeNames.get(n.id) ?? n.id}
              </option>
            ))}
          </select>
        </label>
        {startFrom && (
          <p className="mt-1 text-[10px] text-muted-foreground">
            This step and everything after it run again. The steps before it reuse what they produced last time, if their settings haven&rsquo;t changed since; otherwise the run won&rsquo;t start.
          </p>
        )}
        {followedRunId && !sweeping && (
          <HubButton variant="outline" size="md" disabled={cancelRequested} onClick={handleCancel} className="mt-1.5 w-full">
            <Square className="h-3 w-3" /> {cancelRequested ? "Cancelling…" : scheduledRunId && !activeRunId ? "Cancel scheduled run" : "Cancel run"}
          </HubButton>
        )}
        {cancelRequested && followedRunId && (
          <p className="mt-1 text-[10px] text-muted-foreground">A step that can&rsquo;t be interrupted (data transforms) finishes first; training stops immediately.</p>
        )}
      </div>

      <MissingAssetsSection projectId={projectId} missing={missingAssets} names={nodeNames} onReplace={(missing, choice) => onReplaceAsset(missing.nodeId, missing, choice)} disabled={running} />

      <ParametersSection
        parameters={parameters}
        values={paramValues}
        onValuesChange={setParamValues}
        onEdit={() => setEditingParameters(true)}
        problems={parameterProblems.map((message) => humanizeNodeIds(message, nodeNames))}
        disabled={running}
      />
      {parameters.length > 0 && (
        <HubButton variant="outline" size="sm" disabled={running || parameterProblems.length > 0 || nodes.length === 0 || !preview.ok} onClick={() => setSweepOpen(true)} className="w-full">
          Sweep parameters…
        </HubButton>
      )}
      <SweepDialog open={sweepOpen} onOpenChange={setSweepOpen} projectId={projectId} parameters={parameters} start={startSweep} hasIncrementalStep={nodes.some((n) => ["data.newRows", "data.fetchUrl", "data.callApi", "data.refreshKaggle", "data.refreshHuggingFace", "data.refreshBucket", "data.refreshDrive", "data.refreshDatabase"].includes(n.data.operationId))} />
      <CompareRunsDialog open={compareOpen} onOpenChange={setCompareOpen} projectId={projectId} runs={runs} />
      <CompareModelsDialog open={compareModelsOpen} onOpenChange={setCompareModelsOpen} projectId={projectId} />
      <ParametersDialog open={editingParameters} onOpenChange={setEditingParameters} parameters={parameters} onApply={onParametersChange} />

      <ScheduleSection definitionId={definitionId} reloadKey={runs.length} />

      {previewErrors.length > 0 && (
        <Callout tone="danger">
          <ul className="space-y-1">
            {previewErrors.map((issue, i) => (
              <li key={i}>{humanizeNodeIds(issue.message, nodeNames)}</li>
            ))}
          </ul>
        </Callout>
      )}

      {runIssues.length > 0 && (
        <Callout tone="danger">
          <ul className="space-y-1">
            {runIssues.map((issue, i) => (
              <li key={i}>{humanizeNodeIds(issue.message, nodeNames)}</li>
            ))}
          </ul>
        </Callout>
      )}

      <div className="min-h-0 flex-1">
        <SectionLabel
          right={
            <span className="flex items-center gap-3">
              <button type="button" onClick={() => setCompareModelsOpen(true)} className="text-[10px] text-muted-foreground hover:text-foreground" title="Every model scored in this project: precision, recall, F1, ROC-AUC and overfitting">
                Compare models
              </button>
              <button type="button" onClick={() => setCompareOpen(true)} disabled={runs.length < 2} className="text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40" title={runs.length < 2 ? "Needs at least two runs" : "Line runs up side by side"}>
                Compare
              </button>
            </span>
          }
        >
          History
        </SectionLabel>
        <div className="mt-2 flex flex-col gap-1.5">
          {!definitionId && <p className="text-xs text-muted-foreground">Run this pipeline once to see its history here.</p>}
          {definitionId && runs.length === 0 && <p className="text-xs text-muted-foreground">No runs yet.</p>}
          {runs.map((run) => {
            const expanded = expandedRunId === run.id;
            const live = run.id === activeRunId || ACTIVE_STATUSES.has(run.status);
            return (
              <Panel key={run.id} className="px-2.5 py-2">
                <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setExpandedRunId(expanded ? null : run.id)} aria-expanded={expanded}>
                  <Dot tone={STATUS_TONE[run.status]} glow={run.status === "running"} />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium capitalize text-foreground">{run.status.replace(/_/g, " ")}</p>
                    <p className="text-[10px] text-muted-foreground">{new Date(run.createdAt).toLocaleString()}</p>
                  </div>
                  {expanded ? <ChevronDown className="h-3 w-3 text-muted-foreground" /> : <ChevronRight className="h-3 w-3 text-muted-foreground" />}
                </button>
                {expanded && <RunDetails run={run} live={live} onRerun={(mode, fromNodeId) => void handleRerun(run, mode, fromNodeId)} rerunDisabled={running || busy} />}
              </Panel>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
