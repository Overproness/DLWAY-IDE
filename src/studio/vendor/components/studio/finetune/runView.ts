// What the Fine-Tune screen shows of one run, whether it is the run in progress or one the project
// recorded earlier: the same fields, read from live state in the first case and from the run's asset
// in the second (lib/fineTune/records.ts writes both from one shape).

import type { ProjectAsset } from "@/lib/project-store";
import type { HeadPhase } from "@/lib/fineTune/head/run";
import type { EpochPoint, EvalNumbers, FineTuneOutcome, FineTuneResult, FineTuneSettings } from "@/lib/fineTune/run";
import { isModelEncoderRef, type ModelEncoderRef } from "@/lib/ml/modelArtifact";
import type { Contact } from "@/lib/fineTune/kernel/job";
import type { Diagnosis, KernelStage, KernelStep, RecoveryEntry, SavedFile, TrainingSplit } from "@/lib/fineTune/kernel/protocol";

export type RunStatus = "running" | "done" | "stopped" | "failed";

/** A LoRA run on a kernel: where it runs and what it has said, which a reload finds again in the run's record (the log and the steps are not kept). */
export interface KernelRunView {
  /** What the person calls the kernel. */
  label: string;
  runId: string;
  /** The run's folder on the kernel. */
  folder: string;
  stage: KernelStage | "lost" | "fetching";
  message: string;
  /** The tail of what the run printed. */
  log: string[];
  contact: Contact;
  steps: KernelStep[];
  stopping: boolean;
  /** The adapter, kept in the project as an export bundle. */
  adapterBundleId: string | null;
  /** While the adapter is brought back: bytes so far and in all. */
  fetching: { done: number; total: number } | null;
  /** Why the adapter was not brought back. */
  fetchError: string | null;
  /** The run's files are still on the kernel. */
  filesOnKernel: boolean;
  files: SavedFile[] | null;
  /** The record says it was running and nothing in this session is watching it: it can be picked up again. */
  detached: boolean;
  /** Every out-of-memory error and what the run did about it, in order. */
  recoveries: RecoveryEntry[];
  /** The rows in each pass the run finished with, when it had to change them to fit. */
  finalSettings: TrainingSplit | null;
  /** Why nothing fit, measured, when the run ended that way. */
  memoryFailure: { reason: string; message: string; suggestions: string[]; diagnosis: Diagnosis } | null;
}

export interface RunView {
  /** "current" for the run in this session, or the run asset's id. */
  key: string;
  title: string;
  status: RunStatus;
  /** "continue": a project model trained further. "export-script": a script written and not run. "head": a small model trained on a
   *  frozen encoder's vectors, compared with always answering the most common class. "lora": a LoRA adapter trained on a kernel. */
  method: "continue" | "export-script" | "head" | "lora";
  baseModelName: string;
  /** For a head: the encoder it reads, with the size of its vectors. */
  encoder: ModelEncoderRef | null;
  /** For a head: where the encoder ran, when it is known. */
  encoderDevice: "webgpu" | "wasm" | null;
  /** For a head tune in progress: which of its three phases it is in. */
  phase: HeadPhase | null;
  /** For a LoRA run on a kernel. */
  kernel: KernelRunView | null;
  epochs: EpochPoint[];
  base: EvalNumbers | null;
  result: FineTuneResult | null;
  classNames: string[];
  rows: { train: number; val: number; split?: string; droppedMissingTarget?: number; droppedUnseenLabel?: number; droppedBlankInput?: number; droppedUnreadable?: number; leftOut?: number } | null;
  hyperparams: { epochs?: number; batchSize?: number; learningRate?: number; trainableLayers?: number; hidden?: number; [key: string]: unknown } | null;
  earlyStopPatience: number | null;
  error: string | null;
  /** Things worth saying about the run that did not stop it. */
  warnings: string[];
  /** The asset of the model this run made, when it made one. */
  tunedModelAssetId: string | null;
  runAssetId: string | null;
  /** When the run was recorded, in milliseconds. */
  at: number;
}

