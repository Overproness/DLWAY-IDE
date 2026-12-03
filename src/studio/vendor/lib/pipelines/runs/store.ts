// Durable persistence for pipelineRuns/nodeRuns/nodeAttempts/runEvents — the run-store analogue
// of lib/jobs/persist.ts, but for durable success history too (Jobs deliberately keeps none —
// confirmed: a "done" job's row is deleted on the next flush — which is exactly why pipeline run
// history needs its own stores rather than reusing `jobs`).

import { get as idbGet, getAll as idbGetAll, getAllByIndex as idbGetAllByIndex, put as idbPut, runTransaction } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { NodeAttempt, NodeRun, PipelineRun, RunEvent } from "../types";

function nodeRunsRangeForRun(runId: string): IDBKeyRange {
  return IDBKeyRange.bound([runId, ""], [runId, "￿"]);
}

export async function createRun(run: PipelineRun, nodeRuns: NodeRun[]): Promise<void> {
  const db = await openStudioDb();
  await runTransaction(db, ["pipelineRuns", "nodeRuns"], (tx) => {
    tx.objectStore("pipelineRuns").put(run);
    for (const nodeRun of nodeRuns) tx.objectStore("nodeRuns").put(nodeRun);
  });
}

export async function getRun(runId: string): Promise<PipelineRun | undefined> {
  const db = await openStudioDb();
  return idbGet<PipelineRun>(db, "pipelineRuns", runId);
}

export async function getNodeRuns(runId: string): Promise<NodeRun[]> {
  const db = await openStudioDb();
  return idbGetAll<NodeRun>(db, "nodeRuns", nodeRunsRangeForRun(runId));
}

export async function appendNodeAttempt(attempt: NodeAttempt): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "nodeAttempts", attempt);
}

/** Every attempt of one step in one run, in order. */
export async function getNodeAttempts(runId: string, nodeId: string): Promise<NodeAttempt[]> {
  const db = await openStudioDb();
  const all = await idbGetAllByIndex<NodeAttempt>(db, "nodeAttempts", "by_run_node", [runId, nodeId]);
  return all.sort((a, b) => a.attemptNumber - b.attemptNumber);
}

export async function appendRunEvent(event: RunEvent): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "runEvents", event);
}

export async function queryRunsByProject(projectId: string): Promise<PipelineRun[]> {
  const db = await openStudioDb();
  return idbGetAllByIndex<PipelineRun>(db, "pipelineRuns", "by_project", projectId);
}

export interface CommitNodeResultOutcome {
  ok: boolean;
  reason?: "stale-fencing-token" | "run-not-found";
}

/**
 * The fencing-token-guarded compare-and-write — the concrete mechanism behind "a late result from
 * an expired owner must not commit" (plan §9.6). Opens ONE readwrite transaction spanning
 * pipelineRuns+nodeRuns, re-reads the run row *inside* that transaction, and only issues the
 * put()s if `expectedFencingToken` still matches — otherwise the transaction completes having
 * written nothing. Deliberately uses raw tx.objectStore(...) request chaining rather than db.ts's
 * higher-level get()/put() helpers: those each open their OWN separate transaction, which would
 * reopen the exact TOCTOU window this function exists to close. Each request's onsuccess
 * synchronously issues the next request, which is what keeps the whole read-check-write chain
 * inside one IndexedDB transaction.
 */
export async function commitNodeResult(
  runId: string,
  nodeId: string,
  expectedFencingToken: number,
  nodeRunPatch: Partial<NodeRun>,
  runPatch?: Partial<PipelineRun>,
): Promise<CommitNodeResultOutcome> {
  const db = await openStudioDb();
  let outcome: CommitNodeResultOutcome = { ok: false, reason: "run-not-found" };

  await runTransaction(db, ["pipelineRuns", "nodeRuns"], (tx) => {
    const runsStore = tx.objectStore("pipelineRuns");
    const nodeRunsStore = tx.objectStore("nodeRuns");

    const runReq = runsStore.get(runId);
    runReq.onsuccess = () => {
      const run = runReq.result as PipelineRun | undefined;
      if (!run) {
        outcome = { ok: false, reason: "run-not-found" };
        return;
      }
      if ((run.fencingToken ?? null) !== expectedFencingToken) {
        outcome = { ok: false, reason: "stale-fencing-token" };
        return;
      }

      const nodeRunReq = nodeRunsStore.get([runId, nodeId]);
      nodeRunReq.onsuccess = () => {
        const existingNodeRun = nodeRunReq.result as NodeRun | undefined;
        if (!existingNodeRun) {
          outcome = { ok: false, reason: "run-not-found" };
          return;
        }
        nodeRunsStore.put({ ...existingNodeRun, ...nodeRunPatch });
        if (runPatch) {
          runsStore.put({ ...run, ...runPatch, updatedAt: Date.now() });
        }
        outcome = { ok: true };
      };
    };
  });

  return outcome;
}

