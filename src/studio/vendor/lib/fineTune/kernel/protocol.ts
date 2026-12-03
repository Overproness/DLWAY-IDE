// What a LoRA run on a kernel says about itself, and how DLWAY reads it. The script (components/studio/builder/hfFineTuneCodeGenerator.ts,
// kernel mode) appends one JSON object per line to `metrics.jsonl` in the run's folder on the kernel: where it is, how many rows it has, what
// always answering the most common class would score, each step's loss, each epoch's validation numbers, how it ended. DLWAY reads that file a
// little at a time and folds the lines, in order, into the state the Fine-Tune screen shows. Nothing here talks to the kernel; it is the part
// that can be tested without one.

import type { EpochPoint, EvalNumbers, FineTuneResult } from "../run";

export type ReportedStage = "starting" | "installing" | "loading" | "training" | "saving";
export type KernelStage = ReportedStage | "done" | "failed";

export interface SavedFile {
  name: string;
  size: number;
}

/** How the guard's settings read: rows in each forward and backward pass, how many passes make one optimizer step, and what is switched on. */
export interface TrainingSplit {
  microBatch: number;
  accumulation: number;
  checkpointing: boolean;
  precision: string;
}

export type RecoveryAction = "retry" | "split" | "checkpointing" | "precision" | "reload" | "restart" | "data-off-device";

export type MetricLine =
  | { kind: "memory"; step: number; allocatedBytes: number | null; reservedBytes: number | null; peakBytes: number | null; deviceFreeBytes: number | null; deviceTotalBytes: number | null }
  | { kind: "oom"; step: number; phase: string; microBatch: number; accumulation: number; effectiveBatch: number; requestedBytes: number | null; error: string; device?: string | null; deviceTotalBytes?: number | null }
  | { kind: "recovery"; step: number; action: RecoveryAction; message: string; from: TrainingSplit | null; to: TrainingSplit | null; effectiveBatch: number; changesNumbers: boolean; lostSteps: number | null; phase?: string }
  | { kind: "recovery-failed"; step: number; reason: string; message: string; suggestions: string[]; diagnosis: Diagnosis }
  | { kind: "stage"; stage: ReportedStage; message?: string; maxSteps?: number; totalEpochs?: number }
  | { kind: "rows"; train: number; val: number; classNames: string[] }
  | { kind: "baseline"; accuracy?: number; loss?: number; confusion?: number[][] }
  | { kind: "step"; step: number; maxSteps: number; epoch: number; loss: number; learningRate?: number | null }
  | { kind: "epoch"; epoch: number; totalEpochs: number; loss?: number | null; valLoss?: number | null; valAccuracy?: number | null; valMacroF1?: number | null }
  | { kind: "result"; finalSettings?: TrainingSplit | null; bestEpoch: number | null; loss?: number | null; accuracy?: number | null; macroF1?: number | null; confusion?: number[][]; stopped?: boolean }
  | { kind: "saved"; files: SavedFile[] }
  | { kind: "error"; message: string; detail?: string }
  | { kind: "done" };

/** What the GPU held when nothing fit, measured by the guard. */
export interface Diagnosis {
  staticBytes: number | null;
  perRowBytes: number | null;
  otherProcessesBytes: number | null;
  deviceTotalBytes: number | null;
  device: string | null;
}

/** One thing that happened to the run's memory, in the order it happened: the out-of-memory error, then what the guard did about it. */
export type RecoveryEntry =
  | { type: "oom"; step: number; phase: string; microBatch: number; accumulation: number; requestedBytes: number | null; error: string }
  | { type: "recovery"; step: number; action: RecoveryAction; message: string; from: TrainingSplit | null; to: TrainingSplit | null; changesNumbers: boolean; lostSteps: number | null };

export interface MemoryPoint {
  step: number;
  allocatedBytes: number;
  deviceTotalBytes: number | null;
}

export interface KernelStep {
  step: number;
  maxSteps: number;
  epoch: number;
  loss: number;
}

