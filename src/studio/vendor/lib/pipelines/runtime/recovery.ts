// Interrupted-run recovery: a run the tab was closed or reloaded on stays "running" in storage
// forever unless something settles it. This settles it — conservatively: it never resumes a run and
// never re-invokes an adapter. A step that was running at the time becomes `needs_reconciliation`
// (its real outcome is unknown), with a note naming whatever it had already recorded in the project
// (found by the `pipelineRunId` / `nodeId` every adapter stamps on what it writes — see
// assets/commitProvenance.ts), so nothing a step wrote is silently forgotten and nothing is
// silently duplicated: the user sees "it had already written vN" before deciding to run again.
// What a step registered is "staged" until the run confirms it (settleNode): recovery finishes that
// for steps whose outcome was already recorded (confirm what succeeded, take back what failed) and marks
// what an unfinished step registered as "unconfirmed" — kept, because a long training that got as far as
// registering its model is worth checking, but never presented as a confirmed result.
//
// Only call it where no run can be alive: this tab is the project's leader and has no run of its own
// in flight (see recoverInterruptedRunsSafely).

import { getAllByIndex as idbGetAllByIndex, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getProjectLockState } from "@/lib/project-store";
import { confirmStepAssets, findStepOutputs, markStepAssetsUnconfirmed, rollBackStepAssets } from "../assets/commitProvenance";
import { createRunEventLog, getRunEvents } from "../runs/events";
import { getNodeRuns } from "../runs/store";
import type { NodeRunStatus, PipelineRun, PipelineRunStatus } from "../types";
import { hasActiveRuns } from "./coordinator";

const NON_TERMINAL_RUN_STATUSES = new Set<PipelineRunStatus>(["queued", "validating", "running", "cancelling"]);

function describeWritten(names: string[], unconfirmed = 0): string {
  const shown = names.slice(0, 3).join(", ");
  const never = unconfirmed > 0 ? ` ${unconfirmed === names.length && unconfirmed > 1 ? "All" : unconfirmed} of them ${unconfirmed === 1 ? "was" : "were"} never confirmed by the run, because the step hadn't finished.` : "";
  return `It had already recorded ${names.length} item${names.length === 1 ? "" : "s"} in the project (${shown}${names.length > 3 ? ", …" : ""}); they stay where they are, check them before running again.${never}`;
}

/** What a step had sent to a cloud bucket before the run was cut off, from the project's record of writes (lib/objectStore/writeRecord.ts); empty when nothing. */
async function describeBucketWrites(projectId: string, runId: string, nodeId: string): Promise<string> {
  const { writesOfStep } = await import("@/lib/objectStore/writeRecord");
  const sent = await writesOfStep(projectId, runId, nodeId).catch(() => []);
  if (sent.length === 0) return "";
  const cut = sent.filter((w) => w.status === "sending").length;
  const keys = sent.slice(0, 3).map((w) => w.key).join(", ");
  return ` It had sent ${sent.length} file${sent.length === 1 ? "" : "s"} to ${sent[0].connectionName} (${sent[0].bucket}): ${keys}${sent.length > 3 ? ", …" : ""}${cut > 0 ? `, ${cut} of them cut off while being sent` : ""}. Running it again checks them and does not send the same file twice.`;
}

export async function recoverInterruptedRuns(projectId: string): Promise<void> {
  const db = await openStudioDb();
  const runs = await idbGetAllByIndex<PipelineRun>(db, "pipelineRuns", "by_project", projectId);
  const interrupted = runs.filter((run) => NON_TERMINAL_RUN_STATUSES.has(run.status));

  for (const run of interrupted) {
    const nodeRuns = await getNodeRuns(run.id);
    // The timeline carries on from wherever the run's own events stopped.
    const log = createRunEventLog(run.id, (await getRunEvents(run.id).catch(() => [])).at(-1)?.sequence ?? 0);
    let reconcile = 0;
    for (const nodeRun of nodeRuns) {
      // A "running" node's real outcome is unknown at reload — did it finish? half-commit?
      // needs_reconciliation is exactly the status §9.5 defines for this uncertainty, and this
      // function must never guess by re-invoking the adapter to find out.
      let nextStatus: NodeRunStatus | null = null;
      let errorMessage: string | undefined;
      if (nodeRun.status === "running") {
        nextStatus = "needs_reconciliation";
        reconcile++;
        const unconfirmed = markStepAssetsUnconfirmed(projectId, run.id, nodeRun.nodeId).map((a) => a.name);
        const written = findStepOutputs(projectId, run.id, nodeRun.nodeId).map((a) => a.name);
        errorMessage = `Stopped while running, the tab was closed or reloaded. ${written.length > 0 ? describeWritten(written, unconfirmed.length) : "Nothing it wrote was found in the project."}${await describeBucketWrites(projectId, run.id, nodeRun.nodeId)}`;
        log.add("node.interrupted", { reason: errorMessage }, { nodeId: nodeRun.nodeId });
      } else if (nodeRun.status === "succeeded") {
        // Its outcome was recorded but the run was cut off before the assets were confirmed.
        confirmStepAssets(projectId, run.id, nodeRun.nodeId);
      } else if (nodeRun.status === "failed" || nodeRun.status === "cancelled") {
        rollBackStepAssets(projectId, run.id, nodeRun.nodeId);
      } else if (nodeRun.status === "pending" || nodeRun.status === "ready" || nodeRun.status === "paused") {
        nextStatus = "cancelled";
        errorMessage = "Never started, the run was interrupted first.";
      }
      if (nextStatus) await idbPut(db, "nodeRuns", { ...nodeRun, status: nextStatus, errorMessage: errorMessage ?? nodeRun.errorMessage, endedAt: Date.now() });
    }
    const failureSummary = run.failureSummary ?? `Interrupted, the tab was closed or reloaded while this run was in progress${reconcile > 0 ? `; ${reconcile} step${reconcile === 1 ? " needs" : "s need"} checking` : ""}.`;
    await idbPut(db, "pipelineRuns", { ...run, status: "interrupted", updatedAt: Date.now(), failureSummary });
    log.add("run.ended", { status: "interrupted", summary: failureSummary });
    await log.flush();
  }
}

/** recoverInterruptedRuns, but only where it is safe: this tab must hold the project's lock (another
 *  tab may be the one running it) and have no run of its own in flight. Returns whether it ran. */
export async function recoverInterruptedRunsSafely(projectId: string): Promise<boolean> {
  if (getProjectLockState() !== "leader" || hasActiveRuns()) return false;
  await recoverInterruptedRuns(projectId);
  return true;
}
