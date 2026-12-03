"use client";
import { askStudioAgent } from "@/components/studio/ai/events";
import { useEffect, useState } from "react";
import { Dot } from "@/components/studio/datahub/ui/hub";
import { useJobStore } from "@/lib/jobs/jobStore";
import { validatePipelineGraph } from "@/lib/pipelines/graph/validate";
import { getRevision } from "@/lib/pipelines/definitions/revisionStore";
import { getNodeRuns } from "@/lib/pipelines/runs/store";
import { firstUnfinishedStep } from "@/lib/pipelines/runs/retryPoint";
import { applyParameterBindings } from "@/lib/pipelines/parameters";
import type { NodeRun, NodeRunStatus, ParameterValue, PipelineNode, PipelineRevision, PipelineRun } from "@/lib/pipelines/types";
import type { ClassificationMetrics, RegressionMetrics } from "@/lib/ml/metrics";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { humanizeNodeIds, nodeDisplayNames, summarizeNode } from "./nodeSummary";
import { nestedTriggerOf } from "@/lib/pipelines/adapters/runPipelineAdapter";
import { requestOpenView } from "@/lib/studioNavigation";
import { openDeploymentWith } from "@/lib/ml/modelSaving";
import { browserModelPath } from "@/lib/ml/browserModels";
import { buildBundleZip, describeBundle, readBundleFile, type ExportBundleFile } from "@/lib/ml/exportBundles";
import { getAsset } from "@/lib/project-store";
import { downloadBlob } from "@/lib/download";
import { cancelRun, resumeRun } from "@/lib/pipelines/runtime/coordinator";
import { RunTimeline } from "./RunTimeline";
import { StoredChartResults } from "@/components/studio/dashboard/StoredChartResults";
import { describeOutput, formatDuration, formatNumber, formatPercent, type OutputView } from "./runOutputs";
import { EvaluationErrorsDialog } from "@/components/studio/ml/errors/ErrorsDialogs";
import { predictionsHashOf } from "@/lib/ml/errors/store";
import { errorHighlightsOf } from "@/lib/ml/errors/job";
import { CapsuleStrip } from "@/components/studio/builder/CapsulePanel";

const NODE_TONE: Record<NodeRunStatus, "accent" | "neutral" | "success" | "warn" | "danger"> = {
  pending: "neutral",
  ready: "neutral",
  running: "accent",
  retry_wait: "warn",
  paused: "warn",
  recovered: "warn",
  succeeded: "success",
  cached: "success",
  skipped: "neutral",
  blocked: "warn",
  failed: "danger",
  cancelled: "neutral",
  interrupted: "danger",
  needs_reconciliation: "warn",
};

/** Ways to run a finished run's revision again — three different things, not aliases. */
export type RerunMode = "replay" | "current" | "retry";

interface RunDetailsProps {
  run: PipelineRun;
  /** Refresh the node list while the run is in flight. */
  live: boolean;
  /** Runs this run's revision again; `fromNodeId` is the step a retry starts from. Omit to offer no actions (a nested run, say). */
  onRerun?: (mode: RerunMode, fromNodeId?: string) => void;
  /** Something is already running (or being saved): the actions wait. */
  rerunDisabled?: boolean;
}



interface LoadedRun {
  runId: string;
  revision: PipelineRevision | undefined;
  nodeRuns: NodeRun[];
}

/** Node ids in the order they execute; falls back to the revision's own order for an invalid graph. */
function executionOrder(revision: PipelineRevision | undefined, nodeRuns: NodeRun[]): string[] {
  if (revision) {
    const validated = validatePipelineGraph(revision);
    return validated.topoOrder ?? revision.nodes.map((n) => n.id);
  }
  return nodeRuns.map((n) => n.nodeId);
}

/** One run, node by node: status, timing, the reason a node failed, live progress for the step in
 *  flight, and what each finished node produced (datasets, models, evaluation metrics). */
