"use client";

import { getAllByIndex, bulkPut, del } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { useJobStore } from "./jobStore";
import { hasJobHandler } from "./runner";
import { JOB_LOG_RING_SIZE, LIVE_WORK_KINDS, isDownloadJob, type Job } from "./types";

const PERSISTED_STATES = new Set<Job["state"]>(["queued", "running", "failed"]);
/** Above this, an input is not kept: it would be read back whole at every open. */
const MAX_INPUT_CHARS = 512 * 1024;

/**
 * Whether a job can be kept across a reload: its input is plain data (text, numbers, lists, plain objects). An input that holds a function (the files a dropped folder is read
 * from), a File or a Blob (a file someone dropped) cannot be run again from a saved record, and storing a file would copy it into the browser's database, so such a job is not
 * kept: it is simply gone after a reload, as it always was.
 */
export function isPersistableJob(job: Pick<Job, "input">): boolean {
  let chars = 0;
  const plain = (value: unknown, depth: number): boolean => {
    if (depth > 12) return false;
    if (value === null || value === undefined) return true;
    const type = typeof value;
    if (type === "string") return (chars += (value as string).length) <= MAX_INPUT_CHARS;
    if (type === "number" || type === "boolean") return true;
    if (type !== "object") return false; // a function, a symbol, a bigint
    if (Array.isArray(value)) return value.every((item) => plain(item, depth + 1));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false; // a File, a Blob, a Map, a class
    return Object.values(value as Record<string, unknown>).every((item) => plain(item, depth + 1));
  };
  return plain(job.input, 0);
}
const DEBOUNCE_MS = 500;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
const pendingIds = new Set<string>();
let writeChain: Promise<void> = Promise.resolve();

function scheduleFlush(): void {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flush();
  }, DEBOUNCE_MS);
}

async function flush(): Promise<void> {
  const ids = [...pendingIds];
  pendingIds.clear();
  if (ids.length === 0) return;
  writeChain = writeChain.then(async () => {
    const db = await openStudioDb();
    const state = useJobStore.getState();
    const toPut: Job[] = [];
    const toDelete: string[] = [];
    for (const id of ids) {
      const job = state.jobs[id];
      // Agent recovery needs terminal receipts even if the tab closes before its next step save.
      if (job && (PERSISTED_STATES.has(job.state) || job.id.startsWith("studio-agent:")) && isPersistableJob(job)) toPut.push(job);
      else toDelete.push(id);
    }
    // One at a time when the batch is refused, so one job that cannot be stored does not keep the others from being kept.
    if (toPut.length > 0) await bulkPut(db, "jobs", toPut).catch(async () => {
      for (const job of toPut) await bulkPut(db, "jobs", [job]).catch(() => {});
    });
    for (const id of toDelete) await del(db, "jobs", id).catch(() => {});
  });
  await writeChain;
}

/** Test/boot-flush hook — forces any pending debounced write to complete now. */
export async function flushPendingJobWrites(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  await flush();
}

/** Loads this project's persisted (queued/running/failed) jobs from IDB, demotes any that were
 *  "running" to "failed"+retryable (a mid-worker job can't be resumed — pretending otherwise is
 *  worse than an honest retry button), merges them into the store, then subscribes to persist
 *  future changes. Returns an unsubscribe function. */
export async function initJobPersistence(projectId: string): Promise<() => void> {
  const db = await openStudioDb();
  const range = IDBKeyRange.bound([projectId, ""], [projectId, "￿"]);
  const stored = await getAllByIndex<Job>(db, "jobs", "by_project_state", range);

  const now = Date.now();
  const recovered = stored.map((job) => {
    // A pipeline step is never resumed or re-run outside the run that scheduled it: that run is
    // marked interrupted at boot (pipelines/runtime/recovery.ts), and re-running the step alone
    // would publish outputs nothing accounts for.
    if (job.kind === "pipelineStep" && (job.state === "running" || job.state === "queued")) {
      return { ...job, state: "failed" as const, error: { message: "Interrupted by reload", retryable: false }, updatedAt: now };
    }
    // A search or an explanation lives in the page that started it: nothing is left to run again, so it is shown as interrupted and started afresh (a search is continued from its saved trials).
    if (LIVE_WORK_KINDS.has(job.kind) && (job.state === "running" || job.state === "queued")) {
      return { ...job, state: "failed" as const, pause: undefined, error: { message: "Interrupted by reload. Start it again from its screen; a search is continued from the trials it saved.", retryable: false }, updatedAt: now };
    }
    // A download keeps the parts it fetched, so it is held rather than failed, and waits for the person: a reload should not start a large download by itself, nor make it start again.
    if (isDownloadJob(job) && (job.state === "running" || job.state === "queued")) {
      if (job.pause === "paused" && job.state === "queued") return job;
      const note = { timestamp: now, level: "info" as const, message: "Held when the page was reloaded. Resume carries on from the last whole part; what was already downloaded is not fetched again." };
      return { ...job, state: "queued" as const, pause: "paused" as const, error: undefined, logs: [...job.logs, note].slice(-JOB_LOG_RING_SIZE), updatedAt: now };
    }
    // A queued job whose screen has not registered what runs it yet (the Data Hub's imports, before the Data Hub is opened) is held, not failed for want of it.
    if (job.state === "queued" && job.pause !== "paused" && !hasJobHandler(job.kind)) {
      const note = { timestamp: now, level: "info" as const, message: "Held when the page was reloaded, because what runs it was not open yet. Resume runs it." };
      return { ...job, pause: "paused" as const, logs: [...job.logs, note].slice(-JOB_LOG_RING_SIZE), updatedAt: now };
    }
    return job.state === "running"
      ? { ...job, state: "failed" as const, error: { message: "Interrupted by reload", retryable: true }, updatedAt: now }
      : job;
  });
  useJobStore.getState().hydrate(recovered);
  const recoveredIds = recovered.filter((j, i) => j !== stored[i]).map((j) => j.id);
  if (recoveredIds.length > 0) {
    // The demotion itself is a state change that must be persisted, not just held in memory.
    for (const id of recoveredIds) pendingIds.add(id);
    scheduleFlush();
  }

  return useJobStore.subscribe((state, prevState) => {
    if (state.jobs === prevState.jobs) return;
    for (const id of state.jobOrder) {
      if (state.jobs[id] !== prevState.jobs[id]) pendingIds.add(id);
    }
    for (const id of prevState.jobOrder) {
      if (!(id in state.jobs)) pendingIds.add(id); // removed — needs a delete, not a put
    }
    if (pendingIds.size > 0) scheduleFlush();
  });
}
