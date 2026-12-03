import { assertDatasetAvailable } from "@/lib/dataHub/dependencies";
// Training runs waiting their turn.
//
// A browser has one TF.js runner and one GPU budget (lib/runtime/tfjsLease.ts, the Code editor's single
// worker), so two trainings cannot truly run at once. What a person wants from "train these two models
// on these two versions" is to ask for both now and come back to both — that is what this is. An entry
// is a complete description of one run, copied when it was asked for: the design as it was then, the
// settings, and which version of which dataset. When the runner is free the next entry for the open
// project is handed to it exactly as the Train button would hand it, and the run is bound to the
// entry's project, design and dataset version (lib/ml/runContext.ts) like any other.
//
// What waits here is a list of things not yet done, not progress. The runs that were waiting when the page closed are kept (in this browser's storage) and come back "held": listed, but
// not started. Nothing trains until the person says so (Start in the bar on the canvas, or in the Runs tab), because a run that begins by itself on opening the project, hours later, on
// a dataset that may have changed, is not what anyone asked for. A run that was already going when the page closed is not kept here: its progress is a saved checkpoint, which has its own Resume.
// A run that finishes is kept the usual way — as a `trainingRun` and a model in its project.
//
// Entries run one project at a time: the runner reads the open project's datasets and writes its model
// folder, so an entry for another project waits until that project is open again.

import { useSyncExternalStore } from "react";
import { readDatasetVersionSource } from "@/lib/dataHub/versionSource";
import { toBuilderDataset } from "@/lib/ml/builderDataset";
import { getKeptModel, subscribeKeptModel } from "@/lib/ml/modelSaving";
import { readSavedModel } from "@/lib/ml/readSavedModel";
import { builderRunContext, type DesignSnapshot } from "@/lib/ml/runContext";
import { asSeed } from "@/lib/repro/seed";
import { startFor } from "@/lib/repro/capsule/builder";
import type { CapsuleStart } from "@/lib/repro/capsule/schema";
import { getActiveProjectId, getProjectAssets, subscribeProject } from "@/lib/project-store";
import { isClassicalGraph } from "@/components/studio/builder/classicalCodeGenerator";
import { currentHolders, subscribeTfjsLease } from "@/lib/runtime/tfjsLease";
import { ensureRunner, getRunConsole, runGeneratedCode, subscribeRunConsole } from "./runConsole";
import type { TrainingSettings } from "@/components/studio/builder/types";

export type QueueStatus = "queued" | "starting" | "running" | "failed" | "cancelled" | "held";

export interface QueuedTraining {
  id: string;
  projectId: string;
  /** What the list shows, e.g. "iris-net on v1". */
  label: string;
  /** The name the model is saved under (already named for its dataset version when that is not the current one). */
  modelName: string;
  modelGraphId: string | null;
  /** The graph and settings as they were when the run was asked for. */
  design: DesignSnapshot;
  datasetId: string;
  datasetName: string | null;
  versionId: string;
  versionNumber: number | null;
  currentVersionNumber: number | null;
  status: QueueStatus;
  /** Why it failed or stopped. */
  reason?: string;
  enqueuedAt: number;
  startedAt?: number;
  /** Times the editor was handed this run and did not take it. */
  attempts?: number;
  /** A run that does an earlier run again (M4, Verify): the run it repeats, and the script that run kept, which is run as it is. Without a script (a run that kept none) it is today's code. */
  verify?: { of: string; code?: string; /** A pipeline's step trains only on rows that have these values. */ dropRowsWithout?: string[] };
}

export type NewQueuedTraining = Omit<QueuedTraining, "id" | "status" | "reason" | "enqueuedAt" | "startedAt" | "attempts">;

const MAX_HAND_OVER_ATTEMPTS = 3;
/** How long after a run ends to wait for its model to be reported kept, before calling the run a failure. */
let keptGraceMs = 4000;

const EMPTY: QueuedTraining[] = [];
let entries: QueuedTraining[] = EMPTY;
const listeners = new Set<() => void>();

// ── Kept across a reload ───────────────────────────────────────────────

