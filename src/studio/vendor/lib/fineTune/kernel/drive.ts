// Seeing a LoRA run through, from DLWAY's side: watch it, keep the project's record of it up to date (not on every look: a record is a write of
// the whole project), decide how it ended, and bring its adapter back into the project. The Fine-Tune screen calls this and shows what it
// reports; nothing here knows about React, so it can be tested with a kernel stand-in and a project in memory.

import { sealKernelCapsule } from "@/lib/repro/capsule/kernelRun";
import { AdapterTooLarge, type KernelJob, type KernelJobView, type WatchEnd } from "./job";
import type { KernelProgress } from "./protocol";
import { recordAdapterBundle, recordKernelRunProgress, type KernelOutcome, type KernelRunPatch } from "./records";

export type DriveEnd = {
  /** How the run stands: ended one way or another, or still going (lost contact, or the person stopped watching). */
  outcome: KernelOutcome | "lost" | "detached";
  adapterBundleAssetId: string | null;
  /** Why the adapter was not brought back, when it was not. */
  fetchError: string | null;
  progress: KernelProgress;
};

export interface DriveInput {
  job: KernelJob;
  projectId: string;
  runAssetId: string;
  outputName: string;
  baseModelName: string;
  /** Ends the watching, not the run: the person left the screen, or the page is closing. */
  signal?: AbortSignal;
  /** Reports what the screen should show. `fetching` is set while the adapter is brought back. */
  onView?: (view: KernelJobView, extra: { fetching: { done: number; total: number } | null }) => void;
  /** A pause between the pieces of the adapter: a relay answers a limited number of requests a minute. */
  fetchPauseMs?: number;
  now?: () => number;
  /** How seldom a look that changed nothing important is written into the project. */
  recordEveryMs?: number;
}

const RECORD_EVERY_MS = 20_000;

/** Whether this view differs from what was last written in a way worth a write: a stage or an epoch, as opposed to one more step. */
function worthRecording(last: { stage: string; epochs: number; contact: string } | null, progress: KernelProgress, contact: string): boolean {
  return !last || last.stage !== progress.stage || last.epochs !== progress.epochs.length || last.contact !== contact;
}

export interface BringBackInput {
  job: KernelJob;
  projectId: string;
  runAssetId: string;
  outputName: string;
  baseModelName: string;
  classNames: string[];
  signal?: AbortSignal;
  pauseMs?: number;
  onProgress?: (done: number, total: number) => void;
}

/** Brings the adapter's files from the kernel into the project as an export bundle. Never throws: it says why it could not. */
export async function bringAdapterBack(input: BringBackInput): Promise<{ adapterBundleAssetId: string | null; fetchError: string | null }> {
  try {
    const files = await input.job.fetchAdapter({ signal: input.signal, pauseMs: input.pauseMs, onProgress: input.onProgress });
    const bundle = await recordAdapterBundle({ runAssetId: input.runAssetId, outputName: input.outputName, baseModelName: input.baseModelName, classNames: input.classNames, files }, input.projectId);
    return bundle ? { adapterBundleAssetId: bundle.id, fetchError: null } : { adapterBundleAssetId: null, fetchError: "The adapter could not be kept in the project." };
  } catch (error) {
    const fetchError = error instanceof AdapterTooLarge ? error.message : `The adapter could not be brought back: ${error instanceof Error ? error.message : String(error)} It is still on the kernel, in ${input.job.folder}/output.`;
    return { adapterBundleAssetId: null, fetchError };
  }
}

export async function driveKernelRun(input: DriveInput): Promise<DriveEnd> {
  const { job, projectId, runAssetId } = input;
  const now = input.now ?? Date.now;
  const everyMs = input.recordEveryMs ?? RECORD_EVERY_MS;
  let written: { stage: string; epochs: number; contact: string } | null = null;
  let writtenAt = 0;
  const write = (outcome: KernelOutcome, extra: Partial<Omit<KernelRunPatch, "progress" | "outcome">> = {}) => {
    const { progress } = job.view;
    recordKernelRunProgress(runAssetId, { progress, outcome, stoppedByUser: job.stopRequested, ...extra }, projectId);
    written = { stage: progress.stage, epochs: progress.epochs.length, contact: job.view.contact };
    writtenAt = now();
  };

  const stopListening = job.listen((view) => {
    input.onView?.(view, { fetching: null });
    if (view.progress.finished) return; // the end is written once, below
    if (worthRecording(written, view.progress, view.contact) || now() - writtenAt >= everyMs) write("running", { lost: view.contact === "lost" });
  });

  let end: WatchEnd;
  try {
    end = await job.watch(input.signal);
  } finally {
    stopListening();
  }

  if (end === "lost") {
    write("running", { lost: true });
    return { outcome: "lost", adapterBundleAssetId: null, fetchError: null, progress: job.view.progress };
  }
  if (end === "detached") {
    write("running");
    return { outcome: "detached", adapterBundleAssetId: null, fetchError: null, progress: job.view.progress };
  }

  const { progress } = job.view;
  const failedByEnding = progress.stage === "failed" && job.stopRequested && /It was ended/.test(progress.error?.message ?? "");
  const outcome: KernelOutcome = failedByEnding ? "stopped" : progress.stage === "failed" ? "failed" : progress.result?.stopped ? "stopped" : "done";

  // The adapter comes back when the run saved one. A run that was ended, or failed, has none.
  let adapterBundleAssetId: string | null = null;
  let fetchError: string | null = null;
  if (outcome !== "failed" && progress.files && progress.files.length > 0 && end === "finished") {
    ({ adapterBundleAssetId, fetchError } = await bringAdapterBack({
      job,
      projectId,
      runAssetId,
      outputName: input.outputName,
      baseModelName: input.baseModelName,
      classNames: progress.classNames,
      signal: input.signal,
      pauseMs: input.fetchPauseMs,
      onProgress: (done, total) => input.onView?.(job.view, { fetching: { done, total } }),
    }));
  }
  input.onView?.(job.view, { fetching: null });
  write(outcome, { adapterBundleAssetId, fetchError, filesOnKernel: true });
  // The record of the run is complete: write its capsule. A run without one is still a run.
  await sealKernelCapsule(runAssetId, projectId).catch(() => null);
  return { outcome, adapterBundleAssetId, fetchError, progress };
}
