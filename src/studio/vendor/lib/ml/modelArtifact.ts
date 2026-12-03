// Self-contained, text-safe serialization for trained TF.js models.
//
// DLWAY's project files are persisted entirely as UTF-8 text (see
// CodeEditor.tsx's scanDirectory, which reads every file via `file.text()`),
// so model weights are base64-encoded into a single JSON file rather than
// tf.js's native model.json + binary *.bin shard split. That keeps saved
// models/checkpoints fully compatible with the existing text-only file
// pipeline (folder scanning, Source Control diffing) with zero risk of a
// binary file being mangled by a UTF-8 decode somewhere down the line.
//
// IMPORTANT: `tfjs-worker.js` cannot `import` this module — it is a
// CDN-`importScripts` Web Worker, not part of the Next.js ES module graph.
// The same serialize/deserialize logic is hand-ported as plain JS directly
// inside tfjs-worker.js (search for "dlway" in that file). Keep both in sync.

// Type-only — this file is reachable from CodeEditor.tsx (the default
// Studio view) via modelRegistry.ts's isValidModelArtifactFile, which never
// touches tf at runtime. A *value* import here used to pull the whole tfjs
// bundle into that path regardless (ES modules evaluate every top-level
// import when the module loads, whether or not the specific export you
// wanted uses it), even though the two functions below that actually run tf
// at runtime (serializeModelArtifact/deserializeModelArtifact) are only
// ever called from the Deployment view. Those two now import it lazily —
// see loadTf().
import type * as tf from "@tensorflow/tfjs";
import type { PrepFlowArtifact } from "./preprocessing/serialization";

let tfPromise: Promise<typeof import("@tensorflow/tfjs")> | null = null;
function loadTf(): Promise<typeof import("@tensorflow/tfjs")> {
  return (tfPromise ??= import("@tensorflow/tfjs"));
}

export const MODEL_ARTIFACT_FORMAT_VERSION = 1 as const;

export type ModalityInput = "image" | "text" | "tabular" | "audio" | "unknown";
export type ModalityOutput =
  | "classification"
  | "regression"
  | "text"
  | "image"
  | "unknown";

export interface ModelArtifactModality {
  input: ModalityInput;
  output: ModalityOutput;
}

export interface ModelArtifactTrainingState {
  epoch: number;
  totalEpochs: number;
  metrics?: {
    loss?: number;
    accuracy?: number;
    valLoss?: number;
    valAccuracy?: number;
  };
  // tf.js's public save/load API only persists layer weights + topology —
  // optimizer state (Adam moments, momentum, LR schedule position) cannot be
  // serialized via LayersModel. Resume = fresh optimizer + warm-started
  // weights, not a bit-exact restore. Surfaced in the UI, not just here.
  optimizerNote: "weights-and-topology-only";
}

/** The pretrained encoder a model sits on. A model with one reads the vector the encoder makes of its input —
 *  a sentence embedding, an image embedding — rather than the input itself, so using the model means running
 *  the encoder first, with exactly the settings the model was trained with: a head trained on quantized
 *  vectors is given quantized vectors, and a different pooling is a different space. The encoder's weights are
 *  not in the artifact; they are fetched from the Hugging Face Hub by id and cached by the browser. */
export interface ModelEncoderRef {
  /** What the encoder reads: sentences, or pictures. */
  kind: "text" | "image";
  /** The Hugging Face Hub model id, e.g. "Xenova/all-MiniLM-L6-v2". */
  modelId: string;
  /** The precision of the weights the vectors were made with. */
  dtype: "q8" | "fp32" | "fp16" | "q4";
  /** How a text's token vectors were reduced to one; absent for images. */
  pooling?: "mean" | "cls";
  /** Whether each vector was scaled to length 1. */
  normalize: boolean;
  /** How many numbers the encoder makes of one input — what the model's first layer takes. */
  dimension: number;
}

export const isModelEncoderRef = (value: unknown): value is ModelEncoderRef => {
  const v = value as Partial<ModelEncoderRef> | null | undefined;
  return !!v && (v.kind === "text" || v.kind === "image") && typeof v.modelId === "string" && v.modelId.length > 0 && typeof v.dtype === "string" && typeof v.normalize === "boolean" && typeof v.dimension === "number" && v.dimension > 0;
};

/** One output of a multi-output model: what it predicts and how to read it. The array's order is the order of the model's outputs. */
export interface ModelHeadInfo {
  name: string;
  targetColumn: string;
  taskType: "classification" | "binary" | "regression";
  /** Sorted class labels for a classification or binary head; absent for regression. */
  classNames?: string[];
}