export function RunDetails({ run, live, onRerun, rerunDisabled }: RunDetailsProps) {
  const [loaded, setLoaded] = useState<LoadedRun | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [revision, nodeRuns] = await Promise.all([getRevision(run.revisionId), getNodeRuns(run.id)]);
      if (!cancelled) setLoaded({ runId: run.id, revision, nodeRuns });
    };
    void load();
    if (!live) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => void load(), 800);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [run.id, run.revisionId, run.status, live]);

  if (!loaded || loaded.runId !== run.id) return <p className="px-1 py-2 text-[11px] text-muted-foreground">Loading…</p>;

  // The steps as this run executed them: the revision's, with the run's parameter values in the bound settings.
  const parameterEntries = Object.entries(run.parameterValues ?? {});
  const applied = loaded.revision && parameterEntries.length > 0 ? applyParameterBindings(loaded.revision.nodes, loaded.revision.parameterSchema, run.parameterValues as Record<string, ParameterValue>) : null;
  const steps = applied?.ok ? applied.nodes : (loaded.revision?.nodes ?? []);
  const nodeById = new Map<string, PipelineNode>(steps.map((n) => [n.id, n]));
  const runByNode = new Map(loaded.nodeRuns.map((n) => [n.nodeId, n]));
  const order = executionOrder(loaded.revision, loaded.nodeRuns);
  const startedFrom = (run.triggerContext as { fromNodeId?: string } | undefined)?.fromNodeId;
  // Older sweeps recorded a single `parameter`; newer ones list `parameters`.
  const sweep = (run.triggerContext as { sweep?: { parameter?: string; parameters?: string[]; index: number; of: number; backfill?: boolean } } | undefined)?.sweep;
  const swept = sweep ? (sweep.parameters ?? (sweep.parameter ? [sweep.parameter] : [])) : [];
  const names = nodeDisplayNames(steps.map((n) => ({ id: n.id, data: { operationId: n.operationId, operationVersion: n.operationVersion, config: n.config } })));
  const replayOf = (run.triggerContext as { replayOfRunId?: string; replayOfAt?: number } | undefined)?.replayOfAt;
  const finished = !live && run.status !== "queued" && run.status !== "validating" && run.status !== "running" && run.status !== "cancelling";
  const retryFrom = finished ? firstUnfinishedStep(order, loaded.nodeRuns) : undefined;

  return (
    <div className="mt-1.5 space-y-1.5 border-t border-border/60 pt-2">
      {sweep && (
        <p className="text-[10px] leading-snug text-muted-foreground" data-testid="run-sweep">
          {sweep.backfill ? "Backfill window" : "Sweep run"} {sweep.index} of {sweep.of}: {swept.map((name) => `${name} = ${String(run.parameterValues?.[name])}`).join(", ")}
        </p>
      )}
      {nestedTriggerOf(run) && (
        <p className="text-[10px] leading-snug text-muted-foreground" data-testid="run-nested">
          Run by another pipeline{nestedTriggerOf(run)?.parentName ? `: "${nestedTriggerOf(run)?.parentName}"` : ""}.
        </p>
      )}
      {startedFrom && (
        <p className="text-[10px] leading-snug text-muted-foreground" data-testid="run-started-from">
          Started from {names.get(startedFrom) ?? startedFrom}: the steps before it reused their earlier results.
        </p>
      )}
      {replayOf !== undefined && (
        <p className="text-[10px] leading-snug text-muted-foreground" data-testid="run-replay">
          A replay of the run from {new Date(replayOf).toLocaleString()}: the source steps reused the data they read then.
        </p>
      )}
      {parameterEntries.length > 0 && (
        <p className="text-[10px] leading-snug text-muted-foreground" data-testid="run-parameters">
          Parameters: {parameterEntries.map(([name, value]) => `${name} = ${String(value)}`).join(" · ")}
        </p>
      )}
      {run.failureSummary && <p className={`text-[11px] leading-snug ${run.status === "gated" || run.status === "succeeded_with_warnings" ? "text-hub-warn" : run.status === "succeeded" ? "text-muted-foreground" : "text-hub-danger"}`}>{humanizeNodeIds(run.failureSummary, names)}</p>}
      {order.map((nodeId, index) => {
        const nodeRun = runByNode.get(nodeId);
        if (!nodeRun) return null;
        return <NodeRow key={nodeId} index={index + 1} projectId={run.projectId} node={nodeById.get(nodeId)} nodeRun={nodeRun} names={names} />;
      })}
      {finished && onRerun && (
        <div className="flex flex-wrap gap-1 border-t border-border/60 pt-1.5" data-testid="run-actions">
          <button type="button" disabled={rerunDisabled} onClick={() => onRerun("replay")} title="This revision again, with the same settings, on exactly the data its source steps read in this run, however much newer data there is now." className="rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted disabled:opacity-50">
            Replay on the same data
          </button>
          <button type="button" disabled={rerunDisabled} onClick={() => onRerun("current")} title="This revision again, with the same settings, reading the data as it is now." className="rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted disabled:opacity-50">
            Run again on current data
          </button>
          {retryFrom && (
            <button type="button" disabled={rerunDisabled} onClick={() => onRerun("retry", retryFrom)} title={`Starts from ${names.get(retryFrom) ?? retryFrom}; the steps before it reuse the results they already produced.`} className="rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted disabled:opacity-50">
              Retry from {names.get(retryFrom) ?? retryFrom}
            </button>
          )}
        </div>
      )}
      <button type="button" onClick={() => askStudioAgent({ prompt: `Help me understand pipeline run ${JSON.stringify(run.id)} in definition ${JSON.stringify(run.definitionId)}. Read its actual step results and failures; do not rerun it without a reviewed plan.` })} className="w-fit rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted">Ask AI about this run</button>
      <RunTimeline run={run} live={live} names={names} />
    </div>
  );
}

