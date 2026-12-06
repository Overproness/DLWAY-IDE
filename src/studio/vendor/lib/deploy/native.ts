// A model trained outside the browser (the Python runner) and brought back: what that run's own model answered for a few rows, so a deployed copy, converted to TensorFlow.js, can be held to
// it, and where it was trained, for the model card.

import { getAsset, getProjectAssets } from "@/lib/project-store";
import type { OnnxFileInfo } from "./import/onnxReader";
import type { RecordedSamples } from "@/lib/portable/read";
import type { WeightPrecision } from "./records";

export interface RecordedAnswers extends RecordedSamples {
  /** Which runtime answered them. */
  runtime: string;
  /** Held to the numbers (full-precision weights); weights cut to fewer bits are compared and reported, not refused. */
  blocking: boolean;
  tolerance: { abs: number; rel: number };
}

const isSamples = (value: unknown): value is RecordedSamples => {
  const v = value as RecordedSamples | null;
  return !!v && Array.isArray(v.shape) && Array.isArray(v.inputs) && Array.isArray(v.outputs) && v.inputs.length > 0 && v.inputs.length === v.outputs.length;
};

/** The run behind a model, when it was made natively. */
function nativeRunOf(projectId: string, modelAssetId: string): Record<string, unknown> | null {
  const model = getAsset(modelAssetId, projectId);
  const runId = typeof model?.metadata?.trainingRunId === "string" ? model.metadata.trainingRunId : null;
  const run = runId ? getAsset(runId, projectId) : null;
  const runtime = typeof run?.metadata?.runtime === "string" ? run.metadata.runtime : "";
  return run && runtime.startsWith("native") ? run.metadata : null;
}

export function recordedAnswersOf(projectId: string, modelAssetId: string, weights: WeightPrecision = "float32"): RecordedAnswers | null {
  return recordedAnswersFrom(nativeRunOf(projectId, modelAssetId), weights);
}

/** A native run's own answers (the run record's metadata), held to by a deployed copy of its model. */
export function recordedAnswersFrom(run: Record<string, unknown> | null, weights: WeightPrecision = "float32"): RecordedAnswers | null {
  if (!run || !isSamples(run.nativeSamples)) return null;
  const full = weights === "float32";
  // Float32 on another device adds up in another order: agreement to about the third digit is what the conversion can be held to.
  return { ...run.nativeSamples, runtime: String(run.runtime), blocking: full, tolerance: full ? { abs: 2e-3, rel: 1e-2 } : { abs: 5e-2, rel: 5e-2 } };
}

/** The ONNX file a native run exported itself (`keepImportedOnnx` in lib/portable/importRuns.ts), and the run it came from. */
export interface RunOnnx {
  runAssetId: string;
  runName: string;
  fileName: string;
  hash: string;
  size: number;
  info: OnnxFileInfo;
  /** What the design the run was made from calls its classes: the file itself does not say. */
  classNames?: string[];
}

const isRunOnnx = (value: unknown): value is Omit<RunOnnx, "runAssetId" | "runName"> => {
  const v = value as Partial<RunOnnx> | null;
  return !!v && typeof v.hash === "string" && typeof v.fileName === "string" && typeof v.size === "number" && !!v.info && Array.isArray(v.info.inputs) && Array.isArray(v.info.outputs);
};

/** The native runs of a project that exported an ONNX file, newest first. */
export function runsWithOnnx(projectId: string): RunOnnx[] {
  return getProjectAssets(projectId)
    .filter((asset) => asset.type === "trainingRun" && typeof asset.metadata?.runtime === "string" && asset.metadata.runtime.startsWith("native") && isRunOnnx(asset.metadata.portableOnnx))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((asset) => ({ runAssetId: asset.id, runName: asset.name, ...(asset.metadata.portableOnnx as Omit<RunOnnx, "runAssetId" | "runName">) }));
}

/** The ONNX file the run behind a model exported, when it did. */
export function onnxOfModel(projectId: string, modelAssetId: string): RunOnnx | null {
  const model = getAsset(modelAssetId, projectId);
  const runId = typeof model?.metadata?.trainingRunId === "string" ? model.metadata.trainingRunId : null;
  return runId ? (runsWithOnnx(projectId).find((r) => r.runAssetId === runId) ?? null) : null;
}

/** "Trained outside the browser with PyTorch on an NVIDIA GeForce RTX 3050", for the card; null for a browser model. */
export function nativeTrainingLine(runMeta: Record<string, unknown>): string | null {
  const runtime = typeof runMeta.runtime === "string" ? runMeta.runtime : "";
  if (!runtime.startsWith("native")) return null;
  const hardware = runMeta.hardware as { device?: unknown; name?: unknown } | undefined;
  const where = typeof hardware?.name === "string" ? hardware.name : typeof hardware?.device === "string" ? (hardware.device === "cpu" ? "the processor" : hardware.device) : null;
  return `Trained outside the browser with ${runtime === "native-pytorch" ? "PyTorch" : runtime}${where ? ` on ${where}` : ""}; the page runs a TensorFlow.js copy of it.`;
}