/** A run in this session while it is going and just after: what the screen shows of it, before the project has a record. */
export interface LiveRun {
  status: RunStatus;
  method: "continue" | "head" | "lora";
  title: string;
  baseModelName: string;
  encoder: ModelEncoderRef | null;
  phase: HeadPhase | null;
  kernel?: KernelRunView | null;
  epochs: EpochPoint[];
  base: EvalNumbers | null;
  outcome: FineTuneOutcome | null;
  /** The settings of a continue run; a head run keeps its own in `hyperparams`. */
  settings: FineTuneSettings;
  hyperparams: RunView["hyperparams"];
  classNames: string[];
  rows: RunView["rows"];
  tunedModelAssetId: string | null;
  runAssetId: string | null;
}

/** What the screen shows of the run in this session. */
export function viewFromLive(live: LiveRun): RunView {
  return {
    key: "current",
    title: live.title,
    status: live.status,
    method: live.method,
    baseModelName: live.baseModelName,
    encoder: live.encoder,
    // Only a head's outcome says where its encoder ran.
    encoderDevice: (live.outcome as { encoderDevice?: "webgpu" | "wasm" | null } | null)?.encoderDevice ?? null,
    phase: live.phase,
    kernel: live.kernel ?? null,
    epochs: live.epochs,
    base: live.base,
    result: live.outcome?.result ?? null,
    classNames: live.classNames,
    rows: live.rows,
    hyperparams: live.hyperparams,
    earlyStopPatience: live.settings.earlyStopPatience,
    error: live.outcome?.error ?? null,
    warnings: live.outcome?.warnings ?? [],
    tunedModelAssetId: live.tunedModelAssetId,
    runAssetId: live.runAssetId,
    at: 0,
  };
}

interface Evaluation {
  base?: EvalNumbers | null;
  tuned?: EvalNumbers | null;
  baseConfusion?: number[][] | null;
  tunedConfusion?: number[][] | null;
  classNames?: string[];
}

const asNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function isFineTuneRunAsset(asset: ProjectAsset): boolean {
  return asset.type === "trainingRun" && asset.metadata?.kind === "fineTune" && asset.status !== "archived";
}

/** The model a run made, if it is still there. The run records the model's id, and the model can be deleted afterwards
 *  (Projects, Storage), so with `lookup` an id that no longer finds an asset counts as not kept. */
function keptModelId(asset: ProjectAsset, lookup?: (id: string) => ProjectAsset | null): string | null {
  const named = asset.metadata?.tunedModelAssetId;
  if (typeof named === "string") return !lookup || lookup(named) ? named : null;
  return asset.outputs.find((id) => lookup?.(id)?.type === "modelArtifact") ?? null;
}

/** What a LoRA run's record says of its kernel run. */
function kernelFromAsset(asset: ProjectAsset): KernelRunView | null {
  const m = asset.metadata ?? {};
  const kernel = m.kernel as { label?: unknown; runId?: unknown; folder?: unknown } | undefined;
  if (!kernel || typeof kernel.runId !== "string" || typeof kernel.folder !== "string") return null;
  const stage = typeof m.stage === "string" ? (m.stage as KernelRunView["stage"]) : "starting";
  return {
    label: typeof kernel.label === "string" ? kernel.label : "the kernel",
    runId: kernel.runId,
    folder: kernel.folder,
    stage,
    message: typeof m.message === "string" ? m.message : "",
    log: [],
    contact: "ok",
    steps: [],
    stopping: false,
    adapterBundleId: typeof m.adapterBundleAssetId === "string" ? m.adapterBundleAssetId : null,
    fetching: null,
    fetchError: typeof m.fetchError === "string" ? m.fetchError : null,
    filesOnKernel: m.filesOnKernel !== false,
    files: Array.isArray(m.files) ? (m.files as SavedFile[]) : null,
    detached: asset.status === "running",
    recoveries: Array.isArray(m.recoveries) ? (m.recoveries as RecoveryEntry[]) : [],
    finalSettings: m.finalSettings && typeof m.finalSettings === "object" ? (m.finalSettings as TrainingSplit) : null,
    memoryFailure: m.memoryFailure && typeof m.memoryFailure === "object" ? (m.memoryFailure as KernelRunView["memoryFailure"]) : null,
  };
}

