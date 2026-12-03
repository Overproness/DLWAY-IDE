// The run's timeline: what the coordinator did, in order — admitted, each step started / retried / settled,
// cancel asked, run ended. Written as it happens (so a run a reload cut off still shows how far it got) and read
// back by run details. Diagnostic only: a failure to write an event never affects the run, and the current
// state of a run and its steps stays in the run and node records.

import { getAll as idbGetAll } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { appendRunEvent } from "./store";
import type { RunEvent } from "../types";

export type RunEventType =
  | "run.admitted"
  | "run.cancel_requested"
  | "run.ended"
  | "node.started"
  | "node.retry_wait"
  | "node.paused"
  | "node.resumed"
  | "node.recovered"
  | "node.succeeded"
  | "node.cached"
  | "node.skipped"
  | "node.blocked"
  | "node.failed"
  | "node.cancelled"
  | "node.interrupted";

export interface RunEventLog {
  /** Records an event. Never throws and never waits for the write. */
  add(type: RunEventType, payload?: Record<string, unknown>, where?: { nodeId?: string; attemptId?: string }): void;
  /** Resolves once everything added so far is written (or failed to be). */
  flush(): Promise<void>;
}

/** An in-order log for one run. Sequence numbers continue from `startAt`. */
export function createRunEventLog(runId: string, startAt = 0): RunEventLog {
  let sequence = startAt;
  // Writes are chained so they land in the order they were added, and one failing doesn't stop the next.
  let chain: Promise<void> = Promise.resolve();
  return {
    add(type, payload = {}, where = {}) {
      const event: RunEvent = { runId, sequence: ++sequence, timestamp: Date.now(), type, payload, ...(where.nodeId ? { nodeId: where.nodeId } : {}), ...(where.attemptId ? { attemptId: where.attemptId } : {}) };
      chain = chain.then(() => appendRunEvent(event)).catch(() => {});
    },
    flush: () => chain,
  };
}

/** Every event of one run, oldest first. */
export async function getRunEvents(runId: string): Promise<RunEvent[]> {
  const db = await openStudioDb();
  const events = await idbGetAll<RunEvent>(db, "runEvents", IDBKeyRange.bound([runId, 0], [runId, Number.MAX_SAFE_INTEGER]));
  return events.sort((a, b) => a.sequence - b.sequence);
}

/** One line for an event, in words. `nameOf` turns a step id into the name shown in the editor. */
export function describeRunEvent(event: RunEvent, nameOf: (nodeId: string) => string = (id) => id): string {
  const step = event.nodeId ? nameOf(event.nodeId) : "";
  const p = event.payload;
  const text = (key: string) => (typeof p[key] === "string" ? (p[key] as string) : "");
  switch (event.type) {
    case "run.admitted": {
      const start = text("fromNodeId") ? `, starting from ${nameOf(text("fromNodeId"))}` : "";
      return `Run started (${text("trigger") || "manual"}${start}) · ${typeof p.steps === "number" ? `${p.steps} step${p.steps === 1 ? "" : "s"}` : "no steps"}`;
    }
    case "run.cancel_requested":
      return "Cancel requested";
    case "run.ended":
      return `Run ${text("status").replace(/_/g, " ") || "ended"}${text("summary") ? `: ${text("summary")}` : ""}`;
    case "node.started":
      return `${step} started${typeof p.attempt === "number" && p.attempt > 1 ? ` (attempt ${p.attempt})` : ""}`;
    case "node.retry_wait":
      return `${step} failed in a way that may pass, trying again${typeof p.waitMs === "number" ? ` in ${p.waitMs < 1000 ? `${p.waitMs} ms` : `${Math.round(p.waitMs / 1000)} s`}` : ""}${text("error") ? `: ${text("error")}` : ""}`;
    case "node.succeeded":
      return `${step} succeeded${typeof p.durationMs === "number" ? ` in ${p.durationMs < 1000 ? `${p.durationMs} ms` : `${(p.durationMs / 1000).toFixed(1)} s`}` : ""}${p.committed === true ? " · its results were kept" : ""}`;
    case "node.cached":
      return `${step} reused an earlier result`;
    case "node.skipped":
      return `${step} skipped${text("reason") ? `: ${text("reason")}` : ""}`;
    case "node.blocked":
      return `${step} blocked${text("reason") ? `: ${text("reason")}` : ""}`;
    case "node.failed":
      return `${step} failed${text("reason") ? `: ${text("reason")}` : ""}${p.rolledBack === true ? " · what it had written was taken back" : ""}`;
    case "node.cancelled":
      return `${step} cancelled${p.rolledBack === true ? " · what it had written was taken back" : ""}`;
    case "node.interrupted":
      return `${step} interrupted${text("reason") ? `: ${text("reason")}` : ""}`;
    default:
      return event.type;
  }
}