export interface KernelResult {
  bestEpoch: number | null;
  loss: number | null;
  accuracy: number | null;
  macroF1: number | null;
  confusion: number[][] | null;
  stopped: boolean;
}

/** What always answering the most common class scores on the validation rows (a classifier), or the language model's own loss before tuning. */
export interface KernelBaseline {
  loss: number | null;
  accuracy: number | null;
  confusion: number[][] | null;
}

export interface KernelProgress {
  stage: KernelStage;
  /** What the run is doing, in a sentence, as the script or the runner last said it. */
  message: string;
  rows: { train: number; val: number } | null;
  classNames: string[];
  baseline: KernelBaseline | null;
  epochs: EpochPoint[];
  /** The loss at each logged step, for a chart that moves before the first epoch ends. */
  steps: KernelStep[];
  totalEpochs: number | null;
  result: KernelResult | null;
  files: SavedFile[] | null;
  /** Every out-of-memory error and what was done about it, in order. */
  recoveries: RecoveryEntry[];
  /** GPU memory in use at the logged steps (only where there is a GPU to ask). */
  memory: MemoryPoint[];
  /** What the guard could not get past: why nothing fit, in numbers, with what to try. */
  failure: { reason: string; message: string; suggestions: string[]; diagnosis: Diagnosis } | null;
  /** The split the run finished with, when it differs from the one it started with. */
  finalSettings: TrainingSplit | null;
  error: { message: string; detail: string | null } | null;
  /** The script said it is done, or that it failed: there will be no more lines. */
  finished: boolean;
}

