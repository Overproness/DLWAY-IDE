// Re-running a pipeline from one step (plan §9.7). The chosen step and everything after it run again;
// each step feeding into them reuses what it produced the last time — but only when that result is
// still valid: the step and EVERYTHING upstream of it have the same settings, the pipeline pinned the
// same graphs, and what it produced still exists. If a needed result can't be reused the run is
// refused with the reason, rather than quietly re-running (and, say, retraining) a step the person
// meant to skip. Steps that are neither re-run nor needed are skipped.

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { stableStringify } from "@/lib/stableStringify";
import { getOperationAdapter } from "../adapters/registry";
import { getRevision } from "../definitions/revisionStore";
import { pinnedAssetIds, pinnedContentMap } from "../assets/pinnedContent";
import { resolveRunParameters } from "../parameters";
import { declaredVariables, lateBindingsOf, SET_VARIABLES_OPERATION } from "../variables";
import { getNodeRuns, queryRunsByProject } from "../runs/store";
import type { ArtifactReference, AssetSnapshot, PipelineEdge, PipelineNode, PipelineRevision, PipelineRun } from "../types";
import { outputsStillExist } from "./resultCache";

export interface ReusedResult {
  outputs: Record<string, ArtifactReference>;
  /** The earlier run whose result is reused, and when it started. */
  runId: string;
  at: number;
}

export interface PartialPlan {
  /** The chosen step and everything after it: these run. */
  inScope: Set<string>;
  /** Steps outside that set that feed into it, with the results they hand over. */
  reused: Map<string, ReusedResult>;
  /** "replay": the source steps hand over what they read in an earlier run, so everything else runs on exactly that data. */
  kind?: "replay";
}

export type PartialPlanResult = { ok: true; plan: PartialPlan } | { ok: false; issues: string[] };

const HISTORY_TO_SEARCH = 20;
const ACTIVE = new Set(["queued", "validating", "running", "cancelling"]);

type GraphView = { nodes: PipelineNode[]; edges: PipelineEdge[]; dependencySnapshots: AssetSnapshot[] };

function dataEdges(edges: PipelineEdge[]): PipelineEdge[] {
  return edges.filter((e) => e.kind === "data");
}

/** The wires plus "run after" as if it were a wire: what decides which steps come before and after which. */
function orderedEdges(view: Pick<GraphView, "nodes" | "edges">): PipelineEdge[] {
  const after: PipelineEdge[] = view.nodes.flatMap((n) => (n.runAfter ?? []).map((id) => ({ sourceNodeId: id, sourcePort: "__after", targetNodeId: n.id, targetPort: "__after", kind: "data" as const })));
  return [...view.edges, ...after];
}

