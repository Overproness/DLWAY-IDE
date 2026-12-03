// A model trained outside the browser (the Python runner) and brought back: what that run's own model answered for a few rows, so a deployed copy, converted to TensorFlow.js, can be held to
// it, and where it was trained, for the model card.

import { getAsset } from "@/lib/project-store";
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
  const run = nativeRunOf(projectId, modelAssetId);
  if (!run || !isSamples(run.nativeSamples)) return null;
  const full = weights === "float32";
  // Float32 on another device adds up in another order: agreement to about the third digit is what the conversion can be held to.
  return { ...run.nativeSamples, runtime: String(run.runtime), blocking: full, tolerance: full ? { abs: 2e-3, rel: 1e-2 } : { abs: 5e-2, rel: 5e-2 } };
}

/** "Trained outside the browser with PyTorch on an NVIDIA GeForce RTX 3050", for the card; null for a browser model. */
export function nativeTrainingLine(runMeta: Record<string, unknown>): string | null {
  const runtime = typeof runMeta.runtime === "string" ? runMeta.runtime : "";
  if (!runtime.startsWith("native")) return null;
  const hardware = runMeta.hardware as { device?: unknown; name?: unknown } | undefined;
  const where = typeof hardware?.name === "string" ? hardware.name : typeof hardware?.device === "string" ? (hardware.device === "cpu" ? "the processor" : hardware.device) : null;
  return `Trained outside the browser with ${runtime === "native-pytorch" ? "PyTorch" : runtime}${where ? ` on ${where}` : ""}; the page runs a TensorFlow.js copy of it.`;
}