export interface ModelArtifactFile {
  formatVersion: typeof MODEL_ARTIFACT_FORMAT_VERSION;
  kind: "model" | "checkpoint";
  modelName: string;
  savedAt: string;
  framework: "tfjs";
  modality: ModelArtifactModality;
  inputShape: number[];
  /** Label names for classification output, when known (e.g. from a bound Data Hub dataset). */
  classNames?: string[];
  /** Named numeric input columns, for tabular-input models. */
  featureNames?: string[];
  /** For a model with two or more outputs: each one's target, task and classes, in output order. A single-output model has none (see classNames). */
  heads?: ModelHeadInfo[];
  /** Tokenization scheme used for text input/output, so deployment can reconstruct it deterministically. */
  tokenizer?: { scheme: string; vocabSize: number };
  /** Set when the model is a head on a pretrained encoder: its input is the encoder's vector for a text or an image. */
  encoder?: ModelEncoderRef;
  topology: unknown;
  weightSpecs: tf.io.WeightsManifestEntry[];
  weightDataBase64: string;
  trainingState?: ModelArtifactTrainingState;
  /** Fitted preprocessing pipeline bundled with the model for serve-time parity. */
  prepFlow?: PrepFlowArtifact;
}

export interface SaveModelArtifactMeta {
  modelName: string;
  kind: "model" | "checkpoint";
  modality?: ModelArtifactModality;
  inputShape?: number[];
  classNames?: string[];
  featureNames?: string[];
  heads?: ModelHeadInfo[];
  tokenizer?: { scheme: string; vocabSize: number };
  encoder?: ModelEncoderRef;
  trainingState?: ModelArtifactTrainingState;
  prepFlow?: PrepFlowArtifact;
}

// ── base64 <-> ArrayBuffer ───────────────────────────────────────────────────
// Chunked to avoid "Maximum call stack size exceeded" from spreading huge
// typed arrays into String.fromCharCode for larger models.
const BASE64_CHUNK_SIZE = 0x8000;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK_SIZE));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// tf.js's ModelArtifacts.weightData can be a single ArrayBuffer or (newer
// versions) an array of per-shard buffers — normalize to one contiguous buffer.
function concatWeightData(
  weightData: ArrayBuffer | ArrayBuffer[] | undefined,
): ArrayBuffer {
  if (!weightData) return new ArrayBuffer(0);
  if (!Array.isArray(weightData)) return weightData;
  const total = weightData.reduce((sum, b) => sum + b.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const buf of weightData) {
    out.set(new Uint8Array(buf), offset);
    offset += buf.byteLength;
  }
  return out.buffer;
}

function inferInputShapeFromModel(model: tf.LayersModel): number[] {
  const shape = model.inputs[0]?.shape ?? [];
  return shape.filter((d): d is number => typeof d === "number");
}

/** Serializes a trained tf.js model into a single text-safe artifact, in-memory (no disk I/O). */
export async function serializeModelArtifact(
  model: tf.LayersModel,
  meta: SaveModelArtifactMeta,
): Promise<ModelArtifactFile> {
  const tf = await loadTf();
  let captured: tf.io.ModelArtifacts | null = null;
  await model.save(
    tf.io.withSaveHandler(async (artifacts) => {
      captured = artifacts;
      return {
        modelArtifactsInfo: {
          dateSaved: new Date(),
          modelTopologyType: "JSON",
        },
      };
    }),
  );
  if (!captured) {
    throw new Error("Failed to capture model artifacts while saving");
  }
  const artifacts: tf.io.ModelArtifacts = captured;

  const weightData = concatWeightData(
    artifacts.weightData as ArrayBuffer | ArrayBuffer[] | undefined,
  );

  return {
    formatVersion: MODEL_ARTIFACT_FORMAT_VERSION,
    kind: meta.kind,
    modelName: meta.modelName,
    savedAt: new Date().toISOString(),
    framework: "tfjs",
    modality: meta.modality ?? { input: "unknown", output: "unknown" },
    inputShape: meta.inputShape ?? inferInputShapeFromModel(model),
    classNames: meta.classNames,
    featureNames: meta.featureNames,
    heads: meta.heads,
    tokenizer: meta.tokenizer,
    encoder: meta.encoder,
    topology: artifacts.modelTopology,
    weightSpecs: artifacts.weightSpecs ?? [],
    weightDataBase64: arrayBufferToBase64(weightData),
    trainingState: meta.trainingState,
    prepFlow: meta.prepFlow,
  };
}

/** Reconstructs a tf.js model from a saved artifact — round-trips losslessly with serializeModelArtifact. */
export async function deserializeModelArtifact(
  file: ModelArtifactFile,
): Promise<tf.LayersModel> {
  const tf = await loadTf();
  const weightData = base64ToArrayBuffer(file.weightDataBase64);
  return tf.loadLayersModel(
    tf.io.fromMemory(file.topology as object, file.weightSpecs, weightData),
  );
}

/** Rough on-disk size estimate (base64 inflates raw bytes ~4/3) for the pre-save size warning. */
export function estimateArtifactSizeBytes(model: tf.LayersModel): number {
  const rawBytes = model.countParams() * 4; // float32
  return Math.ceil(rawBytes * 1.34);
}

/** Above this, saving still proceeds but a size warning is surfaced (project-folder growth, slow diffs). */
export const LARGE_ARTIFACT_WARNING_BYTES = 150 * 1024 * 1024;

export function isValidModelArtifactFile(value: unknown): value is ModelArtifactFile {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.formatVersion === MODEL_ARTIFACT_FORMAT_VERSION &&
    (v.kind === "model" || v.kind === "checkpoint") &&
    typeof v.modelName === "string" &&
    typeof v.weightDataBase64 === "string"
  );
}