export const TRAINING_QUEUE_KEY = "dlway:training-queue";
/** A list bigger than this is not kept (a browser's storage is small, and a failed write must not break asking for a run). */
const MAX_KEPT_BYTES = 2 * 1024 * 1024;

interface KeptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
let keptStorage: KeptStorage | null | undefined;
function storageNow(): KeptStorage | null {
  if (keptStorage !== undefined) return keptStorage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Writes down the runs that are still to do. A run that is going, failed or stopped is not part of what comes back. */
function persist(): void {
  const store = storageNow();
  if (!store) return;
  try {
    const waiting = entries.filter((entry) => entry.status === "queued" || entry.status === "starting" || entry.status === "held");
    if (waiting.length === 0) return void store.removeItem(TRAINING_QUEUE_KEY);
    const text = JSON.stringify(waiting.map((entry) => ({ ...entry, status: "held", startedAt: undefined, attempts: undefined, reason: undefined })));
    if (text.length > MAX_KEPT_BYTES) return;
    store.setItem(TRAINING_QUEUE_KEY, text);
  } catch {
    // Not kept this time.
  }
}

let restored = false;
/** Brings back what the last visit left, held. Once per page. */
function restore(): void {
  if (restored) return;
  restored = true;
  const store = storageNow();
  if (!store) return;
  try {
    const parsed = JSON.parse(store.getItem(TRAINING_QUEUE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return;
    const have = new Set(entries.map((entry) => entry.id));
    const back = parsed.filter((item): item is QueuedTraining => !!item && typeof item === "object" && typeof (item as QueuedTraining).id === "string" && typeof (item as QueuedTraining).projectId === "string" && !!(item as QueuedTraining).design && !have.has((item as QueuedTraining).id)).map((item) => ({ ...item, status: "held" as const }));
    if (back.length > 0) entries = [...back, ...entries];
  } catch {
    // Unreadable: nothing comes back.
  }
}

function commit(next: QueuedTraining[]): void {
  entries = next;
  persist();
  for (const listener of [...listeners]) listener();
}
function patch(id: string, change: Partial<QueuedTraining>): void {
  if (!entries.some((entry) => entry.id === id)) return;
  commit(entries.map((entry) => (entry.id === id ? { ...entry, ...change } : entry)));
}
const find = (id: string) => entries.find((entry) => entry.id === id);

export const getTrainingQueue = (): QueuedTraining[] => {
  restore();
  return entries;
};

export function subscribeTrainingQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The waiting, running and failed entries, across projects (a view picks its own project's). */
export function useTrainingQueue(): QueuedTraining[] {
  return useSyncExternalStore(subscribeTrainingQueue, getTrainingQueue, () => EMPTY);
}

// ── Asking ───────────────────────────────────────────────────────────────────

let counter = 0;

/** Adds a run to the end of the queue, and starts it if the runner is free. */
export function enqueueTraining(input: NewQueuedTraining): QueuedTraining {
  restore();
  const entry: QueuedTraining = { ...input, id: `queued-${Date.now().toString(36)}-${++counter}`, status: "queued", enqueuedAt: Date.now() };
  commit([...entries, entry]);
  wire();
  pumpTrainingQueue();
  return entry;
}

/** Takes a run that has not started yet out of the queue. A run that is going is stopped with the run's Stop button. */
export function cancelQueuedTraining(id: string): boolean {
  const entry = find(id);
  if (!entry || (entry.status !== "queued" && entry.status !== "starting" && entry.status !== "held")) return false;
  commit(entries.filter((candidate) => candidate.id !== id));
  return true;
}

/** Removes a failed or stopped entry from the list. */
export function dismissQueuedTraining(id: string): boolean {
  const entry = find(id);
  if (!entry || (entry.status !== "failed" && entry.status !== "cancelled")) return false;
  commit(entries.filter((candidate) => candidate.id !== id));
  return true;
}

/** Empties a project's waiting entries. A run already going is left alone. */
export function clearTrainingQueue(projectId: string): number {
  const waiting = entries.filter((entry) => entry.projectId === projectId && (entry.status === "queued" || entry.status === "held" || entry.status === "failed" || entry.status === "cancelled"));
  if (waiting.length === 0) return 0;
  const gone = new Set(waiting.map((entry) => entry.id));
  commit(entries.filter((entry) => !gone.has(entry.id)));
  return waiting.length;
}

/** The runs kept from the last visit that are waiting for the person's say-so. */
export function heldTrainingFor(list: readonly QueuedTraining[], projectId: string | null): QueuedTraining[] {
  return projectId ? list.filter((entry) => entry.status === "held" && entry.projectId === projectId) : [];
}

/** The person said go: the project's held runs join the queue, in the order they were asked for. Returns how many. */
export function startHeldTraining(projectId: string): number {
  const held = heldTrainingFor(entries, projectId);
  if (held.length === 0) return 0;
  const go = new Set(held.map((entry) => entry.id));
  commit(entries.map((entry) => (go.has(entry.id) ? { ...entry, status: "queued" as const, enqueuedAt: Date.now() } : entry)));
  wire();
  pumpTrainingQueue();
  return held.length;
}

/** The person said no: the project's held runs are dropped. Returns how many. */
export function discardHeldTraining(projectId: string): number {
  const held = heldTrainingFor(entries, projectId);
  if (held.length === 0) return 0;
  const gone = new Set(held.map((entry) => entry.id));
  commit(entries.filter((entry) => !gone.has(entry.id)));
  return held.length;
}

// ── Running ──────────────────────────────────────────────────────────────────

let wired = false;
/** Looks again whenever the runner is freed or another project is opened. Set up once, when there is first something to wait for. */
function wire(): void {
  if (wired || typeof window === "undefined") return;
  wired = true;
  subscribeRunConsole(() => pumpTrainingQueue());
  subscribeProject(() => pumpTrainingQueue());
}

/** True while this module is starting an entry or waiting for one to end. */
let driving = false;

/** Starts the next waiting entry of the open project, if the runner is free. Safe to call at any time. */
export function pumpTrainingQueue(): void {
  if (driving || getRunConsole().running) return;
  const projectId = getActiveProjectId();
  const next = entries.find((entry) => entry.status === "queued" && entry.projectId === projectId);
  if (!next) return;
  driving = true;
  void drive(next).finally(() => {
    driving = false;
    pumpTrainingQueue();
  });
}

const isErrorLine = (line: string) => !line.includes("Stopped by user") && /^\[error\]|^(?:Uncaught\s+)?[A-Za-z]*(?:Error|Exception): |^Traceback \(most recent call last\)/.test(line);

function runEnded(runId: number): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      const console = getRunConsole();
      if (console.runId !== runId || !console.running) {
        stop();
        resolve();
      }
    };
    const stop = subscribeRunConsole(check);
    check();
  });
}

