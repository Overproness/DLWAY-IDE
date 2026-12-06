// The durable run coordinator: admission -> validate -> persist run+plan -> sequential
// topological execution -> per-node fencing-guarded commit -> terminal state. Plan §6.1: "Durable
// state transitions, dependency readiness, attempts, cancellation, leases, commit decisions. Must
// not own: Reimplementing data transforms or ML algorithms" (that's the adapters' job, dispatched
// through lib/jobs/handlers/pipelineStep.ts, never called directly).

import { awaitJob, cancelJobById } from "@/lib/jobs/enqueueAndAwait";
import { useJobStore } from "@/lib/jobs/jobStore";
import { openStepEngine as openEngine, type PipelineStepJobInput } from "@/lib/jobs/handlers/pipelineStep";
import { getActiveProjectId } from "@/lib/project-store";
import { track } from "@/lib/analytics/track";
import { emitPipelineEvent } from "../events";
import { runGateMessage } from "./runGate";
import { getOperationAdapter, portsOf } from "../adapters/registry";
import { confirmStepAssets, rollBackStepAssets } from "../assets/commitProvenance";
import { pinnedAssetIds, pinnedContentMap } from "../assets/pinnedContent";
import { resolveAssetBinding } from "../assets/resolveAssetBinding";
import { getRevision } from "../definitions/revisionStore";
import { portKindsCompatible } from "../graph/portKinds";
import { validatePipelineGraph } from "../graph/validate";
import { validateNodeConfigs } from "../graph/validateNodes";
import { resolveRunParameters } from "../parameters";
import { applyVariableBindings, declaredVariables } from "../variables";
import { breakpointReason } from "./breakpoints";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { planPartialRun, planReplay, type PartialPlan } from "./partialRun";
import { createRunEventLog, type RunEventLog, type RunEventType } from "../runs/events";
import { appendNodeAttempt, commitNodeResult, commitRunResult, createRun, getRun, pruneRunHistory } from "../runs/store";
import { DEFAULT_PIPELINE_SETTINGS, pipelineSettings } from "../settings";
import { getRunOwnerToken, getSessionId } from "./ownership";
import { computeCacheKey, lookupCachedResult, storeCachedResult } from "./resultCache";
import type {
  ArtifactReference,
  ExecuteResult,
  NodeRun,
  PipelineEdge,
  PipelineNode,
  PipelineRevision,
  PipelineRun,
  ParameterValue,
  PipelineRunStatus,
  ValidateIssue,
} from "../types";

/** The steps whose "model" output is a newly trained model, and what kind of training each is (as lib/analytics/events.ts names them). */
const TRAINING_STEPS: Record<string, "neural" | "classical" | "head" | "fine-tune"> = {
  "ml.trainModelGraph": "neural",
  "ml.trainClassical": "classical",
  "ml.trainHead": "head",
  "ml.fineTuneModel": "fine-tune",
};

function newId(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

export interface StartRunInput {
  projectId: string;
  revisionId: string;
  /** Values for this run's parameters (plan §8.4); anything not given uses the parameter's default. */
  parameterValues?: Record<string, unknown>;
  /** Run from this step: it and everything after it run again; the steps feeding into them reuse their last results (plan §9.7). */
  fromNodeId?: string;
  /** Replay this finished run: the same revision and parameter values, the source steps handing over the data they read then, every other step running again. */
  replayOfRunId?: string;
  /** Reuse the result of a step whose inputs and settings haven't changed (default true). False re-runs every step. */
  reuseResults?: boolean;
  /** Why this run started; recorded on the run. Manual when omitted. */
  triggerContext?: unknown;
  /** Persist a parent orchestration receipt before this run or its child jobs are admitted. */
  recordRun?: (runId: string) => Promise<void>;
}

export type StartRunResult = { ok: true; runId: string } | { ok: false; issues: ValidateIssue[] };

interface RunHandle {
  projectId: string;
  definitionId: string;
  cancelled: boolean;
  reuseResults: boolean;
  /** The jobs of the steps executing now (several when the pipeline's branches run at the same time), and whether each adapter can be interrupted. A step
   *  that can't be interrupted always runs to completion; cancel then takes effect before the next
   *  step, so an output that was written is never reported as cancelled. */
  activeJobs: Map<string, boolean>;
  /** Steps stopped at a breakpoint, by step id: each waits for `true` (resume) or `false` (cancel). */
  pauses: Map<string, (resume: boolean) => void>;
  /** Aborted by a cancel, so a step running inside the coordinator (a nested pipeline) can stop what it started. */
  abort: AbortController;
  /** The run's timeline (see runs/events.ts). */
  log: RunEventLog;
  terminalPromise: Promise<PipelineRun>;
}


const activeRuns = new Map<string, RunHandle>();

/** Runs `onExpire` once `limitMs` after the job starts RUNNING — time spent waiting for a free job slot
 *  doesn't count against a step's limit (a wait for another TensorFlow.js run does: the step is running). Returns a function that stops the clock. */
function startLimitClock(jobId: string, limitMs: number, onExpire: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const begin = () => {
    if (!timer && !stopped) timer = setTimeout(onExpire, limitMs);
  };
  if (useJobStore.getState().jobs[jobId]?.state === "running") begin();
  const unsubscribe = useJobStore.subscribe((state) => {
    if (state.jobs[jobId]?.state === "running") begin();
  });
  return () => {
    stopped = true;
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}

/** How many times a step may be tried when it fails in a way that can pass by itself, and how long the first wait is. */
export const DEFAULT_MAX_ATTEMPTS = DEFAULT_PIPELINE_SETTINGS.retryAttempts;
export const DEFAULT_RETRY_DELAY_MS = DEFAULT_PIPELINE_SETTINGS.retryDelaySeconds * 1000;
const MAX_RETRY_DELAY_MS = 30_000;

export function resolveRetryPolicy(node: PipelineNode): { maxAttempts: number; baseDelayMs: number } {
  const policy = node.retryPolicy;
  const defaults = pipelineSettings();
  return { maxAttempts: policy?.maxAttempts ?? defaults.retryAttempts, baseDelayMs: policy?.baseDelayMs ?? defaults.retryDelaySeconds * 1000 };
}

/** The wait before the next attempt: doubles each time (capped), with a little randomness so that several runs that failed
 *  together don't all come back at the same moment. */
export function retryDelayMs(failedAttempt: number, baseDelayMs: number, random: () => number = Math.random): number {
  const exponential = Math.min(MAX_RETRY_DELAY_MS, baseDelayMs * 2 ** (failedAttempt - 1));
  return Math.round(exponential * (0.75 + random() * 0.5));
}

/** Waits `ms`, in short steps so a cancellation is noticed at once. Resolves false when the run was cancelled meanwhile. */
async function sleepUnlessCancelled(ms: number, handle: { cancelled: boolean }): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (handle.cancelled) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(1, end - Date.now()))));
  }
  return !handle.cancelled;
}

