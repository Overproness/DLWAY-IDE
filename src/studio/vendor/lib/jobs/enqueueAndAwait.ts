// useJobStore's enqueue() is synchronous and returns immediately; completion is only observable
// by watching the store for that job id's state becoming terminal. This is the missing awaitable
// wrapper — generic Jobs-system infra, no pipelines-specific knowledge, usable by anything that
// wants to enqueue a job and wait for its result.

import { useJobStore, type EnqueueInput } from "./jobStore";
import { cancelJob } from "./runner";
import type { Job } from "./types";

const TERMINAL_STATES = new Set<Job["state"]>(["done", "failed", "cancelled"]);

/** Resolves once `jobId`'s state becomes terminal (done/failed/cancelled). Never rejects — the
 *  caller inspects the returned Job's `.state`/`.error`. Resolves immediately if already terminal. */
export function awaitJob(jobId: string): Promise<Job> {
  return new Promise((resolve) => {
    const existing = useJobStore.getState().jobs[jobId];
    if (existing && TERMINAL_STATES.has(existing.state)) {
      resolve(existing);
      return;
    }
    const unsubscribe = useJobStore.subscribe((state) => {
      const job = state.jobs[jobId];
      if (job && TERMINAL_STATES.has(job.state)) {
        unsubscribe();
        resolve(job);
      }
    });
  });
}

export function enqueueJobAndAwait(input: EnqueueInput): Promise<Job> {
  const job = useJobStore.getState().enqueue(input);
  return awaitJob(job.id);
}

/** Cancels a job in any pre-terminal state. cancelJob() alone only aborts a job that is already
 *  running; a queued job has nothing to abort and would otherwise start later. */
export function cancelJobById(jobId: string): void {
  const job = useJobStore.getState().jobs[jobId];
  if (!job || TERMINAL_STATES.has(job.state)) return;
  if (job.state === "queued") useJobStore.getState().updateJob(jobId, { state: "cancelled" });
  else cancelJob(jobId);
}