function NodeRow({ index, projectId, node, nodeRun, names }: { index: number; projectId: string; node: PipelineNode | undefined; nodeRun: NodeRun; names: Map<string, string> }) {
  // A step's job id is its attempt id, so its live progress is found from the node alone.
  const job = useJobStore((s) => s.jobs[`${nodeRun.runId}:${nodeRun.nodeId}:${nodeRun.attempt || 1}`]);
  const label = node ? operationLabel(node.operationId) : nodeRun.nodeId;
  const summary = node ? summarizeNode({ operationId: node.operationId, operationVersion: node.operationVersion, config: node.config })[0] : undefined;
  const running = nodeRun.status === "running";
  const duration = formatDuration(nodeRun.startedAt, nodeRun.endedAt);

  return (
    <div className="rounded-md bg-foreground/[0.03] px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <Dot tone={NODE_TONE[nodeRun.status]} glow={running} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium" title={summary ? `${label}: ${summary}` : label}>
          {index}. {label}
          {summary && <span className="font-normal text-muted-foreground"> · {summary}</span>}
        </span>
        <span className="shrink-0 text-[10px] capitalize text-muted-foreground">
          {nodeRun.status.replace(/_/g, " ")}
          {nodeRun.attempt > 1 && ` · attempt ${nodeRun.attempt}`}
        </span>
      </div>
      {duration && <p className="ml-3.5 text-[10px] text-muted-foreground">{duration}</p>}

      {nodeRun.status === "paused" && (
        <div className="ml-3.5 mt-1 flex items-center gap-2">
          <button type="button" className="rounded border border-border px-2 py-0.5 text-[10px] font-medium hover:bg-foreground/5" onClick={() => resumeRun(nodeRun.runId, nodeRun.nodeId)}>
            Resume
          </button>
          <button type="button" className="rounded border border-border px-2 py-0.5 text-[10px] hover:bg-foreground/5" onClick={() => cancelRun(nodeRun.runId)}>
            Cancel the run
          </button>
        </div>
      )}

      {running && job && (
        <div className="ml-3.5 mt-1 space-y-1">
          {job.progress.stage && <p className="text-[10px] text-muted-foreground">{job.progress.stage}</p>}
          {typeof job.progress.pct === "number" && (
            <div className="h-1 overflow-hidden rounded-full bg-foreground/10" role="progressbar" aria-valuenow={job.progress.pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-primary transition-[width]" style={{ width: `${job.progress.pct}%` }} />
            </div>
          )}
        </div>
      )}

      {nodeRun.errorMessage && nodeRun.status !== "succeeded" && (
        <p className={`ml-3.5 mt-1 text-[11px] leading-snug ${nodeRun.status === "skipped" || nodeRun.status === "recovered" || nodeRun.status === "paused" ? "text-hub-warn" : nodeRun.status === "cached" ? "text-muted-foreground" : "text-hub-danger"}`}>{humanizeNodeIds(nodeRun.errorMessage, names)}</p>
      )}

      {nodeRun.note && <p className="ml-3.5 mt-1 text-[10px] leading-snug text-muted-foreground">{humanizeNodeIds(nodeRun.note, names)}</p>}

      {nodeRun.warnings?.map((warning, i) => (
        <p key={i} className="ml-3.5 mt-1 text-[11px] leading-snug text-hub-warn">
          Warning: {humanizeNodeIds(warning, names)}
        </p>
      ))}

      {nodeRun.outputCommitRefs.map((ref, i) => (
        <OutputBlock key={i} view={describeOutput(projectId, ref)} projectId={projectId} assetId={ref.assetId} />
      ))}
    </div>
  );
}

function DecisionBlock({ view }: { view: Extract<OutputView, { type: "decision" }> }) {
  return (
    <div className="ml-3.5 mt-1 space-y-1 text-[10px]">
      <p className={view.approved ? "font-medium text-hub-success" : "font-medium text-hub-warn"}>{view.approved ? "Approved" : "Rejected"}</p>
      <ul className="space-y-0.5">
        {view.results.map((result, i) => (
          <li key={i} className={`leading-snug ${result.passed ? "text-muted-foreground" : "text-foreground"}`}>
            <span aria-hidden className={result.passed ? "text-hub-success" : "text-hub-warn"}>
              {result.passed ? "✓" : "✗"}
            </span>{" "}
            {result.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FilesBlock({ view, projectId, assetId }: { view: Extract<OutputView, { type: "files" }>; projectId: string; assetId?: string }) {
  const [error, setError] = useState<string | null>(null);
  const downloadFile = async (entry: ExportBundleFile) => {
    const file = await readBundleFile(projectId, entry);
    if (!file) return setError(`${entry.name} is missing from this browser's storage.`);
    setError(null);
    downloadBlob(file, entry.name);
  };
  const downloadZip = async () => {
    const asset = assetId ? getAsset(assetId, projectId) : null;
    const bundle = asset ? describeBundle(asset) : null;
    const zip = bundle ? await buildBundleZip(projectId, bundle) : null;
    if (!zip) return setError("A file in this export is missing from this browser's storage.");
    setError(null);
    downloadBlob(zip, "fine-tune-export.zip");
  };
  return (
    <div className="ml-3.5 mt-1 space-y-1 text-[10px]">
      <p className="text-muted-foreground">
        <span className="text-foreground/90">{view.title}</span> · {view.detail}
      </p>
      <p className="font-medium text-hub-warn">Export: DLWAY does not run these files.</p>
      {view.note && <p className="leading-snug text-muted-foreground">{view.note}</p>}
      <div className="flex flex-wrap gap-1">
        <button type="button" className="rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-muted" onClick={() => void downloadZip()}>
          Download .zip
        </button>
        {view.files.map((file) => (
          <button key={file.hash + file.name} type="button" className="rounded border border-border px-1.5 py-0.5 text-muted-foreground hover:bg-muted" onClick={() => void downloadFile(file)}>
            {file.name}
          </button>
        ))}
      </div>
      {error && <p className="text-hub-danger">{error}</p>}
    </div>
  );
}

function ValidationBlock({ view }: { view: Extract<OutputView, { type: "validation" }> }) {
  return (
    <div className="ml-3.5 mt-1 space-y-1 text-[10px]">
      <p className={view.passed ? "font-medium text-hub-success" : "font-medium text-hub-warn"}>{view.passed ? "Validation passed" : "Validation found problems"}</p>
      <ul className="space-y-0.5">
        {view.checks.map((check, i) => (
          <li key={i} className={`leading-snug ${check.passed ? "text-muted-foreground" : "text-foreground"}`}>
            <span aria-hidden className={check.passed ? "text-hub-success" : "text-hub-warn"}>
              {check.passed ? "✓" : "✗"}
            </span>{" "}
            {check.name}: {check.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

function OutputBlock({ view, projectId, assetId }: { view: OutputView; projectId: string; assetId?: string }) {
  if (view.type === "validation") return <ValidationBlock view={view} />;
  if (view.type === "report") {
    return (
      <div className="ml-3.5 mt-1 space-y-0.5 text-[10px]">
        <p className="text-muted-foreground">
          <span className="text-foreground/90">{view.title}</span> · {view.detail} ·{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => requestOpenView({ view: "dashboard" })}>
            Open Dashboard
          </button>
        </p>
        {view.layoutChanged && <p className="font-medium text-hub-warn">The dashboard&rsquo;s layout was edited while this ran.</p>}
        {view.note && <p className="leading-snug text-muted-foreground">{view.note}</p>}
        {view.results && <StoredChartResults projectId={projectId} summary={view.results} />}
      </div>
    );
  }
  if (view.type === "files") return <FilesBlock view={view} projectId={projectId} assetId={assetId} />;
  if (view.type === "package") {
    return (
      <p className="ml-3.5 mt-1 text-[10px] text-muted-foreground">
        <span className="text-foreground/90">{view.title}</span> · {view.detail} ·{" "}
        <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => requestOpenView({ view: "deploy", tab: "packages" })}>
          Open in Deployment
        </button>
      </p>
    );
  }
  if (view.type === "metrics") return <MetricsBlock view={view} projectId={projectId} assetId={assetId} />;
  if (view.type === "decision") return <DecisionBlock view={view} />;
  if (view.type === "dataset" && view.datasetId) {
    const datasetId = view.datasetId;
    return (
      <p className="ml-3.5 mt-1 text-[10px] text-muted-foreground">
        <span className="text-foreground/90">{view.title}</span> · {view.detail} ·{" "}
        <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => requestOpenView({ view: "data", target: { datasetId } })}>
          Open in Data Hub
        </button>
      </p>
    );
  }
  if (view.type === "model") {
    // The training run that made this model, when it kept a capsule of itself (M4).
    const run = (view.assetId ? getAsset(view.assetId, projectId)?.inputs : undefined)?.map((id) => getAsset(id, projectId)).find((asset) => asset?.type === "trainingRun" && !!asset.metadata?.capsule);
    return (
      <>
        <p className="ml-3.5 mt-1 text-[10px] text-muted-foreground">
          <span className="text-foreground/90">{view.title}</span> · {view.detail} ·{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" title="Deploy this model: Deployment opens with a page already built" onClick={() => (view.assetId ? openDeploymentWith(browserModelPath(view.assetId)) : requestOpenView({ view: "deploy", tab: "trained" }))}>
            Deploy
          </button>
        </p>
        {run && <CapsuleStrip runId={run.id} projectId={projectId} canVerify={false} className="ml-3.5 mt-1 px-0 pb-0 text-[10px]" />}
      </>
    );
  }
  return (
    <p className="ml-3.5 mt-1 text-[10px] text-muted-foreground">
      <span className="text-foreground/90">{view.title}</span> · {view.detail}
    </p>
  );
}

function MetricsBlock({ view, projectId, assetId }: { view: Extract<OutputView, { type: "metrics" }>; projectId: string; assetId?: string }) {
  const { metrics } = view;
  const [errors, setErrors] = useState(false);
  // Offered when the evaluation kept what the model predicted for each row (every evaluation made since error analysis was added).
  const analysable = !!assetId && !!predictionsHashOf(getAsset(assetId, projectId)?.metadata);
  return (
    <div className="ml-3.5 mt-1 space-y-1.5 text-[10px]">
      <p className="text-muted-foreground">
        <span className="text-foreground/90">{view.title}</span> · {metrics.total} row{metrics.total === 1 ? "" : "s"} scored
        {view.excluded ? ` (${view.excluded} left out: no usable target)` : ""}
      </p>
      {metrics.kind === "classification" ? <ClassificationBlock metrics={metrics} /> : <RegressionBlock metrics={metrics} />}
      {analysable && assetId && errorHighlightsOf(getAsset(assetId, projectId)?.metadata).length > 0 && (
        <p className="text-hub-warn">Worth a look: {errorHighlightsOf(getAsset(assetId, projectId)?.metadata).join("; ")}.</p>
      )}
      {analysable && (
        <button type="button" className="w-fit rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-muted" onClick={() => setErrors(true)}>
          Open error analysis
        </button>
      )}
      {errors && assetId && <EvaluationErrorsDialog projectId={projectId} evaluationId={assetId} onClose={() => setErrors(false)} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded bg-foreground/[0.05] px-1.5 py-1">
      <p className="text-[9px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="font-mono text-[11px] text-foreground">{value}</p>
    </div>
  );
}

function RegressionBlock({ metrics }: { metrics: RegressionMetrics }) {
  return (
    <div className="grid grid-cols-2 gap-1">
      <Stat label="MAE" value={formatNumber(metrics.mae)} />
      <Stat label="RMSE" value={formatNumber(metrics.rmse)} />
      <Stat label="MSE" value={formatNumber(metrics.mse)} />
      <Stat label="R²" value={metrics.r2 === null ? "undefined" : formatNumber(metrics.r2)} />
    </div>
  );
}

const MAX_MATRIX_CLASSES = 10;

function ClassificationBlock({ metrics }: { metrics: ClassificationMetrics }) {
  const classCount = metrics.perClass.length;
  return (
    <>
      <div className="grid grid-cols-3 gap-1">
        <Stat label="Accuracy" value={formatPercent(metrics.accuracy)} />
        <Stat label="Macro F1" value={formatNumber(metrics.macro.f1, 3)} />
        <Stat label="Weighted F1" value={formatNumber(metrics.weighted.f1, 3)} />
      </div>

      <table className="w-full text-left">
        <thead className="text-muted-foreground">
          <tr>
            <th className="font-normal">Class</th>
            <th className="pl-2 text-right font-normal">Prec.</th>
            <th className="pl-2 text-right font-normal">Recall</th>
            <th className="pl-2 text-right font-normal">F1</th>
            <th className="pl-2 text-right font-normal">n</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {metrics.perClass.map((row) => (
            <tr key={row.label}>
              <td className="max-w-[70px] truncate font-sans" title={row.label}>
                {row.label}
              </td>
              <td className="pl-2 text-right">{formatNumber(row.precision, 2)}</td>
              <td className="pl-2 text-right">{formatNumber(row.recall, 2)}</td>
              <td className="pl-2 text-right">{formatNumber(row.f1, 2)}</td>
              <td className="pl-2 text-right">{row.support}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {classCount <= MAX_MATRIX_CLASSES ? (
        <div>
          <p className="mb-0.5 text-muted-foreground">Confusion matrix (rows: actual, columns: predicted)</p>
          <table className="border-separate border-spacing-0.5 font-mono" aria-label="Confusion matrix">
            <thead>
              <tr>
                <th />
                {metrics.perClass.map((c) => (
                  <th key={c.label} className="max-w-[44px] truncate px-1 font-sans font-normal text-muted-foreground" title={c.label}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metrics.confusion.map((row, a) => (
                <tr key={a}>
                  <th className="max-w-[54px] truncate pr-1 text-right font-sans font-normal text-muted-foreground" title={metrics.perClass[a].label}>
                    {metrics.perClass[a].label}
                  </th>
                  {row.map((count, p) => (
                    <td
                      key={p}
                      className={`min-w-[26px] rounded px-1 text-center ${count === 0 ? "text-muted-foreground/50" : a === p ? "bg-hub-success/25 text-foreground" : "bg-hub-danger/25 text-foreground"}`}
                    >
                      {count}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-muted-foreground">Confusion matrix not shown: {classCount} classes is too many to read here.</p>
      )}
    </>
  );
}