function describeLimit(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  return minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes} min`;
}

/** Whether this tab is executing a run right now — recovery must never touch a run that is alive here. */
export function hasActiveRuns(): boolean {
  return activeRuns.size > 0;
}

/** The runs this tab is executing right now. */
export function listActiveRuns(): { runId: string; projectId: string; definitionId: string }[] {
  return [...activeRuns].map(([runId, handle]) => ({ runId, projectId: handle.projectId, definitionId: handle.definitionId }));
}

export async function startRun(input: StartRunInput): Promise<StartRunResult> {
  const stored = await getRevision(input.revisionId);
  if (!stored) {
    return { ok: false, issues: [{ severity: "error", message: `Revision "${input.revisionId}" not found.` }] };
  }
  if (stored.projectId !== input.projectId) {
    return { ok: false, issues: [{ severity: "error", message: `Revision "${input.revisionId}" belongs to a different project.` }] };
  }

  // The host may know this pipeline is running somewhere else (the desktop: without the Studio), and a second run at the same time would write the same files.
  const gated = await runGateMessage(input.projectId, stored.definitionId);
  if (gated) return { ok: false, issues: [{ severity: "error", message: gated }] };

  // Parameters (§8.4) are resolved at admission, before anything else looks at the steps: the run
  // executes a copy of the revision whose bound settings hold this run's values, and records them.
  // The stored revision is never changed.
  // A replay is of one finished run: it fixes the revision and the parameter values, and cannot also start from a step.
  let replayOf: PipelineRun | undefined;
  if (input.replayOfRunId) {
    if (input.fromNodeId) return { ok: false, issues: [{ severity: "error", message: "A replay can't also start from a step, choose one." }] };
    replayOf = await getRun(input.replayOfRunId);
    if (!replayOf || replayOf.projectId !== input.projectId) return { ok: false, issues: [{ severity: "error", message: "The run to replay wasn't found." }] };
    if (replayOf.revisionId !== stored.id) return { ok: false, issues: [{ severity: "error", message: "That run was of a different revision of this pipeline." }] };
    if (["queued", "validating", "running", "cancelling"].includes(replayOf.status)) return { ok: false, issues: [{ severity: "error", message: "That run hasn't finished." }] };
  }
  const parameters = resolveRunParameters(stored, replayOf ? (replayOf.parameterValues as Record<string, unknown>) : input.parameterValues);
  if (!parameters.ok) return { ok: false, issues: parameters.issues.map((message) => ({ severity: "error" as const, message })) };
  const revision: PipelineRevision = { ...stored, nodes: parameters.nodes };

  const validation = validatePipelineGraph(revision);
  if (!validation.ok || !validation.topoOrder) {
    return { ok: false, issues: validation.issues };
  }

  // The privacy firewall: data does not go to a place with a lower privacy level than its own.
  {
    const { pipelinePrivacyIssues, projectPrivacyLookup } = await import("../privacyFirewall");
    const privacy = pipelinePrivacyIssues(revision.nodes, revision.edges, await projectPrivacyLookup(input.projectId));
    if (privacy.some((i) => i.severity === "error")) return { ok: false, issues: privacy };
  }

  // Each adapter's own validation (§9.1 step 3): config shape and whatever it can check without
  // executing anything. Data-dependent checks (columns, row counts) stay in execute().
  const adapterIssues = await validateNodeConfigs(revision.nodes, revision.edges);
  if (adapterIssues.length > 0) {
    return { ok: false, issues: adapterIssues };
  }

  // Admission-time binding resolution (§9.1 step 2): every node that declares its own binding
  // must resolve *before* anything is scheduled. A node whose adapter self-resolves from its own
  // config (recipeAdapter, today) simply has no binding to check here — see the P1 plan's
  // disclosed seam on this.
  const resolvedInputManifest: Record<string, ArtifactReference> = {};
  const bindingIssues: ValidateIssue[] = [];
  for (const node of revision.nodes) {
    if (!node.binding) continue;
    const resolved = await resolveAssetBinding(node.binding);
    if (!resolved.ok) {
      bindingIssues.push({ severity: "error", message: `Node "${node.id}": ${resolved.message}` });
      continue;
    }
    if (resolved.kind === "dataset") {
      resolvedInputManifest[node.id] = {
        kind: "Dataset",
        projectId: input.projectId,
        assetId: node.binding.assetId,
        versionId: resolved.version.id,
        completeness: "full",
      };
    }
    // A recipeSnapshot binding's provenance was already captured in the revision's own
    // dependencySnapshots at publish time — nothing further to record in the run manifest.
  }
  if (bindingIssues.length > 0) {
    return { ok: false, issues: bindingIssues };
  }

  // A partial run needs a valid earlier result for every step that feeds into the part being re-run.
  let plan: PartialPlan | null = null;
  if (replayOf) {
    const planned = await planReplay({ projectId: input.projectId, run: replayOf, revision });
    if (!planned.ok) return { ok: false, issues: planned.issues.map((message) => ({ severity: "error" as const, message })) };
    plan = planned.plan;
  } else if (input.fromNodeId) {
    const planned = await planPartialRun({ projectId: input.projectId, definitionId: revision.definitionId, revision, fromNodeId: input.fromNodeId });
    if (!planned.ok) return { ok: false, issues: planned.issues.map((message) => ({ severity: "error" as const, message })) };
    plan = planned.plan;
  }

  const ownerResult = await getRunOwnerToken(input.projectId);
  if (!ownerResult.ok) {
    return { ok: false, issues: [{ severity: "error", message: `Cannot start a run: ${ownerResult.reason}.` }] };
  }

  const now = Date.now();
  const runId = newId("pipelinerun");
  const run: PipelineRun = {
    id: runId,
    projectId: input.projectId,
    definitionId: revision.definitionId,
    revisionId: revision.id,
    triggerContext: input.triggerContext ?? { kind: "manual", ...(input.fromNodeId ? { fromNodeId: input.fromNodeId } : {}), ...(replayOf ? { replayOfRunId: replayOf.id, replayOfAt: replayOf.createdAt } : {}) },
    resolvedInputManifest,
    parameterValues: parameters.values,
    runtimeFingerprint: revision.contentHash,
    status: "queued",
    createdAt: now,
    updatedAt: now,
    leaseOwner: getSessionId(),
    fencingToken: ownerResult.token,
    outputRefs: [],
  };
  const nodeRuns: NodeRun[] = revision.nodes.map((node) => ({
    runId,
    nodeId: node.id,
    resolvedInputHashes: {},
    status: "pending",
    attempt: 0,
    outputCommitRefs: [],
  }));

  await input.recordRun?.(runId);
  await createRun(run, nodeRuns);
  // Bounded history: a pipeline keeps its newest runs, so a schedule or many manual runs can't grow storage forever.
  void pruneRunHistory(input.projectId, { keepPerPipeline: pipelineSettings().runsKeptPerPipeline, definitionId: revision.definitionId }).catch(() => {});

  const log = createRunEventLog(runId);
  const trigger = run.triggerContext as { kind?: unknown } | null;
  log.add("run.admitted", { trigger: typeof trigger?.kind === "string" ? trigger.kind : "manual", steps: revision.nodes.length, revisionId: revision.id, ...(input.fromNodeId ? { fromNodeId: input.fromNodeId } : {}), ...(replayOf ? { replayOfRunId: replayOf.id } : {}) });
  const handle: RunHandle = { projectId: input.projectId, definitionId: revision.definitionId, cancelled: false, reuseResults: input.reuseResults !== false, activeJobs: new Map(), pauses: new Map(), abort: new AbortController(), log, terminalPromise: Promise.resolve(run) };
  handle.terminalPromise = driveRun(revision, run, validation.topoOrder, handle, plan);
  activeRuns.set(runId, handle);
  // Counted when the run ends, so "ok" says how it ended. Only the kind of trigger and the result are sent.
  const triggerKind = typeof trigger?.kind === "string" ? trigger.kind : "manual";
  void handle.terminalPromise.then((finished) => track("pipeline_run", { trigger: triggerKind, ok: finished.status === "succeeded" }), () => {});

  return { ok: true, runId };
}

/** Asks a run to stop. A step whose adapter supports cancellation is interrupted immediately; any
 *  other step finishes first and the run stops before the next one. */
export function cancelRun(runId: string): void {
  const handle = activeRuns.get(runId);
  if (!handle || handle.cancelled) return;
  handle.cancelled = true;
  handle.log.add("run.cancel_requested");
  handle.abort.abort();
  for (const [jobId, cancellable] of handle.activeJobs) if (cancellable) cancelJobById(jobId);
  for (const wake of [...handle.pauses.values()]) wake(false);
}

/** Lets a run that stopped at a breakpoint go on. With a step id, only that one; otherwise every step that is stopped. Returns how many it let go. */
export function resumeRun(runId: string, nodeId?: string): number {
  const handle = activeRuns.get(runId);
  if (!handle) return 0;
  const waiting = [...handle.pauses].filter(([id]) => !nodeId || id === nodeId);
  for (const [, wake] of waiting) wake(true);
  return waiting.length;
}

/** The steps of a run that are stopped at a breakpoint right now. */
export function pausedSteps(runId: string): string[] {
  return [...(activeRuns.get(runId)?.pauses.keys() ?? [])];
}

export async function awaitRunTerminal(runId: string): Promise<PipelineRun> {
  const handle = activeRuns.get(runId);
  if (handle) return handle.terminalPromise;
  const run = await getRun(runId);
  if (!run) throw new Error(`Run "${runId}" not found.`);
  return run;
}

async function driveRun(revision: PipelineRevision, run: PipelineRun, topoOrder: string[], handle: RunHandle, plan: PartialPlan | null): Promise<PipelineRun> {
  const nodeById = new Map<string, PipelineNode>(revision.nodes.map((n) => [n.id, n]));
  const incomingDataEdgesByNode = new Map<string, PipelineEdge[]>();
  for (const edge of revision.edges) {
    if (edge.kind !== "data") continue;
    const list = incomingDataEdgesByNode.get(edge.targetNodeId) ?? [];
    list.push(edge);
    incomingDataEdgesByNode.set(edge.targetNodeId, list);
  }

  const nodeStatusById = new Map<string, string>(revision.nodes.map((n) => [n.id, "pending"]));
  const outputRefsByNode = new Map<string, Record<string, ArtifactReference>>();
  const fencingToken = run.fencingToken!;
  const pinned = pinnedContentMap(revision.dependencySnapshots);
  // Run variables: what the steps that set them have set so far. A setting bound to one takes its value when its step starts.
  const declaredVars = declaredVariables(revision.nodes);
  const runVariables: Record<string, ParameterValue> = {};

  let anyRuntimeFailure = false;
  // The scheduler stops handing out steps (a step could not even be marked as running).
  let stopScheduling = false;
  let lostOwnership = false;
  let interruptedByProjectSwitch = false;
  let failureSummary: string | undefined;
  // Quality gates that rejected (node id -> why). The gate itself succeeded; what depends on its
  // decision is withheld, and the run ends "gated" rather than failed.
  const rejectedGates = new Map<string, string>();
  // Steps that succeeded but reported findings; the run then ends "succeeded with warnings".
  let firstWarning: string | undefined;
  // A stop step ended the run: every step that has not started is skipped.
  let stopRequest: { nodeId: string; outcome: "succeeded" | "failed"; message: string } | undefined;
  // Incremental steps that finished with a reading position; it is committed only if the whole run succeeds.
  const watermarkedNodes = new Set<string>();

  const log = handle.log;
  const startedAtByNode = new Map<string, number>();
  const noteFailure = (nodeId: string, message: string) => {
    anyRuntimeFailure = true;
    failureSummary ??= `Node "${nodeId}": ${message}`;
  };
  /** Commits a node's terminal state; flags `lostOwnership` once another session owns the run. */
  const settleNode = async (nodeId: string, status: NodeRun["status"], errorMessage?: string, extra: Partial<NodeRun> = {}): Promise<void> => {
    nodeStatusById.set(nodeId, status);
    const commit = await commitNodeResult(run.id, nodeId, fencingToken, { status, endedAt: Date.now(), errorMessage, ...extra });
    if (!commit.ok && commit.reason === "stale-fencing-token") lostOwnership = true;
    // What the step registered becomes a result only once its own outcome is durably recorded, and is taken back when it failed.
    if (commit.ok) {
      if (status === "succeeded") confirmStepAssets(run.projectId, run.id, nodeId);
      else if (status === "failed" || status === "cancelled" || status === "recovered") rollBackStepAssets(run.projectId, run.id, nodeId);
    }
    if (commit.ok) {
      const type = ({ succeeded: "node.succeeded", recovered: "node.recovered", cached: "node.cached", skipped: "node.skipped", blocked: "node.blocked", failed: "node.failed", cancelled: "node.cancelled", interrupted: "node.interrupted" } as Partial<Record<NodeRun["status"], RunEventType>>)[status];
      const started = startedAtByNode.get(nodeId);
      if (type) {
        log.add(
          type,
          {
            ...(errorMessage ? { reason: errorMessage } : {}),
            ...(status === "succeeded" && started ? { durationMs: Date.now() - started, committed: true } : {}),
            ...(status === "failed" || status === "cancelled" || status === "recovered" ? { rolledBack: true } : {}),
          },
          { nodeId },
        );
      }
    }
  };

  const runningCommit = await commitRunResult(run.id, fencingToken, { status: "running" });
  if (!runningCommit.ok && runningCommit.reason === "stale-fencing-token") lostOwnership = true;

  /** A step failed. With a handler on the step, the run carries on (with its fallback table in the step's place, if it has one); without, the run fails. */
  const failStep = async (nodeId: string, node: PipelineNode, message: string): Promise<void> => {
    const handling = node.onFailure;
    if (!handling || handle.cancelled) {
      noteFailure(nodeId, message);
      await settleNode(nodeId, "failed", message);
      return;
    }
    const outputs: Record<string, ArtifactReference> = {};
    let fallbackNote = "";
    if (handling.fallback) {
      const port = handling.fallback.port ?? portsOf(node.operationId, node.config)?.outputs.find((p) => p.kind === "Dataset")?.name;
      const found = port ? await resolveDatasetVersion(run.projectId, handling.fallback.datasetId, { policy: "latestReady" }) : null;
      if (port && found?.ok) {
        outputs[port] = { kind: "Dataset", projectId: run.projectId, assetId: handling.fallback.datasetId, versionId: found.version.id, completeness: "full", label: "the fallback table" };
        fallbackNote = ` Its fallback table stands in for "${port}".`;
      } else {
        fallbackNote = ` The fallback table could not be used (${found && !found.ok ? found.message : "the step has no table output"}), so what depends on the step is skipped.`;
      }
    }
    const kept = message.slice(0, 500);
    if (handling.messageVariable) runVariables[handling.messageVariable] = kept;
    outputRefsByNode.set(nodeId, outputs);
    firstWarning ??= `Step "${nodeId}" failed and the run carried on: ${message}`;
    await settleNode(nodeId, "recovered", message, {
      outputCommitRefs: Object.values(outputs),
      outputsByPort: outputs,
      note: `Failed, and the run carried on.${fallbackNote}`,
      warnings: [`Failed and the run carried on: ${message}`],
      ...(handling.messageVariable ? { variables: { [handling.messageVariable]: kept } } : {}),
    });
  };

  const processNode = async (nodeId: string): Promise<void> => {
    if (lostOwnership || stopScheduling) return;
    const rawNode = nodeById.get(nodeId)!;
    let node = rawNode;

    if (handle.cancelled) {
      await settleNode(nodeId, "cancelled", "Cancelled before it started.");
      return;
    }

    // Anything in the pipeline that touches datasets or the dataset store is bound to the active
    // project (executeWhileProjectSwitched is declared unsupported) — stop rather than write into
    // whichever project the user has since switched to.
    const activeProjectId = getActiveProjectId();
    if (interruptedByProjectSwitch || (activeProjectId !== null && activeProjectId !== run.projectId)) {
      interruptedByProjectSwitch = true;
      await settleNode(nodeId, "interrupted", "Stopped because the active project changed.");
      return;
    }

    // A stop step ended the run: whatever has not started is not run.
    if (stopRequest) {
      await settleNode(nodeId, "skipped", `Not run: "${stopRequest.nodeId}" stopped the run.`);
      return;
    }

    // A partial run: a step feeding the re-run part hands over what it produced last time, and a step
    // that is neither re-run nor needed is left alone.
    if (plan) {
      const reusedResult = plan.reused.get(nodeId);
      if (reusedResult) {
        outputRefsByNode.set(nodeId, reusedResult.outputs);
        const reason = plan.kind === "replay" ? `Reused what it read in the run on ${new Date(reusedResult.at).toLocaleString()}, a replay keeps its source data.` : `Reused from the run on ${new Date(reusedResult.at).toLocaleString()}, this run started from a later step.`;
        await settleNode(nodeId, "cached", reason, {
          startedAt: Date.now(),
          outputCommitRefs: Object.values(reusedResult.outputs),
          outputsByPort: reusedResult.outputs,
        });
        return;
      }
      if (!plan.inScope.has(nodeId)) {
        await settleNode(nodeId, "skipped", "Not needed for this run, which started from a later step.");
        return;
      }
    }

    const incomingEdges = incomingDataEdgesByNode.get(nodeId) ?? [];
    const adapter = getOperationAdapter(node.operationId);

    // A wire that brings nothing: a gate that rejected, a step that was itself skipped, or a branch that
    // went down its other path (a branch hands its value down ONE output; the rest are simply absent).
    const withheldReason = (edge: PipelineEdge): string | null => {
      if (rejectedGates.has(edge.sourceNodeId)) {
        const gateMessage = rejectedGates.get(edge.sourceNodeId);
        return gateMessage ? `Withheld: a quality gate rejected: ${gateMessage}` : "Skipped because a step it depends on was withheld.";
      }
      const sourceStatus = nodeStatusById.get(edge.sourceNodeId);
      if (sourceStatus === "skipped") return "Skipped because a step it depends on was withheld.";
      if (sourceStatus === "recovered" && !outputRefsByNode.get(edge.sourceNodeId)?.[edge.sourcePort]) return `Skipped because "${edge.sourceNodeId}" failed and has no fallback for its "${edge.sourcePort}" output.`;
      const sourceRole = getOperationAdapter(nodeById.get(edge.sourceNodeId)?.operationId ?? "")?.control?.role;
      if ((sourceRole === "branch" || sourceRole === "optional") && (sourceStatus === "succeeded" || sourceStatus === "cached") && !outputRefsByNode.get(edge.sourceNodeId)?.[edge.sourcePort]) {
        return sourceRole === "branch" ? `Skipped: "${edge.sourceNodeId}" did not take its "${edge.sourcePort}" path.` : `Skipped: "${edge.sourceNodeId}" had nothing new to pass on.`;
      }
      return null;
    };
    const withheld = incomingEdges.map((edge) => ({ edge, reason: withheldReason(edge) })).filter((w): w is { edge: PipelineEdge; reason: string } => w.reason !== null);
    // A merge carries on with whichever inputs arrived; every other step needs all of its inputs.
    const isMerge = adapter?.control?.role === "merge";
    const liveEdges = isMerge ? incomingEdges.filter((edge) => !withheld.some((w) => w.edge === edge)) : incomingEdges;
    if (withheld.length > 0 && (!isMerge || liveEdges.length === 0)) {
      await settleNode(nodeId, "skipped", isMerge ? "Skipped because none of the paths it merges were taken." : withheld[0].reason);
      return;
    }
    const blockedBy = liveEdges.find((edge) => {
      const status = nodeStatusById.get(edge.sourceNodeId);
      return status !== "succeeded" && status !== "cached" && status !== "recovered";
    });
    if (blockedBy) {
      noteFailure(nodeId, `blocked because "${blockedBy.sourceNodeId}" did not succeed.`);
      await settleNode(nodeId, "blocked", `Blocked because "${blockedBy.sourceNodeId}" did not succeed.`);
      return;
    }

    // "Run after": steps that had to finish first though nothing passes between them
    for (const afterId of node.runAfter ?? []) {
      const afterStatus = nodeStatusById.get(afterId);
      if (afterStatus === "succeeded" || afterStatus === "cached" || afterStatus === "recovered") continue;
      if (afterStatus === "skipped") {
        await settleNode(nodeId, "skipped", `Skipped because "${afterId}", which it runs after, was withheld.`);
        return;
      }
      noteFailure(nodeId, `blocked because "${afterId}", which it runs after, did not succeed.`);
      await settleNode(nodeId, "blocked", `Blocked because "${afterId}", which it runs after, did not succeed.`);
      return;
    }

    const inputs: Record<string, ArtifactReference> = {};
    let missingInput: string | null = null;
    for (const edge of liveEdges) {
      const ref = outputRefsByNode.get(edge.sourceNodeId)?.[edge.sourcePort];
      if (!ref) {
        missingInput ??= `"${edge.sourceNodeId}" finished without producing its "${edge.sourcePort}" output.`;
        continue;
      }
      // What a control step hands on was not checked against the next step's input when the pipeline was drawn.
      const sourceNode = nodeById.get(edge.sourceNodeId);
      const sourceKind = portsOf(sourceNode?.operationId ?? "", sourceNode?.config)?.outputs.find((p) => p.name === edge.sourcePort)?.kind;
      const wantedKind = portsOf(node.operationId, node.config)?.inputs.find((p) => p.name === edge.targetPort)?.kind;
      if (sourceKind === "Any" && wantedKind && !portKindsCompatible(ref.kind, wantedKind)) {
        missingInput ??= `The "${edge.targetPort}" input needs a ${wantedKind}, but "${edge.sourceNodeId}" passed on a ${ref.kind}.`;
        continue;
      }
      inputs[edge.targetPort] = ref;
    }
    if (missingInput) {
      noteFailure(nodeId, missingInput);
      await settleNode(nodeId, "failed", missingInput);
      return;
    }

    // Settings bound to a variable take its value now.
    {
      const bound = applyVariableBindings(rawNode, declaredVars, runVariables);
      if (!bound.ok) {
        noteFailure(nodeId, bound.message);
        await settleNode(nodeId, "failed", bound.message);
        return;
      }
      node = bound.node;
    }

    // A breakpoint stops the run before this step, so it can be looked at; the person lets it go on or cancels.
    if (node.breakpoint) {
      const reason = await breakpointReason(node.breakpoint, { projectId: run.projectId, inputs, parameters: run.parameterValues, variables: runVariables });
      if (reason) {
        const waiting = new Promise<boolean>((resolve) => handle.pauses.set(nodeId, resolve));
        await commitNodeResult(run.id, nodeId, fencingToken, { status: "paused", errorMessage: reason });
        nodeStatusById.set(nodeId, "paused");
        log.add("node.paused", { reason }, { nodeId });
        const resumed = await waiting;
        handle.pauses.delete(nodeId);
        if (!resumed || handle.cancelled) {
          await settleNode(nodeId, "cancelled", "Cancelled while stopped at a breakpoint.");
          return;
        }
        log.add("node.resumed", {}, { nodeId });
      }
    }

    // A step that opted in and whose inputs and settings match its last result is not run again.
    let cacheKey: string | null = null;
    if (adapter?.cacheResult && (portsOf(node.operationId, node.config)?.inputs ?? adapter.inputPorts).filter((p) => p.required).every((p) => inputs[p.name])) {
      try {
        // a step that depends on more than its settings and inputs says what (a version, the datasets it joins), or that this time it can't be reused
        const identity = adapter.cacheIdentity ? await adapter.cacheIdentity({ projectId: run.projectId, config: node.config, inputs }) : undefined;
        if (identity === null) throw new Error("not reusable");
        cacheKey = await computeCacheKey({ definitionId: run.definitionId, node, inputs, pinned, pinnedIds: pinnedAssetIds(node), identity });
        const hit = handle.reuseResults ? await lookupCachedResult(run.projectId, run.definitionId, nodeId, cacheKey) : null;
        if (hit) {
          outputRefsByNode.set(nodeId, hit.outputs);
          await settleNode(nodeId, "cached", "Reused the result of an earlier run. Its inputs and settings haven't changed.", { startedAt: Date.now(), outputCommitRefs: Object.values(hit.outputs), outputsByPort: hit.outputs });
          return;
        }
      } catch {
        cacheKey = null; // a broken cache never stops a step from running
      }
    }

    // A step is tried again only when it failed in a way that can pass by itself (a TF.js worker that
    // couldn't start), a bounded number of times, waiting longer each time. Anything else fails at once.
    const retry = resolveRetryPolicy(node);

    attempts: for (let attemptNumber = 1; ; attemptNumber++) {
      const attemptId = `${run.id}:${nodeId}:${attemptNumber}`;
      const startedAt = Date.now();

      const runningNodeCommit = await commitNodeResult(run.id, nodeId, fencingToken, { status: "running", attempt: attemptNumber, startedAt: attemptNumber === 1 ? startedAt : undefined, errorMessage: undefined });
      if (!runningNodeCommit.ok) {
        if (runningNodeCommit.reason === "stale-fencing-token") lostOwnership = true;
        { stopScheduling = true; return; }
      }
      await appendNodeAttempt({ attemptId, runId: run.id, nodeId, attemptNumber, runtimeJobId: attemptId, startedAt, logRefs: [], idempotencyKey: attemptId });
      if (attemptNumber === 1) startedAtByNode.set(nodeId, startedAt);
      log.add("node.started", { attempt: attemptNumber }, { nodeId, attemptId });

      if (handle.cancelled) {
        await settleNode(nodeId, "cancelled", "Cancelled before it started.");
        return;
      }

      try {
        let executeResult: ExecuteResult | undefined;
        if (adapter?.control?.role === "subrun") {
          // A step that runs another pipeline waits for it here, not in a job: the nested run's own steps need the job slots.
          const result = await adapter.execute({
            projectId: run.projectId,
            definitionId: run.definitionId,
            runId: run.id,
            nodeId,
            attemptId,
            config: node.config,
            inputs,
            parameters: run.parameterValues,
            variables: { ...runVariables },
            pinnedAssets: pinned,
            runtimeServices: { openEngine },
            cancellationSignal: handle.abort.signal,
          });
          if (handle.cancelled) {
            // Cancelling this run cancelled the nested one, which is what came back — not a failure of the step.
            await settleNode(nodeId, "cancelled", "Cancelled.");
            return;
          }
          if (!result.ok) throw new Error(result.reason ?? "The nested pipeline did not finish.");
          executeResult = result;
        } else {
          const jobInput: PipelineStepJobInput = {
            ...((run.triggerContext as { agentRunId?: string })?.agentRunId ? { agentRunId: (run.triggerContext as { agentRunId: string }).agentRunId } : {}),
            definitionId: run.definitionId,
            pipelineRunId: run.id,
            nodeId,
            attemptId,
            projectId: run.projectId,
            operationId: node.operationId,
            operationVersion: node.operationVersion,
            config: node.config,
            inputs,
            parameters: run.parameterValues,
            variables: { ...runVariables },
            pinned,
          };
          // The job id is the attempt id, so the UI can find this step's live progress from the node's
          // attempt alone.
          const cancellable = getOperationAdapter(node.operationId)?.capabilities.cancellation === true;
          handle.activeJobs.set(attemptId, cancellable);
          useJobStore.getState().enqueue({
            id: attemptId,
            projectId: run.projectId,
            kind: "pipelineStep",
            title: `Pipeline step: ${node.operationId}`,
            input: jobInput,
          });
          if (handle.cancelled && cancellable) cancelJobById(attemptId);
          // A step's time limit (only steps that can be interrupted have one; admission refuses the rest).
          let timedOut = false;
          const stopLimitClock = node.timeoutMs && cancellable ? startLimitClock(attemptId, node.timeoutMs, () => { timedOut = true; cancelJobById(attemptId); }) : null;
          const job = await awaitJob(attemptId);
          stopLimitClock?.();
          handle.activeJobs.delete(attemptId);

          if (job.state === "cancelled" && timedOut && !handle.cancelled) {
            // Stopped by its own limit, not by a person: the step failed.
            const message = `Stopped after its time limit (${describeLimit(node.timeoutMs!)}).`;
            await failStep(nodeId, node, message);
            return;
          }
          if (job.state === "cancelled") {
            handle.cancelled = true;
            await settleNode(nodeId, "cancelled", "Cancelled.");
            return;
          }
          if (job.state !== "done") {
            const reason = job.error?.message ?? `Pipeline step job for node "${nodeId}" ended in state "${job.state}".`;
            if (job.error?.transient === true && attemptNumber < retry.maxAttempts && !handle.cancelled) {
              // It may pass by itself: say so, wait a little longer each time, and go again — unless a person cancels meanwhile.
              const waitMs = retryDelayMs(attemptNumber, retry.baseDelayMs);
              await appendNodeAttempt({ attemptId, runId: run.id, nodeId, attemptNumber, runtimeJobId: attemptId, startedAt, endedAt: Date.now(), errorClass: "transient", logRefs: [], idempotencyKey: attemptId });
              await commitNodeResult(run.id, nodeId, fencingToken, { status: "retry_wait", attempt: attemptNumber, errorMessage: `Attempt ${attemptNumber} of ${retry.maxAttempts} failed: ${reason} Trying again in ${describeLimit(waitMs)}.` });
              nodeStatusById.set(nodeId, "retry_wait");
              log.add("node.retry_wait", { attempt: attemptNumber, waitMs, error: reason }, { nodeId, attemptId });
              if (await sleepUnlessCancelled(waitMs, handle)) continue attempts;
              await settleNode(nodeId, "cancelled", "Cancelled while waiting to try again.");
              return;
            }
            throw new Error(attemptNumber > 1 ? `${reason} (attempt ${attemptNumber} of ${retry.maxAttempts})` : reason);
          }

          executeResult = (job.resultRefs as { executeResult?: ExecuteResult } | undefined)?.executeResult;
        }
        const outputs = executeResult?.outputs ?? {};
        outputRefsByNode.set(nodeId, outputs);
        if (executeResult?.variables) Object.assign(runVariables, executeResult.variables);
        // a step with a failure handler leaves its message variable empty when it did not fail
        if (node.onFailure?.messageVariable) runVariables[node.onFailure.messageVariable] = "";
        if (executeResult?.gate && !executeResult.gate.approved) {
          rejectedGates.set(nodeId, executeResult.gate.message);
          failureSummary ??= `Quality gate rejected: ${executeResult.gate.message}`;
        }
        const warnings = executeResult?.warnings?.filter(Boolean);
        if (warnings?.length) firstWarning ??= warnings[0];
        if (executeResult?.stopRun) stopRequest ??= { nodeId, ...executeResult.stopRun };
        if (executeResult?.watermark) watermarkedNodes.add(nodeId);
        await settleNode(nodeId, "succeeded", undefined, { outputCommitRefs: Object.values(outputs), outputsByPort: outputs, ...(warnings?.length ? { warnings } : {}), ...(executeResult?.note ? { note: executeResult.note } : {}), ...(executeResult?.watermark ? { watermark: executeResult.watermark } : {}), ...(executeResult?.variables ? { variables: executeResult.variables } : {}) });
        // Counted only for a model this run really made: a reused or cached result never gets here, and a step that kept no model has no "model" output.
        const trained = TRAINING_STEPS[node.operationId];
        if (trained && outputs.model) track("model_trained", { kind: trained, module: "pipelines" });
        if (cacheKey && executeResult?.ok && Object.keys(outputs).length > 0) void storeCachedResult(run.projectId, run.definitionId, nodeId, cacheKey, outputs, run.id).catch(() => {});
        if (lostOwnership) { stopScheduling = true; return; }
      } catch (err) {
        handle.activeJobs.delete(attemptId);
        const message = err instanceof Error ? err.message : String(err);
        if (adapter?.control?.role === "stop") stopRequest ??= { nodeId, outcome: "failed", message };
        await failStep(nodeId, node, message);
      }
      break attempts;
    }
  };

  // The steps go in order; independent branches go at the same time when the settings allow it (at most the job runner's three).
  const parallel = Math.max(1, Math.min(3, pipelineSettings().parallelSteps));
  const waitsFor = new Map<string, string[]>();
  for (const n of revision.nodes) waitsFor.set(n.id, [...new Set([...(incomingDataEdgesByNode.get(n.id) ?? []).map((e) => e.sourceNodeId), ...(n.runAfter ?? [])])]);
  const started = new Set<string>();
  const settledIds = new Set<string>();
  const running = new Map<string, Promise<void>>();
  try {
    while (settledIds.size < topoOrder.length && !lostOwnership && !stopScheduling) {
      for (const id of topoOrder) {
        if (running.size >= parallel) break;
        if (started.has(id) || !(waitsFor.get(id) ?? []).every((dependency) => settledIds.has(dependency))) continue;
        started.add(id);
        running.set(id, processNode(id).finally(() => { running.delete(id); settledIds.add(id); }));
      }
      if (running.size === 0) break;
      await Promise.race(running.values());
    }
  } finally {
    await Promise.allSettled(running.values());
  }

  activeRuns.delete(run.id);

  if (lostOwnership) {
    // A takeover happened mid-flight — this is exactly "a late result from an expired owner must
    // not commit": stop making any further writes and report whatever the run's row now says
    // (written by whichever session actually still owns it).
    return (await getRun(run.id))!;
  }

  const finalStatus: PipelineRunStatus = interruptedByProjectSwitch
    ? "interrupted"
    : handle.cancelled
      ? "cancelled"
      : anyRuntimeFailure
        ? "failed"
        : rejectedGates.size > 0
          ? "gated"
          : firstWarning
            ? "succeeded_with_warnings"
            : "succeeded";
  const outputRefs: ArtifactReference[] = [...outputRefsByNode.values()].flatMap((refs) => Object.values(refs));
  const stoppedEarly = stopRequest?.outcome === "succeeded" ? `Stopped early: ${stopRequest.message}` : undefined;
  // Only a run that completed commits what its incremental steps read; a failed, cancelled or gated run leaves them where they were.
  const committed = finalStatus === "succeeded" || finalStatus === "succeeded_with_warnings";
  await commitRunResult(run.id, fencingToken, {
    status: finalStatus,
    outputRefs,
    failureSummary: failureSummary ?? (finalStatus === "succeeded_with_warnings" ? `Finished with a warning: ${firstWarning}` : stoppedEarly),
    ...(committed && watermarkedNodes.size > 0 ? { watermarkNodeIds: [...watermarkedNodes] } : {}),
  });

  log.add("run.ended", { status: finalStatus, ...(failureSummary ?? (finalStatus === "succeeded_with_warnings" ? firstWarning : stoppedEarly) ? { summary: failureSummary ?? (finalStatus === "succeeded_with_warnings" ? firstWarning : stoppedEarly) } : {}) });
  await log.flush();
  emitPipelineEvent({ kind: "run", projectId: run.projectId, definitionId: run.definitionId, runId: run.id });
  return (await getRun(run.id))!;
}