export function initialProgress(): KernelProgress {
  return { stage: "starting", message: "Starting", rows: null, classNames: [], baseline: null, epochs: [], steps: [], totalEpochs: null, result: null, files: null, recoveries: [], memory: [], failure: null, finalSettings: null, error: null, finished: false };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const matrix = (value: unknown): number[][] | undefined =>
  Array.isArray(value) && value.every((row) => Array.isArray(row) && row.every((n) => typeof n === "number")) ? (value as number[][]) : undefined;

const STAGES = new Set(["starting", "installing", "loading", "training", "saving"]);
const ACTIONS = new Set(["retry", "split", "checkpointing", "precision", "reload", "restart", "data-off-device"]);

function split(value: unknown): TrainingSplit | null {
  if (!isObject(value)) return null;
  const microBatch = num(value.microBatch);
  const accumulation = num(value.accumulation);
  if (microBatch === undefined || accumulation === undefined) return null;
  return { microBatch, accumulation, checkpointing: value.checkpointing === true, precision: text(value.precision) ?? "fp32" };
}

function diagnosisOf(value: unknown): Diagnosis {
  const d = isObject(value) ? value : {};
  return { staticBytes: num(d.staticBytes) ?? null, perRowBytes: num(d.perRowBytes) ?? null, otherProcessesBytes: num(d.otherProcessesBytes) ?? null, deviceTotalBytes: num(d.deviceTotalBytes) ?? null, device: text(d.device) ?? null };
}

/** One line of the file as a typed line, or null when it is not one DLWAY knows (a newer script's line, or a torn write). */
export function readMetricLine(raw: string): MetricLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(parsed) || typeof parsed.kind !== "string") return null;
  switch (parsed.kind) {
    case "stage": {
      const stage = text(parsed.stage);
      if (!stage || !STAGES.has(stage)) return null;
      return { kind: "stage", stage: stage as ReportedStage, message: text(parsed.message), maxSteps: num(parsed.maxSteps), totalEpochs: num(parsed.totalEpochs) };
    }
    case "rows": {
      const train = num(parsed.train);
      const val = num(parsed.val);
      if (train === undefined || val === undefined) return null;
      return { kind: "rows", train, val, classNames: Array.isArray(parsed.classNames) ? parsed.classNames.map(String) : [] };
    }
    case "baseline":
      return { kind: "baseline", accuracy: num(parsed.accuracy), loss: num(parsed.loss), confusion: matrix(parsed.confusion) };
    case "step": {
      const step = num(parsed.step);
      const loss = num(parsed.loss);
      if (step === undefined || loss === undefined) return null;
      return { kind: "step", step, maxSteps: num(parsed.maxSteps) ?? 0, epoch: num(parsed.epoch) ?? 0, loss, learningRate: num(parsed.learningRate) ?? null };
    }
    case "epoch": {
      const epoch = num(parsed.epoch);
      if (epoch === undefined) return null;
      return { kind: "epoch", epoch, totalEpochs: num(parsed.totalEpochs) ?? epoch, loss: num(parsed.loss) ?? null, valLoss: num(parsed.valLoss) ?? null, valAccuracy: num(parsed.valAccuracy) ?? null, valMacroF1: num(parsed.valMacroF1) ?? null };
    }
    case "memory": {
      const step = num(parsed.step);
      if (step === undefined) return null;
      return { kind: "memory", step, allocatedBytes: num(parsed.allocatedBytes) ?? null, reservedBytes: num(parsed.reservedBytes) ?? null, peakBytes: num(parsed.peakBytes) ?? null, deviceFreeBytes: num(parsed.deviceFreeBytes) ?? null, deviceTotalBytes: num(parsed.deviceTotalBytes) ?? null };
    }
    case "oom": {
      const step = num(parsed.step);
      if (step === undefined) return null;
      return {
        kind: "oom",
        step,
        phase: text(parsed.phase) ?? "forward",
        microBatch: num(parsed.microBatch) ?? 0,
        accumulation: num(parsed.accumulation) ?? 1,
        effectiveBatch: num(parsed.effectiveBatch) ?? 0,
        requestedBytes: num(parsed.requestedBytes) ?? null,
        error: text(parsed.error) ?? "",
        device: text(parsed.device) ?? null,
        deviceTotalBytes: num(parsed.deviceTotalBytes) ?? null,
      };
    }
    case "recovery": {
      const step = num(parsed.step);
      const action = text(parsed.action);
      if (step === undefined || !action || !ACTIONS.has(action)) return null;
      return {
        kind: "recovery",
        step,
        action: action as RecoveryAction,
        message: text(parsed.message) ?? "",
        from: split(parsed.from),
        to: split(parsed.to),
        effectiveBatch: num(parsed.effectiveBatch) ?? 0,
        changesNumbers: parsed.changesNumbers === true,
        lostSteps: num(parsed.lostSteps) ?? null,
        phase: text(parsed.phase),
      };
    }
    case "recovery-failed":
      return {
        kind: "recovery-failed",
        step: num(parsed.step) ?? 0,
        reason: text(parsed.reason) ?? "static",
        message: text(parsed.message) ?? "The run ran out of memory and nothing smaller was left to try.",
        suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.map(String) : [],
        diagnosis: diagnosisOf(parsed.diagnosis),
      };
    case "result":
      return { kind: "result", finalSettings: split(parsed.finalSettings), bestEpoch: num(parsed.bestEpoch) ?? null, loss: num(parsed.loss) ?? null, accuracy: num(parsed.accuracy) ?? null, macroF1: num(parsed.macroF1) ?? null, confusion: matrix(parsed.confusion), stopped: parsed.stopped === true };
    case "saved": {
      if (!Array.isArray(parsed.files)) return null;
      const files = parsed.files.flatMap((file) => (isObject(file) && typeof file.name === "string" && typeof file.size === "number" ? [{ name: file.name, size: file.size }] : []));
      return { kind: "saved", files };
    }
    case "error":
      return { kind: "error", message: text(parsed.message) ?? "The run failed.", detail: text(parsed.detail) };
    case "done":
      return { kind: "done" };
    default:
      return null;
  }
}

/** The lines in a piece of the file. A line that is not whole or not understood is counted, not fatal: the next one still reads. */
export function parseMetricLines(chunk: string): { lines: MetricLine[]; ignored: number } {
  const lines: MetricLine[] = [];
  let ignored = 0;
  for (const raw of chunk.split("\n")) {
    if (!raw.trim()) continue;
    const line = readMetricLine(raw);
    if (line) lines.push(line);
    else ignored++;
  }
  return { lines, ignored };
}

