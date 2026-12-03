// Pretrained Hugging Face model deployment path, via transformers.js.
//
// This is deliberately separate from the dlway-tfjs path (lib/ml/modelArtifact.ts
// + modelRegistry.ts): transformers.js only has hardcoded forward-pass
// implementations for known Transformers architectures exported to ONNX — it
// cannot execute an arbitrary custom graph built in the Model Builder. It runs
// entirely on the MAIN THREAD (it manages its own WASM/ONNX Runtime Web
// backend + model cache), unrelated to tfjs-worker.js's training sandbox.
//
// @huggingface/transformers is dynamic-imported (not a static top-level
// import) so its WASM/ONNX runtime is only fetched when a user actually opts
// into deploying a pretrained HF model — the tf.js-only path stays light.

import type { ModalityInput, ModalityOutput } from "./modelArtifact";

export interface HFModelSelection {
  modelId: string;
  task: string;
}

export interface HFProgressInfo {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type HFPipeline = any;

/** Known pipeline tasks worth surfacing in the UI, with their modality pair. */
export const HF_TASK_OPTIONS: {
  value: string;
  label: string;
  modality: { input: ModalityInput; output: ModalityOutput };
}[] = [
  { value: "text-classification", label: "Text Classification", modality: { input: "text", output: "classification" } },
  { value: "zero-shot-classification", label: "Zero-Shot Text Classification", modality: { input: "text", output: "classification" } },
  { value: "token-classification", label: "Token Classification (NER)", modality: { input: "text", output: "classification" } },
  { value: "question-answering", label: "Question Answering", modality: { input: "text", output: "text" } },
  { value: "summarization", label: "Summarization", modality: { input: "text", output: "text" } },
  { value: "translation", label: "Translation", modality: { input: "text", output: "text" } },
  { value: "text-generation", label: "Text Generation", modality: { input: "text", output: "text" } },
  { value: "fill-mask", label: "Fill-Mask", modality: { input: "text", output: "text" } },
  { value: "image-classification", label: "Image Classification", modality: { input: "image", output: "classification" } },
  { value: "zero-shot-image-classification", label: "Zero-Shot Image Classification", modality: { input: "image", output: "classification" } },
  { value: "image-to-text", label: "Image-to-Text (Captioning)", modality: { input: "image", output: "text" } },
  { value: "object-detection", label: "Object Detection", modality: { input: "image", output: "unknown" } },
  { value: "automatic-speech-recognition", label: "Speech Recognition", modality: { input: "audio", output: "text" } },
  { value: "audio-classification", label: "Audio Classification", modality: { input: "audio", output: "classification" } },
];

export function inferModalityFromTask(
  task: string,
): { input: ModalityInput; output: ModalityOutput } {
  return (
    HF_TASK_OPTIONS.find((t) => t.value === task)?.modality ?? {
      input: "unknown",
      output: "unknown",
    }
  );
}

/** Loads (and caches, via transformers.js's own Cache API usage) a pretrained HF pipeline. */
export async function loadHFPipeline(
  selection: HFModelSelection,
  onProgress?: (info: HFProgressInfo) => void,
): Promise<HFPipeline> {
  const { pipeline, env } = await import("@huggingface/transformers");
  (await import("@/lib/ai/runtime-assets")).configureInternalModels(env);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return pipeline(selection.task as any, selection.modelId, {
    progress_callback: onProgress,
  });
}

/** Thin wrapper — transformers.js pipelines already handle task-specific pre/post-processing internally. */
export async function runHFInference(
  pipe: HFPipeline,
  input: unknown,
): Promise<unknown> {
  return pipe(input);
}
