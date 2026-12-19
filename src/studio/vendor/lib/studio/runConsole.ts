// The Studio has one code runner — the Code editor's TF.js worker and Python runtime — and other
// views can start a run on it (Model Builder's Train does). This module is how those views watch
// that run: the editor publishes its runtimes' state, the run's output and its structured
// per-epoch metrics here, and a view reads them without owning a runtime of its own.
//
// Same request/publish shape as the saved-models and disk-handle snapshots in workspace-store.ts.

import { useSyncExternalStore } from "react";

export type RunnerState = "absent" | "loading" | "ready" | "running" | "error";

/** One epoch of a training run, as the generated code reports it through dlway.reportMetrics. */
export interface RunEpoch {
  epoch: number;
  totalEpochs?: number;
  loss?: number;
  valLoss?: number;
  accuracy?: number;
  valAccuracy?: number;
  /** When the report arrived. Absent for epochs read back out of a log. */
  at?: number;
}

/** What TF.js holds while the runner works (tf.memory(), sent by the worker about once a second). */
export interface RunResources {
  numTensors: number;
  numBytes: number;
  numBytesInGPU: number;
  backend: string;
  unreliable?: boolean;
}

/** Where the running epoch is, as the generated code reports it a few times a second (kind "batch"). */
export interface RunProgress {
  /** The epoch under way, counted from 1. */
  epoch: number;
  totalEpochs?: number;
  /** Batches (or pages) of this epoch done, of `totalBatches`. */
  batch: number;
  totalBatches: number;
  at: number;
}

export interface RunConsole {
  /** The Code editor is mounted, so a run request has a listener. */
  mounted: boolean;
  tfjs: RunnerState;
  python: RunnerState;
  running: boolean;
  /** Advances every time a run starts; lets a view tell its own run from an earlier one. */
  runId: number;
  /** The project the run began in. The runner is shared by every project, so a view shows the run only while this is its own. */
  projectId: string | null;
  runner: "tfjs" | "python" | null;
  command: string | null;
  /** The run's output, oldest first, starting with its command line. */
  lines: string[];
  epochs: RunEpoch[];
  /** The latest report from inside an epoch; null before the first one. */
  progress: RunProgress | null;
  /** The TF.js worker's memory, as it last reported it; null before it has. */
  resources: RunResources | null;
  /** The last structured result that was not a per-epoch report (a classical model's metrics). */
  result: Record<string, unknown> | null;
  /** What the run ran on and the seed it was seeded with, as the worker said at the start (backend, TensorFlow.js version, flags, seed). Null for a run that said nothing. */
  runInfo: Record<string, unknown> | null;
  /** The X-ray probe's frames (lib/xray), one per epoch, when the run was started with X-ray on. */
  xray: Record<string, unknown>[];
  startedAt: number | null;
  finishedAt: number | null;
}

const EMPTY: RunConsole = {
  mounted: false,
  tfjs: "absent",
  python: "absent",
  running: false,
  runId: 0,
  projectId: null,
  runner: null,
  command: null,
  lines: [],
  epochs: [],
  progress: null,
  resources: null,
  result: null,
  runInfo: null,
  xray: [],
  startedAt: null,
  finishedAt: null,
};

let snapshot: RunConsole = EMPTY;
const listeners = new Set<() => void>();

function commit(next: RunConsole) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function getRunConsole(): RunConsole {
  return snapshot;
}

