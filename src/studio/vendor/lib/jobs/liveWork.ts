"use client";

// Work that runs in the job centre but lives in the page that started it: a search, an explanation. The rows it needs and the callbacks that show its progress are
// in this page's memory, so the job's saved record cannot start it again; the handler finds the work by the job's id, and after a reload (when it is gone) says so.
// What these produce is kept in the project as they go (a search saves after every trial; an explanation is saved when it ends), which is what a reload keeps.

import { useJobStore } from "./jobStore";
import { guardWithBattery } from "@/lib/training/batteryPolicy";
import { PauseGate } from "./pauseGate";
import { registerJobHandler } from "./runner";
import type { Job, JobContext, JobHandler, JobKind } from "./types";

export interface LiveJobContext extends JobContext {
  /** Work that can pause checks this between pieces: `await ctx.pause.hold(ctx.signal)`. */
  pause: PauseGate;
}

export type LiveWork = (ctx: LiveJobContext) => Promise<Record<string, unknown> | void>;

interface Entry {
  run: LiveWork;
  gate: PauseGate;
  stopListening: () => void;
  /** Work that honours its gate: the one the battery watch may pause. */
  pausable: boolean;
}

const works = new Map<string, Entry>();

export interface LiveJobInput {
  projectId: string;
  kind: Extract<JobKind, "explain" | "tune" | "error-analysis">;
  title: string;
  /** What the job is about, for a screen that wants to find its own job again (JSON, not the rows). */
  input?: Record<string, unknown>;
  /** Whether the job centre offers Pause. */
  pausable?: boolean;
  run: LiveWork;
}

function newJobId(kind: string): string {
  return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Queues work to run in the job centre. */
export function enqueueLiveJob(input: LiveJobInput): Job {
  const id = newJobId(input.kind);
  const gate = new PauseGate();
  const stopListening = gate.subscribe(() => {
    useJobStore.getState().updateJob(id, { pause: gate.idle ? "paused" : gate.requested ? "pausing" : undefined });
  });
  works.set(id, { run: input.run, gate, stopListening, pausable: !!input.pausable });
  useJobStore.getState().enqueue({ id, projectId: input.projectId, kind: input.kind, title: input.title, input: input.input ?? {} });
  if (input.pausable) useJobStore.getState().updateJob(id, { pausable: true });
  return useJobStore.getState().jobs[id];
}

export const liveJobHandler: JobHandler = async (ctx) => {
  const entry = works.get(ctx.job.id);
  if (!entry) throw new Error("This was started from a page that has since been reloaded, and its rows went with it. Start it again from its screen.");
  // A search that can pause pauses itself on a low battery (when unplugged, below the set charge) and goes on when the charger is back. Work that cannot pause is not asked to.
  const battery = entry.pausable ? await guardWithBattery(entry.gate, { onMessage: (message) => ctx.log("warn", message) }).catch(() => ({ stop: () => {} })) : { stop: () => {} };
  try {
    return await entry.run({ ...ctx, pause: entry.gate });
  } finally {
    battery.stop();
    entry.stopListening();
    works.delete(ctx.job.id);
    useJobStore.getState().updateJob(ctx.job.id, { pause: undefined });
  }
};

/** Registers the handlers. Safe to call more than once. */
export function registerLiveJobHandlers(): void {
  registerJobHandler("explain", liveJobHandler);
  registerJobHandler("tune", liveJobHandler);
  registerJobHandler("error-analysis", liveJobHandler);
}

/** Asks a pausable job to stop starting new pieces. It finishes the piece it is in. */
export function pauseJob(id: string): void {
  works.get(id)?.gate.request();
}

export function resumeJob(id: string): void {
  works.get(id)?.gate.release();
}

/** Test-only. */
export function resetLiveWorkForTests(): void {
  for (const entry of works.values()) entry.stopListening();
  works.clear();
}
