// Pipeline defaults a person can change, kept per browser (like notification preferences): how many runs of a pipeline are kept, how many
// "Clean up history" keeps, how often and how soon a step that failed in a way that can pass by itself is tried again, and what a new schedule
// does about runs it missed. Every value is clamped to a range that makes sense, so a hand-edited or old stored value can't break a run.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";

export interface PipelineSettings {
  /** Runs of one pipeline kept as history; older finished runs are removed when a new run starts. */
  runsKeptPerPipeline: number;
  /** Runs per pipeline that "Clean up history" keeps. */
  cleanUpKeepsRuns: number;
  /** How many times a step that opted into retries is tried, unless its own settings say otherwise. */
  retryAttempts: number;
  /** The first wait before a retry, in seconds; it doubles each time. */
  retryDelaySeconds: number;
  /** What a NEW timed schedule does about a run it missed while the project was closed: run it once, or skip it. */
  catchUp: "once" | "skip";
  /** How many steps of one run may go at the same time when their branches do not depend on each other (1 is one after another). */
  parallelSteps: number;
}

export const DEFAULT_PIPELINE_SETTINGS: PipelineSettings = { runsKeptPerPipeline: 50, cleanUpKeepsRuns: 10, retryAttempts: 3, retryDelaySeconds: 2, catchUp: "once", parallelSteps: 1 };

/** The range each number may take: [min, max]. */
export const PIPELINE_SETTING_LIMITS = {
  runsKeptPerPipeline: [5, 200],
  cleanUpKeepsRuns: [1, 100],
  retryAttempts: [1, 5],
  retryDelaySeconds: [1, 60],
  parallelSteps: [1, 3],
} as const satisfies Record<string, readonly [number, number]>;

function clampInt(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

/** Whatever was stored (or typed), as settings that are safe to use: unknown or out-of-range values fall back or are clamped. */
export function normalizePipelineSettings(raw: unknown): PipelineSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_PIPELINE_SETTINGS;
  return {
    runsKeptPerPipeline: clampInt(r.runsKeptPerPipeline, PIPELINE_SETTING_LIMITS.runsKeptPerPipeline, d.runsKeptPerPipeline),
    cleanUpKeepsRuns: clampInt(r.cleanUpKeepsRuns, PIPELINE_SETTING_LIMITS.cleanUpKeepsRuns, d.cleanUpKeepsRuns),
    retryAttempts: clampInt(r.retryAttempts, PIPELINE_SETTING_LIMITS.retryAttempts, d.retryAttempts),
    retryDelaySeconds: clampInt(r.retryDelaySeconds, PIPELINE_SETTING_LIMITS.retryDelaySeconds, d.retryDelaySeconds),
    catchUp: r.catchUp === "skip" ? "skip" : "once",
    parallelSteps: clampInt(r.parallelSteps, PIPELINE_SETTING_LIMITS.parallelSteps, d.parallelSteps),
  };
}

const KV_KEY = "pipelines.settings";
let current: PipelineSettings = DEFAULT_PIPELINE_SETTINGS;
let loaded = false;
const listeners = new Set<() => void>();

/** The settings as last loaded or saved (the defaults until they are loaded). Synchronous, for the run engine. */
export function pipelineSettings(): PipelineSettings {
  return current;
}

export function subscribePipelineSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: PipelineSettings) {
  current = next;
  for (const listener of [...listeners]) listener();
}

/** Reads the stored settings (once). A browser that refuses storage keeps the defaults. */
export async function loadPipelineSettings(): Promise<PipelineSettings> {
  if (loaded) return current;
  try {
    const db = await openStudioDb();
    const row = await idbGet<{ key: string; value: unknown }>(db, "kv", KV_KEY);
    loaded = true;
    publish(normalizePipelineSettings(row?.value));
  } catch {
    loaded = true;
  }
  return current;
}

/** Changes some settings; what is stored and used is the clamped result. The change applies at once even if the write fails. */
export async function savePipelineSettings(patch: Partial<PipelineSettings>): Promise<PipelineSettings> {
  loaded = true; // an explicit save is the newest word, whatever a pending load finds
  const next = normalizePipelineSettings({ ...current, ...patch });
  publish(next);
  try {
    const db = await openStudioDb();
    await idbPut(db, "kv", { key: KV_KEY, value: next });
  } catch {
    // Kept for this session.
  }
  return next;
}

/** For tests: back to the defaults, as if nothing had been loaded. */
export function resetPipelineSettingsForTests(): void {
  loaded = false;
  current = DEFAULT_PIPELINE_SETTINGS;
  listeners.clear();
}