export function subscribeRunConsole(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRunConsole(): RunConsole {
  return useSyncExternalStore(subscribeRunConsole, getRunConsole, () => EMPTY);
}

// ── Published by the Code editor ────────────────────────────────────────────

/** Mirrors the editor's own state. `running` going false stamps when the run ended. */
export function publishRunConsole(patch: Partial<Pick<RunConsole, "mounted" | "tfjs" | "python" | "running" | "lines" | "resources">>): void {
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((key) => snapshot[key] !== patch[key]);
  if (!changed) return;
  const ended = patch.running === false && snapshot.running;
  commit({ ...snapshot, ...patch, ...(ended ? { finishedAt: Date.now() } : {}) });
}

/** Called as a run starts, in the same tick as the request that started it — so whoever asked can
 *  tell from `runId` whether the editor took the run. */
export function beginRun(runner: "tfjs" | "python", command: string, projectId: string | null = null): void {
  commit({
    ...snapshot,
    runId: snapshot.runId + 1,
    projectId,
    runner,
    command,
    running: true,
    lines: [`$ ${command}`],
    epochs: [],
    progress: null,
    result: null,
    runInfo: null,
    xray: [],
    startedAt: Date.now(),
    finishedAt: null,
  });
}

/** What the worker said of the run it began (the same message more than once when the script seeds itself): the parts add up. */
export function reportRunInfo(info: Record<string, unknown>): void {
  if (!info || typeof info !== "object") return;
  commit({ ...snapshot, runInfo: { ...(snapshot.runInfo ?? {}), ...info } });
}

/** A dlway.reportMetrics payload from the running script. */
export function reportRunMetrics(metrics: unknown): void {
  if (!metrics || typeof metrics !== "object") return;
  const payload = metrics as Record<string, unknown>;
  if (payload.kind === "xray") {
    commit({ ...snapshot, xray: [...snapshot.xray, payload] });
    return;
  }
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  if (payload.kind === "batch") {
    const epoch = number(payload.epoch);
    const batch = number(payload.batch);
    const totalBatches = number(payload.totalBatches);
    if (epoch === undefined || batch === undefined || !totalBatches) return;
    commit({ ...snapshot, progress: { epoch, totalEpochs: number(payload.totalEpochs), batch: Math.min(batch, totalBatches), totalBatches, at: Date.now() } });
    return;
  }
  if (payload.kind !== "epoch") {
    commit({ ...snapshot, result: payload });
    return;
  }
  const epoch = number(payload.epoch);
  if (epoch === undefined) return;
  commit({
    ...snapshot,
    epochs: [
      ...snapshot.epochs,
      {
        epoch,
        totalEpochs: number(payload.totalEpochs),
        loss: number(payload.loss),
        valLoss: number(payload.valLoss),
        accuracy: number(payload.accuracy),
        valAccuracy: number(payload.valAccuracy),
        at: Date.now(),
      },
    ],
  });
}

/** Where a run is: the epoch under way (or the last one done) and the fraction of the whole run behind it, counting the batches of the
 *  epoch under way when the script reports them (kind "batch"). Null before anything says how many epochs there are. */
export function trainingProgress(run: Pick<RunConsole, "running" | "progress">, epochs: RunEpoch[]): { epoch: number; totalEpochs: number; fraction: number; batch?: number; totalBatches?: number; at?: number } | null {
  const latest = epochs[epochs.length - 1];
  const within = run.running ? run.progress : null;
  const totalEpochs = latest?.totalEpochs ?? within?.totalEpochs;
  if (!totalEpochs) return null;
  const done = latest?.epoch ?? 0;
  if (within && within.epoch > done) {
    const share = within.totalBatches > 0 ? Math.min(1, within.batch / within.totalBatches) : 0;
    return { epoch: within.epoch, totalEpochs, fraction: Math.min(1, (within.epoch - 1 + share) / totalEpochs), batch: within.batch, totalBatches: within.totalBatches, at: within.at };
  }
  return { epoch: done, totalEpochs, fraction: Math.min(1, done / totalEpochs), at: latest?.at };
}

// ── Asked by other views ────────────────────────────────────────────────────

/** Ask the shell to mount the Code editor (hidden) so its runtimes exist. */
export const REQUEST_RUNNER_EVENT = "studio:requestRunner";
export const RUN_GENERATED_EVENT = "studio:runGeneratedCode";
export const STOP_RUN_EVENT = "studio:stopRun";

export function requestRunner(): void {
  window.dispatchEvent(new CustomEvent(REQUEST_RUNNER_EVENT));
}

export function requestStopRun(): void {
  window.dispatchEvent(new CustomEvent(STOP_RUN_EVENT));
}

/** Resolves once the named runtime can take a run, mounting the editor first if it never was.
 *  False when it does not get there in time, or fails to load. */
export function ensureRunner(runner: "tfjs" | "python", timeoutMs = 60_000): Promise<boolean> {
  const ready = () => snapshot.mounted && snapshot[runner] === "ready";
  if (ready()) return Promise.resolve(true);
  if (!snapshot.mounted) requestRunner();
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      // The editor re-registers its run listener in the same commit that reports "ready";
      // waiting a tick lets that finish before the caller sends its run.
      setTimeout(() => resolve(ok), 60);
    };
    const unsubscribe = subscribeRunConsole(() => {
      if (ready()) finish(true);
      else if (snapshot.mounted && snapshot[runner] === "error") finish(false);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

/** The dataset a run's code was generated for. */
export interface RunDataset {
  name: string;
  headers: string[];
  records: Record<string, unknown>[];
  queryBacked?: boolean;
  databaseToken?: string;
  serverDatasetId?: string;
  /** For a table the page does not hold (lib/ml/wholeTableRun.ts): `records` is empty, and the code asks for each page of rows with `dlway.pull`, which this answers. */
  pull?: (request: unknown) => Promise<{ value: unknown; transfer?: Transferable[] }> | { value: unknown; transfer?: Transferable[] };
  /** Called once the run has ended (or could not start): lets go of what `pull` read from. */
  release?: () => void | Promise<void>;
  /** Lines the run's console says before it starts, for what the person should know of how the data is read. */
  notes?: string[];
}

/** What else a run's code reads besides its dataset. */
export interface RunExtras {
  /** The saved model a run starts from, handed to the code as `dlwayStartModel` (the way the rows are
   *  handed as `hubData`), so the model is not written into the generated source. */
  startModel?: unknown;
  /** What the run belongs to, fixed by whoever started it (lib/ml/runContext.ts). The editor binds a
   *  run without one to the project that is open when it starts. */
  context?: import("@/lib/ml/runContext").RunContext | null;
  /** The run writes nothing to the project folder (no model file, no checkpoint): a verification repeats a run and must not overwrite what it repeats. */
  isolated?: boolean;
}

/** Hand the editor freshly generated source to run. `dataset` is what the code was generated for
 *  (null for none): the run reads exactly that as hubData, whatever dataset the editor itself has
 *  selected. Left out, the run reads the editor's own selection. */
export function runGeneratedCode(code: string, filename: string, dataset?: RunDataset | null, extras?: RunExtras): void {
  window.dispatchEvent(new CustomEvent(RUN_GENERATED_EVENT, { detail: { code, filename, dataset, extras } }));
}

/** Epochs read back out of a run's printed output, for runs that report none as data: a Python
 *  run (Keras, verbose=2, prints `Epoch 3/40` and then a line of `name: value` pairs), and the
 *  generated TF.js loops that only print (`Epoch 3: loss=0.4120 acc=81.2%`). A value printed as a
 *  percentage is read as a fraction, so accuracy is on one scale either way. */
export function epochsFromLog(lines: string[]): RunEpoch[] {
  const epochs: RunEpoch[] = [];
  readEpochLines(lines, { pending: null }, epochs);
  return epochs;
}

/** Where a reading of a log stopped: an epoch header still waiting for its values. */
export interface EpochLogState {
  pending: { epoch: number; totalEpochs?: number } | null;
}

/** The rules of `epochsFromLog`, resumable: reads `lines` on from `state`, appends the epochs it finds
 *  to `into`, and leaves `state` where it stopped — so a log that grows a line at a time is read once. */
export function readEpochLines(lines: string[], state: EpochLogState, into: RunEpoch[]): void {
  const read = (line: string) => (name: string) => {
    const match = new RegExp(`(?:^|[\\s-])${name}\\s*[:=]\\s*([-+]?\\d*\\.?\\d+(?:e[-+]?\\d+)?)(%?)`, "i").exec(line);
    if (!match) return undefined;
    const value = Number(match[1]);
    return match[2] ? value / 100 : value;
  };
  for (const raw of lines) {
    for (const line of raw.split(/\r?\n/)) {
      const header = /^\s*Epoch\s+(\d+)(?:\s*\/\s*(\d+))?\s*:?\s*(.*)$/i.exec(line);
      const rest = header ? header[3] : line;
      if (header) {
        state.pending = { epoch: Number(header[1]), ...(header[2] ? { totalEpochs: Number(header[2]) } : null) };
        if (!rest) continue;
      }
      // An epoch's values are on its own line or the one after it; nothing later belongs to it.
      const current = state.pending;
      state.pending = null;
      if (!current) continue;
      const value = read(rest);
      const loss = value("loss");
      if (loss === undefined) continue;
      into.push({ ...current, loss, valLoss: value("val_loss"), accuracy: value("accuracy") ?? value("acc"), valAccuracy: value("val_accuracy") ?? value("val_acc") });
    }
  }
}