/** A run asset as the screen shows it. `lookup` finds an asset by id, to tell which output of the run is a model. */
export function viewFromAsset(asset: ProjectAsset, lookup?: (id: string) => ProjectAsset | null): RunView {
  const m = asset.metadata ?? {};
  const evaluation = (m.evaluation ?? null) as Evaluation | null;
  const history = Array.isArray(m.history) ? (m.history as EpochPoint[]) : [];
  const rows = (m.rows ?? null) as RunView["rows"];
  return {
    key: asset.id,
    // A LoRA run's record is named for where it ran; the screen shows what the person called it.
    title: m.method === "lora" && typeof m.outputName === "string" ? m.outputName : asset.name.replace(/\s*[\u2014,:-]\s*fine-tuning$/, "").replace(/^Fine-tune: /, ""),
    status: asset.status === "failed" ? "failed" : asset.status === "running" && m.engine === "kernel" ? "running" : m.stoppedByUser ? "stopped" : "done",
    method: m.method === "export-script" ? "export-script" : m.method === "head" ? "head" : m.method === "lora" ? "lora" : "continue",
    baseModelName: typeof m.baseModelName === "string" ? m.baseModelName : typeof m.baseModel === "string" ? m.baseModel : "",
    encoder: isModelEncoderRef(m.encoder) ? m.encoder : null,
    encoderDevice: m.encoderDevice === "webgpu" || m.encoderDevice === "wasm" ? m.encoderDevice : null,
    phase: null,
    kernel: m.method === "lora" ? kernelFromAsset(asset) : null,
    epochs: history,
    base: evaluation?.base ?? null,
    result: evaluation
      ? { bestEpoch: asNumber(m.bestEpoch) ?? 0, base: evaluation.base ?? null, tuned: evaluation.tuned ?? null, baseConfusion: evaluation.baseConfusion ?? null, tunedConfusion: evaluation.tunedConfusion ?? null }
      : null,
    classNames: evaluation?.classNames ?? [],
    rows,
    hyperparams: (m.hyperparams ?? null) as RunView["hyperparams"],
    earlyStopPatience: asNumber((m.earlyStopping as { patience?: unknown } | undefined)?.patience),
    error: typeof m.error === "string" ? m.error : null,
    warnings: Array.isArray(m.warnings) ? (m.warnings as unknown[]).filter((w): w is string => typeof w === "string") : [],
    tunedModelAssetId: keptModelId(asset, lookup),
    runAssetId: asset.id,
    at: asset.updatedAt,
  };
}

/** The headline of a run for the list: validation accuracy (or loss) of the tuned model, else the last epoch's. */
export function headline(view: RunView): string {
  if (view.status === "failed") return "failed";
  if (view.method === "export-script") return "script exported";
  if (view.method === "lora" && view.status === "running") return view.kernel?.stage === "lost" ? "lost contact" : (view.kernel?.message || "running on the kernel").toLowerCase();
  if (view.method === "head" && view.status === "running" && view.phase) return view.phase.phase === "loading" ? "loading the encoder" : view.phase.phase === "reading" ? "reading the rows" : "training";
  const tuned = view.result?.tuned;
  const last = view.epochs[view.epochs.length - 1];
  if (tuned?.accuracy !== undefined) return `${(tuned.accuracy * 100).toFixed(1)}% on validation`;
  if (tuned) return `val loss ${Number(tuned.loss.toPrecision(3))}`;
  if (last?.valAccuracy !== undefined) return `${(last.valAccuracy * 100).toFixed(1)}% val accuracy`;
  if (last?.loss !== undefined) return `loss ${Number(last.loss.toPrecision(3))}`;
  return view.status === "stopped" ? "stopped" : "";
}