/** How long a run waits for a pipeline step that holds TensorFlow.js, before the entry goes back to the queue. */
const LEASE_WAIT_MS = 120_000;

/**
 * Resolves when no pipeline step holds TensorFlow.js. A run that has just ended is followed at once by scoring the model it made (a pipeline step, which takes the lease): starting the
 * next run in that moment is refused by the runner ("a pipeline is using TensorFlow.js right now"), and the entry used to fail with that sentence. Resolves false if it is still held after
 * `timeoutMs`.
 */
export function pipelineLeaseFree(timeoutMs = LEASE_WAIT_MS): Promise<boolean> {
  const busy = () => currentHolders().some((holder) => holder.user === "pipeline");
  if (!busy()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const stop = subscribeTfjsLease(() => {
      if (!busy()) done(true);
    });
    const timer = setTimeout(() => done(!busy()), timeoutMs);
  });
}

/** Whether the model of run `runId` is reported kept, waiting a moment for a report still on its way. */
function keptSoon(runId: number): Promise<boolean> {
  const there = () => {
    const kept = getKeptModel();
    return !!kept && kept.runId === runId;
  };
  if (there()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const stop = subscribeKeptModel(() => there() && done(true));
    const timer = setTimeout(() => done(false), keptGraceMs);
  });
}

