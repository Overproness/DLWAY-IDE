"use client";

import { useJobStore } from "./jobStore";
import { advanceThroughput, throughputFields, type ThroughputState } from "./throughput";
import { LIVE_WORK_KINDS, type Job, type JobErrorInfo, type JobHandler, type JobKind } from "./types";

// AbortControllers live here, not in the Zustand store — they aren't JSON-serializable and have
// no business surviving a hydrate() from IDB.
const handlers = new Map<JobKind, JobHandler>();
const controllers = new Map<string, AbortController>();
const throughput = new Map<string, ThroughputState>();
let runningCount = 0;
let maxConcurrent = 3;
let paused = false;
let unsubscribeScheduler: (() => void) | null = null;

export function registerJobHandler(kind: JobKind, handler: JobHandler): void {
  handlers.set(kind, handler);
}

/** Whether a kind of job can run now: its screen has registered what runs it. */
export function hasJobHandler(kind: JobKind): boolean {
  return handlers.has(kind);
}

export function setMaxConcurrentJobs(n: number): void {
  maxConcurrent = Math.max(1, n);
  tick();
}

/** Stops starting new queued jobs; anything already running keeps running to completion. */
export function pauseQueue(): void {
  paused = true;
}

export function resumeQueue(): void {
  paused = false;
  tick();
}

export interface RunnerStats {
  running: number;
  maxConcurrent: number;
  paused: boolean;
}

/** Not reactive on its own — call from a component that already re-renders on job-store changes
 *  (running/maxConcurrent only ever change alongside a job's state transition, which does). */
export function getRunnerStats(): RunnerStats {
  return { running: runningCount, maxConcurrent, paused };
}

/** Subscribes to the job store and starts queued jobs (highest priority, then oldest, first) up
 *  to the concurrency limit whenever the queue changes. Idempotent — a second call is a no-op
 *  that returns the same stop function. */
export function startScheduler(): () => void {
  if (unsubscribeScheduler) return unsubscribeScheduler;
  const unsub = useJobStore.subscribe(() => tick());
  tick();
  unsubscribeScheduler = () => {
    unsub();
    unsubscribeScheduler = null;
  };
  return unsubscribeScheduler;
}

function tick(): void {
  if (paused || runningCount >= maxConcurrent) return;
  const state = useJobStore.getState();
  const queued = state.jobOrder
    .map((id) => state.jobs[id])
    // A queued job that is held (a download after a reload) waits for Resume.
    .filter((j): j is Job => !!j && j.state === "queued" && j.pause !== "paused")
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);

  for (const job of queued) {
    if (runningCount >= maxConcurrent) break;
    void runJob(job);
  }
}

async function runJob(job: Job): Promise<void> {
  const handler = handlers.get(job.kind);
  if (!handler) {
    useJobStore.getState().updateJob(job.id, {
      state: "failed",
      error: { message: `No handler registered for job kind "${job.kind}"`, retryable: false },
    });
    return;
  }

  const controller = new AbortController();
  controllers.set(job.id, controller);
  runningCount++;
  // Synchronous up to here (no await yet) — the state flips to "running" before tick() can be
  // re-entered by anything else in this same microtask, so a job can never be picked up twice.
  useJobStore.getState().updateJob(job.id, { state: "running", attempts: job.attempts + 1 });

  try {
    const resultRefs = await handler({
      job,
      signal: controller.signal,
      report: (progress) => {
        const current = useJobStore.getState().jobs[job.id];
        if (!current) return;
        const next = { ...current.progress, ...progress };
        if (progress.bytesDone !== undefined) {
          const now = Date.now();
          const state = advanceThroughput(throughput.get(job.id), progress.bytesDone, now);
          throughput.set(job.id, state);
          Object.assign(next, throughputFields(state, next.bytesTotal, now));
        }
        useJobStore.getState().updateJob(job.id, { progress: next });
      },
      log: (level, message) => useJobStore.getState().appendLog(job.id, level, message),
    });
    if (controller.signal.aborted) {
      useJobStore.getState().updateJob(job.id, { state: "cancelled" });
    } else {
      useJobStore.getState().updateJob(job.id, { state: "done", resultRefs: resultRefs ?? undefined });
    }
  } catch (err) {
    if (controller.signal.aborted) {
      useJobStore.getState().updateJob(job.id, { state: "cancelled" });
    } else {
      useJobStore.getState().updateJob(job.id, {
        state: "failed",
        error: {
          message: err instanceof Error ? err.message : String(err),
          retryable: isRetryableKind(job.kind),
          ...((err as { transient?: boolean } | null)?.transient === true ? { transient: true } : {}),
          ...((err as { reauth?: JobErrorInfo["reauth"] } | null)?.reauth ? { reauth: (err as { reauth: JobErrorInfo["reauth"] }).reauth } : {}),
        },
      });
    }
  } finally {
    controllers.delete(job.id);
    throughput.delete(job.id);
    const settled = useJobStore.getState().jobs[job.id];
    // A finished job has no rate; keep the byte totals so history can show what was moved.
    if (settled?.progress.bytesPerSec !== undefined) {
      useJobStore.getState().updateJob(job.id, { progress: { ...settled.progress, bytesPerSec: undefined, etaSec: undefined } });
    }
    runningCount--;
    tick();
  }
}

export function cancelJob(id: string): void {
  controllers.get(id)?.abort();
}

/** A pipeline step only means something inside the run that scheduled it (its inputs, its position
 *  in the DAG, its fencing token) — re-running it on its own would write outputs no run knows
 *  about. A failed step is retried by starting a new run. */
export function isRetryableKind(kind: JobKind): boolean {
  return kind !== "pipelineStep" && !LIVE_WORK_KINDS.has(kind);
}

/** Lets a held queued job (a download held by a reload) start. False when it cannot yet, because what runs it is not open (the Data Hub's imports need the Data Hub). */
export function resumeHeldJob(id: string): boolean {
  const job = useJobStore.getState().jobs[id];
  if (!job || job.state !== "queued" || job.pause !== "paused") return false;
  if (!handlers.has(job.kind)) return false;
  useJobStore.getState().updateJob(id, { pause: undefined });
  tick();
  return true;
}

/** Re-queues a failed or cancelled job for another attempt. No-op for any other state. */
export function retryJob(id: string): void {
  const job = useJobStore.getState().jobs[id];
  if (!job || (job.state !== "failed" && job.state !== "cancelled")) return;
  if (!isRetryableKind(job.kind)) return;
  useJobStore.getState().updateJob(id, { state: "queued", error: undefined });
  tick();
}

/** Test-only: clears handlers/controllers/concurrency state between test files. */
export function resetJobRunnerForTests(): void {
  handlers.clear();
  for (const c of controllers.values()) c.abort();
  controllers.clear();
  throughput.clear();
  runningCount = 0;
  maxConcurrent = 3;
  paused = false;
  if (unsubscribeScheduler) unsubscribeScheduler();
}