/** Everything reachable from `start` by following edges forwards (or backwards), `start` included. */
function reach(start: string[], edges: PipelineEdge[], direction: "forward" | "backward"): Set<string> {
  const next = new Map<string, string[]>();
  for (const e of dataEdges(edges)) {
    const [from, to] = direction === "forward" ? [e.sourceNodeId, e.targetNodeId] : [e.targetNodeId, e.sourceNodeId];
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length > 0) {
    for (const id of next.get(queue.shift()!) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return seen;
}

/** Whether a step runs another pipeline, or takes what such a step made — its result can change without this pipeline changing. */
function dependsOnNestedPipeline(view: GraphView, nodeId: string): boolean {
  const closure = reach([nodeId], orderedEdges(view), "backward");
  return view.nodes.some((n) => closure.has(n.id) && getOperationAdapter(n.operationId)?.control?.role === "subrun");
}

/** Identifies what a step's result depends on: the step and every step upstream of it — operation,
 *  version and settings — how they connect, and the pinned graphs they read. */
export async function stepSignature(view: GraphView, nodeId: string): Promise<string | null> {
  if (!view.nodes.some((n) => n.id === nodeId)) return null;
  const closure = reach([nodeId], orderedEdges(view), "backward");
  const pinned = pinnedContentMap(view.dependencySnapshots);
  const nodes = view.nodes
    .filter((n) => closure.has(n.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((n) => ({
      id: n.id,
      operationId: n.operationId,
      operationVersion: n.operationVersion,
      config: n.config,
      bindings: n.parameterBindings,
      runAfter: n.runAfter,
      pinned: Object.fromEntries(pinnedAssetIds(n).filter((id) => id in pinned).map((id) => [id, pinned[id]])),
    }));
  const edges = dataEdges(view.edges)
    .filter((e) => closure.has(e.sourceNodeId) && closure.has(e.targetNodeId))
    .map((e) => [e.sourceNodeId, e.sourcePort, e.targetNodeId, e.targetPort].join("\u0000"))
    .sort();
  return hashBlob(new Blob([stableStringify({ v: 1, nodes, edges })], { type: "application/json" }));
}

/** The results a partial run reuses, or why it can't be one. `revision` holds the steps as this run will
 *  execute them (parameter values already applied). */
export async function planPartialRun(input: { projectId: string; definitionId: string; revision: PipelineRevision; fromNodeId: string }): Promise<PartialPlanResult> {
  const { revision, fromNodeId } = input;
  if (!revision.nodes.some((n) => n.id === fromNodeId)) return { ok: false, issues: [`The step "${fromNodeId}" isn't in this pipeline.`] };

  const inScope = reach([fromNodeId], orderedEdges(revision), "forward");
  // a step that sets a variable one of these steps uses runs again too: it costs nothing, and the variable is not left without a value
  const setters = declaredVariables(revision.nodes);
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of revision.nodes) {
      if (!inScope.has(node.id)) continue;
      for (const [, name] of lateBindingsOf(node, setters)) {
        const owner = setters.get(name)!;
        if (!inScope.has(owner)) {
          inScope.add(owner);
          grew = true;
        }
      }
    }
  }
  const feeders = [...new Set(dataEdges(revision.edges).filter((e) => inScope.has(e.targetNodeId) && !inScope.has(e.sourceNodeId)).map((e) => e.sourceNodeId))];
  const reused = new Map<string, ReusedResult>();
  if (feeders.length === 0) return { ok: true, plan: { inScope, reused } };

  const runs = (await queryRunsByProject(input.projectId))
    .filter((r) => r.definitionId === input.definitionId && !ACTIVE.has(r.status))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, HISTORY_TO_SEARCH);
  const revisions = new Map<string, PipelineRevision | undefined>([[revision.id, revision]]);
  const issues: string[] = [];
  const nested = new Set<string>();

  for (const feeder of feeders) {
    if (dependsOnNestedPipeline(revision, feeder)) {
      nested.add(feeder);
      issues.push(feeder);
      continue;
    }
    const wanted = await stepSignature(revision, feeder);
    let found: ReusedResult | null = null;
    for (const run of runs) {
      const nodeRun = (await getNodeRuns(run.id)).find((n) => n.nodeId === feeder);
      if (!nodeRun || (nodeRun.status !== "succeeded" && nodeRun.status !== "cached") || !nodeRun.outputsByPort) continue;

      if (!revisions.has(run.revisionId)) revisions.set(run.revisionId, await getRevision(run.revisionId));
      const earlier = revisions.get(run.revisionId);
      if (!earlier) continue;
      // The earlier run's steps as IT executed them, with the parameter values it used.
      const applied = resolveRunParameters(earlier, run.parameterValues);
      if (!applied.ok) continue;
      if ((await stepSignature({ nodes: applied.nodes, edges: earlier.edges, dependencySnapshots: earlier.dependencySnapshots }, feeder)) !== wanted) continue;
      if (!(await outputsStillExist(input.projectId, nodeRun.outputsByPort))) continue;
      found = { outputs: nodeRun.outputsByPort, runId: run.id, at: run.createdAt };
      break;
    }
    if (found) reused.set(feeder, found);
    else issues.push(feeder);
  }

  if (issues.length > 0) {
    return {
      ok: false,
      issues: issues.map((id) =>
        nested.has(id)
          ? `Step "${id}" runs another pipeline, or depends on one that does. That pipeline can change without this one changing, so its result is never reused, run the whole pipeline first.`
          : `Step "${id}" has no earlier result to reuse. Its settings, or what feeds it, changed since it last ran, or its outputs were removed. Run the whole pipeline first.`,
      ),
    };
  }
  return { ok: true, plan: { inScope, reused } };
}

/**
 * Replaying a finished run on the data it read: every SOURCE step (one nothing feeds into — reading a dataset, fetching a URL,
 * reading a model) hands over exactly what it produced in that run, and every other step runs again. Run on its own the replay
 * therefore does the same work on the same inputs, however much newer data exists by now — and it never re-fetches a URL or
 * re-reads a database. Refused, with the reason, when a source's data from that run is gone.
 *
 * What a replay does NOT freeze: a step that reads more data by its own settings while also taking an input (a recipe that joins
 * another dataset, say) still reads that other data as it is now. `revision` holds the steps as the run executed them.
 */
export async function planReplay(input: { projectId: string; run: PipelineRun; revision: PipelineRevision }): Promise<PartialPlanResult> {
  const { run, revision } = input;
  const fed = new Set(dataEdges(revision.edges).map((e) => e.targetNodeId));
  // a step that only sets variables hands over nothing to replay: it runs again
  const sources = revision.nodes.filter((n) => !fed.has(n.id) && n.operationId !== SET_VARIABLES_OPERATION).map((n) => n.id);
  const inScope = new Set(revision.nodes.map((n) => n.id).filter((id) => !sources.includes(id)));
  if (inScope.size === 0) {
    return { ok: false, issues: ["Every step of this pipeline is a source, nothing reads from another step, so there is no processing to replay. Run it again to read the data as it is now."] };
  }
  const nodeRuns = await getNodeRuns(run.id);
  const reused = new Map<string, ReusedResult>();
  const issues: string[] = [];
  for (const id of sources) {
    const nodeRun = nodeRuns.find((n) => n.nodeId === id);
    if (!nodeRun || (nodeRun.status !== "succeeded" && nodeRun.status !== "cached") || !nodeRun.outputsByPort || Object.keys(nodeRun.outputsByPort).length === 0) {
      issues.push(`Step "${id}" didn't produce anything in that run, so what it read can't be replayed.`);
      continue;
    }
    if (!(await outputsStillExist(input.projectId, nodeRun.outputsByPort))) {
      issues.push(`What step "${id}" read in that run no longer exists (a dataset or version was removed), so the run can't be replayed on it.`);
      continue;
    }
    reused.set(id, { outputs: nodeRun.outputsByPort, runId: run.id, at: run.createdAt });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, plan: { inScope, reused, kind: "replay" } };
}