/** A classical model keeps no TensorFlow.js model to be noted: its run's record, made after the fit is scored, is what says it was kept. */
function classicalKept(entry: QueuedTraining, since: number): Promise<boolean> {
  const there = () => getProjectAssets(entry.projectId).some((asset) => asset.type === "trainingRun" && asset.metadata.engine === "classical" && Number(asset.metadata.ranAt) >= since && (asset.metadata.modelGraphId ?? null) === (entry.modelGraphId ?? asset.metadata.modelGraphId ?? null));
  if (there()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const stop = subscribeProject(() => there() && done(true));
    const timer = setTimeout(() => done(false), keptGraceMs);
  });
}

async function drive(entry: QueuedTraining): Promise<void> {
  patch(entry.id, { status: "starting", startedAt: Date.now() });
  const fail = (reason: string) => patch(entry.id, { status: "failed", reason });
  const requeue = (reason?: string) => patch(entry.id, { status: "queued", startedAt: undefined, ...(reason ? { reason } : null) });
  try {
    try { await assertDatasetAvailable(entry.projectId, entry.datasetId, entry.versionId); }
    catch (error) { return fail(`${entry.datasetName ?? "The dataset"}${entry.versionNumber ? ` v${entry.versionNumber}` : ""} could not be read. ${error instanceof Error ? error.message : String(error)}`); }
    const source = await readDatasetVersionSource(entry.projectId, entry.datasetId, entry.versionId);
    if (!source) return fail(`${entry.datasetName ?? "The dataset"}${entry.versionNumber ? ` v${entry.versionNumber}` : ""} could not be read, so there is nothing to train on. It may be too large to hold in memory, or its data may be gone.`);
    if (source.access !== "inline") return fail("That version of the dataset is read in pages, so it cannot be trained on as it is. Materialize a sample of it in the Model Builder first.");
    const dataset = toBuilderDataset(source, { number: entry.versionNumber ?? undefined, current: entry.currentVersionNumber ?? undefined });

    const training = entry.design.training as Partial<TrainingSettings>;
    let startModel: unknown = null;
    if (training.startFrom) {
      startModel = await readSavedModel(training.startFrom);
      if (!startModel) return fail("The saved model this run starts from could not be read.");
    }

    let code: string;
    if (entry.verify?.code) code = entry.verify.code;
    else try {
      const { generateTFJSCode } = await import("@/components/studio/builder/tfCodeGenerator");
      code = generateTFJSCode(entry.design.nodes as never, entry.design.connections as never, dataset, {
        modelName: entry.modelName,
        checkpointFrequency: training.checkpointFrequency,
        resume: training.resume,
        epochs: training.epochs,
        batchSize: training.batchSize,
        shuffle: training.shuffle,
        ...(training.xray ? { xray: true, xrayDetailed: !!training.xrayDetailed } : null),
        // The seed the run was queued with: the one it drew when it was asked for, else the one the design pins.
        ...(asSeed((training as { runSeed?: unknown }).runSeed ?? training.seed) !== undefined ? { seed: asSeed((training as { runSeed?: unknown }).runSeed ?? training.seed) } : null),
        ...(asSeed((training as { splitSeed?: unknown }).splitSeed) !== undefined ? { splitSeed: asSeed((training as { splitSeed?: unknown }).splitSeed) } : null),
        earlyStopping: { enabled: !!training.earlyStoppingEnabled, patience: training.earlyStoppingPatience },
        ...(training.startFrom ? { startFrom: { name: training.startFrom.replace(/^.*\//, "").replace(/\.json$/, "") } } : null),
      });
    } catch (error) {
      return fail(`Training code cannot be generated: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!(await ensureRunner("tfjs"))) return fail("The TF.js runtime did not become ready, so training could not start.");
    // Things change while a dataset is read and a runtime starts: the entry may have been taken out, another project opened, or the runner taken.
    if (find(entry.id)?.status !== "starting") return;
    if (getActiveProjectId() !== entry.projectId || getRunConsole().running) return requeue();

    // What this run is made of, for its capsule. A run that cannot describe itself is still a run.
    let capsule: CapsuleStart | null = null;
    try {
      capsule = await startFor({
        code,
        filename: "generated_model.js",
        modelGraphId: entry.modelGraphId,
        nodes: entry.design.nodes,
        connections: entry.design.connections,
        training: entry.design.training,
        dataset: { datasetId: entry.datasetId, versionId: entry.versionId, versionNumber: entry.versionNumber, name: dataset.name, headers: dataset.headers, records: dataset.records },
        verifyOf: entry.verify?.of ?? null,
      });
    } catch {
      capsule = null;
    }
    const context = builderRunContext({
      modelGraphId: entry.modelGraphId,
      design: entry.design,
      datasetId: entry.datasetId,
      datasetName: entry.datasetName,
      datasetVersionId: entry.versionId,
      datasetVersionNumber: entry.versionNumber,
      capsule,
    });
    if (!context) return requeue();

    // The scoring of the run before this one may still hold TensorFlow.js: wait for it instead of being refused.
    if (!(await pipelineLeaseFree())) return requeue("TensorFlow.js stayed busy with a pipeline, so this run goes back to the queue.");
    if (find(entry.id)?.status !== "starting") return;
    if (getActiveProjectId() !== entry.projectId || getRunConsole().running) return requeue();

    const before = getRunConsole().runId, startedAt = Date.now();
    // The rows the original trained on: the capsule's data hash is of the whole version, so it is taken above.
    const targets = entry.verify?.dropRowsWithout ?? [];
    const rows = targets.length ? dataset.records.filter((record) => targets.every((t) => !([undefined, null, ""] as unknown[]).includes((record as Record<string, unknown>)[t]))) : dataset.records;
    runGeneratedCode(code, "generated_model.js", { name: dataset.name, headers: dataset.headers, records: rows, queryBacked: dataset.queryBacked, databaseToken: dataset.databaseToken, serverDatasetId: dataset.serverDatasetId }, { ...(startModel ? { startModel } : null), context, ...(entry.verify ? { isolated: true } : null) });
    const runId = getRunConsole().runId;
    if (runId === before) {
      // The editor did not take it. A few more tries, in case it was busy for a moment.
      const attempts = (find(entry.id)?.attempts ?? 0) + 1;
      if (attempts >= MAX_HAND_OVER_ATTEMPTS) return fail("The Code editor did not start the run.");
      patch(entry.id, { attempts });
      return requeue();
    }

    patch(entry.id, { status: "running" });
    await runEnded(runId);
    const ended = getRunConsole();
    const lines = ended.runId === runId ? ended.lines : [];
    const stopped = lines.some((line) => line.includes("Stopped by user"));
    const error = [...lines].reverse().find(isErrorLine);
    if (isClassicalGraph(entry.design.nodes as never) ? !error && !stopped && (await classicalKept(entry, startedAt)) : await keptSoon(runId)) {
      commit(entries.filter((candidate) => candidate.id !== entry.id));
    } else if (stopped) {
      patch(entry.id, { status: "cancelled", reason: "Stopped." });
    } else if (error && /is using TensorFlow\.js right now/.test(error) && (find(entry.id)?.attempts ?? 0) + 1 < MAX_HAND_OVER_ATTEMPTS) {
      // Refused in the moment between asking and starting (something took the lease after the wait): ask again, a few times.
      patch(entry.id, { attempts: (find(entry.id)?.attempts ?? 0) + 1 });
      requeue();
    } else {
      fail(error ?? "The run ended without keeping a model.");
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

/** Test-only: how long to wait for a finished run's model to be reported kept. */
export function setKeptGraceMsForTests(ms: number): void {
  keptGraceMs = ms;
}

/** Test-only: forget every entry and listener. */
export function resetTrainingQueueForTests(storage?: KeptStorage | null): void {
  keptStorage = storage;
  restored = false;
  entries = EMPTY;
  listeners.clear();
  driving = false;
  wired = false;
  counter = 0;
}