/** Same fencing-guarded compare-and-write as commitNodeResult, but for finalizing the run's own
 *  terminal status without patching any specific NodeRun (used once, at the end of a drive-run
 *  walk). */
export async function commitRunResult(
  runId: string,
  expectedFencingToken: number,
  runPatch: Partial<PipelineRun>,
): Promise<CommitNodeResultOutcome> {
  const db = await openStudioDb();
  let outcome: CommitNodeResultOutcome = { ok: false, reason: "run-not-found" };

  await runTransaction(db, ["pipelineRuns"], (tx) => {
    const runsStore = tx.objectStore("pipelineRuns");
    const runReq = runsStore.get(runId);
    runReq.onsuccess = () => {
      const run = runReq.result as PipelineRun | undefined;
      if (!run) {
        outcome = { ok: false, reason: "run-not-found" };
        return;
      }
      if ((run.fencingToken ?? null) !== expectedFencingToken) {
        outcome = { ok: false, reason: "stale-fencing-token" };
        return;
      }
      runsStore.put({ ...run, ...runPatch, updatedAt: Date.now() });
      outcome = { ok: true };
    };
  });

  return outcome;
}

const ACTIVE_RUN_STATUSES = new Set<PipelineRun["status"]>(["queued", "validating", "running", "cancelling"]);

/** Removes runs and everything recorded under them — node runs, attempts and events. The datasets,
 *  models and other results those runs produced are project assets and are not touched. */
export async function deleteRuns(runIds: string[]): Promise<void> {
  if (runIds.length === 0) return;
  const db = await openStudioDb();
  await runTransaction(db, ["pipelineRuns", "nodeRuns", "nodeAttempts", "runEvents"], (tx) => {
    const runs = tx.objectStore("pipelineRuns");
    const nodeRuns = tx.objectStore("nodeRuns");
    const attempts = tx.objectStore("nodeAttempts");
    const events = tx.objectStore("runEvents");
    for (const runId of runIds) {
      runs.delete(runId);
      nodeRuns.delete(IDBKeyRange.bound([runId, ""], [runId, "\uffff"]));
      // Attempts are found by their (runId, nodeId) index; every node id sorts between "" and U+FFFF.
      const cursor = attempts.index("by_run_node").openKeyCursor(IDBKeyRange.bound([runId, ""], [runId, "\uffff"]));
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        attempts.delete(c.primaryKey);
        c.continue();
      };
      events.delete(IDBKeyRange.bound([runId, 0], [runId, Number.MAX_SAFE_INTEGER]));
    }
  });
}

/** For each incremental step, the newest run that committed its reading position (newest first in `runs`). */
export function watermarkHolders(runs: PipelineRun[]): Set<string> {
  const claimed = new Set<string>();
  const holders = new Set<string>();
  for (const run of runs) {
    if (run.status !== "succeeded" && run.status !== "succeeded_with_warnings") continue;
    for (const nodeId of run.watermarkNodeIds ?? []) {
      if (claimed.has(nodeId)) continue;
      claimed.add(nodeId);
      holders.add(run.id);
    }
  }
  return holders;
}

export interface PruneRunHistoryOptions {
  /** How many of a pipeline's newest runs to keep. */
  keepPerPipeline: number;
  /** Prune only this pipeline; omit to prune every pipeline in the project. */
  definitionId?: string;
}

export interface PrunePlan {
  /** The runs that would be removed. */
  runIds: string[];
  /** How many pipelines they belong to. */
  pipelines: number;
}

/** What pruning would remove, without removing it — the preview a person confirms. */
export async function planRunPrune(projectId: string, options: PruneRunHistoryOptions): Promise<PrunePlan> {
  const runs = (await queryRunsByProject(projectId)).filter((r) => !options.definitionId || r.definitionId === options.definitionId);
  const byPipeline = new Map<string, PipelineRun[]>();
  for (const run of runs) {
    if (ACTIVE_RUN_STATUSES.has(run.status)) continue;
    byPipeline.set(run.definitionId, [...(byPipeline.get(run.definitionId) ?? []), run]);
  }
  const doomed: string[] = [];
  const affected = new Set<string>();
  for (const [definitionId, list] of byPipeline) {
    list.sort((a, b) => b.createdAt - a.createdAt);
    // The run that holds where an incremental step got to is never removed, however old: without it the step would
    // read everything again and hand the rows it already passed on to the steps after it a second time.
    const holders = watermarkHolders(list);
    for (const run of list.slice(Math.max(0, options.keepPerPipeline))) {
      if (holders.has(run.id)) continue;
      doomed.push(run.id);
      affected.add(definitionId);
    }
  }
  return { runIds: doomed, pipelines: affected.size };
}

/** Keeps each pipeline's newest runs and deletes the rest. A run that is still active is never
 *  deleted, and does not count against the limit. Returns how many runs were removed. */
export async function pruneRunHistory(projectId: string, options: PruneRunHistoryOptions): Promise<number> {
  const { runIds } = await planRunPrune(projectId, options);
  await deleteRuns(runIds);
  return runIds.length;
}