/** Folds one line into the progress. Pure: the same lines in the same order give the same state, which is how a run is picked up again after a reload. */
export function applyMetricLine(state: KernelProgress, line: MetricLine): KernelProgress {
  switch (line.kind) {
    case "stage":
      return { ...state, stage: line.stage, message: line.message ?? state.message, totalEpochs: line.totalEpochs ?? state.totalEpochs };
    case "rows":
      return { ...state, rows: { train: line.train, val: line.val }, classNames: line.classNames };
    case "baseline":
      return { ...state, baseline: { loss: line.loss ?? null, accuracy: line.accuracy ?? null, confusion: line.confusion ?? null } };
    case "step":
      return { ...state, steps: [...state.steps, { step: line.step, maxSteps: line.maxSteps, epoch: line.epoch, loss: line.loss }] };
    case "epoch": {
      const point: EpochPoint = {
        epoch: line.epoch,
        totalEpochs: line.totalEpochs,
        ...(line.loss != null ? { loss: line.loss } : {}),
        ...(line.valLoss != null ? { valLoss: line.valLoss } : {}),
        ...(line.valAccuracy != null ? { valAccuracy: line.valAccuracy } : {}),
      };
      // A line seen twice (a poll that overlapped the last) replaces itself instead of adding another epoch.
      return { ...state, epochs: [...state.epochs.filter((epoch) => epoch.epoch !== line.epoch), point].sort((a, b) => a.epoch - b.epoch), totalEpochs: line.totalEpochs };
    }
    case "memory":
      // Only a point with a number to draw. A line seen twice replaces itself.
      return line.allocatedBytes === null ? state : { ...state, memory: [...state.memory.filter((point) => point.step !== line.step), { step: line.step, allocatedBytes: line.allocatedBytes, deviceTotalBytes: line.deviceTotalBytes }].sort((a, b) => a.step - b.step) };
    case "oom":
      return { ...state, recoveries: [...state.recoveries, { type: "oom", step: line.step, phase: line.phase, microBatch: line.microBatch, accumulation: line.accumulation, requestedBytes: line.requestedBytes, error: line.error }] };
    case "recovery":
      return { ...state, recoveries: [...state.recoveries, { type: "recovery", step: line.step, action: line.action, message: line.message, from: line.from, to: line.to, changesNumbers: line.changesNumbers, lostSteps: line.lostSteps }] };
    case "recovery-failed":
      return { ...state, failure: { reason: line.reason, message: line.message, suggestions: line.suggestions, diagnosis: line.diagnosis } };
    case "result":
      return { ...state, finalSettings: line.finalSettings ?? state.finalSettings, result: { bestEpoch: line.bestEpoch, loss: line.loss ?? null, accuracy: line.accuracy ?? null, macroF1: line.macroF1 ?? null, confusion: line.confusion ?? null, stopped: line.stopped === true } };
    case "saved":
      return { ...state, files: line.files };
    case "error":
      return { ...state, stage: "failed", message: line.message, error: { message: line.message, detail: line.detail ?? null }, finished: true };
    case "done":
      return { ...state, stage: "done", message: "Finished", finished: true };
  }
}

export function foldMetricLines(lines: readonly MetricLine[], from: KernelProgress = initialProgress()): KernelProgress {
  return lines.reduce(applyMetricLine, from);
}

/** What the run measured, in the shape the screen's result panel and the run's record already use: the baseline against the tuned adapter. */
export function resultOf(progress: KernelProgress): FineTuneResult | null {
  const { result, baseline } = progress;
  if (!result) return null;
  const tuned: EvalNumbers | null = result.loss !== null ? { loss: result.loss, ...(result.accuracy !== null ? { accuracy: result.accuracy } : {}) } : null;
  const base: EvalNumbers | null = baseline && baseline.loss !== null ? { loss: baseline.loss, ...(baseline.accuracy !== null ? { accuracy: baseline.accuracy } : {}) } : null;
  return { bestEpoch: result.bestEpoch ?? 0, base, tuned, baseConfusion: baseline?.confusion ?? null, tunedConfusion: result.confusion };
}
