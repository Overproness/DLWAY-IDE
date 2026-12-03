// Turning what a person gives a model into the tensor it reads, by the model's signature. Part of the runtime that ships in
// a bundle: it imports only types, so the same code runs in the Studio, in a browser tab and inside a built bundle.
//
// Each function matches what the Studio's own preprocessing does (lib/ml/preprocessing/*, lib/ml/encoders.ts), and
// __tests__/deploy/runtimePrep.test.ts holds the two together on the same inputs.

import type * as TfNamespace from "@tensorflow/tfjs";
import type { ModelEncoderRef } from "../../ml/modelArtifact";
import type { SignatureField, SignatureInput } from "../signature/types";
import { runProgram, type Cell, type Row } from "./program";

export type Tf = typeof TfNamespace;

/** The transformers.js a head's encoder is loaded from, pinned like the page that lib/ml/standaloneExport.ts builds. */
export const ENCODER_LIBRARY_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0";

// ── Tabular ──────────────────────────────────────────────────────────────────

export type FieldValues = Record<string, number | string | boolean | null | undefined>;

/** One field's value as a number. A missing value takes the field's starting value, or is an error: never a hidden 0. */
export function fieldNumber(field: SignatureField, raw: FieldValues[string]): number {
  const value = raw === undefined || raw === null || raw === "" ? field.default : raw;
  if (value === undefined || value === null || value === "") throw new Error(`Enter a value for ${field.label}.`);
  const n = typeof value === "boolean" ? (value ? 1 : 0) : typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number, not "${String(value)}".`);
  return n;
}

/** The row of numbers a tabular model takes, in the order of its fields. */
export function tabularRow(fields: SignatureField[], values: FieldValues): number[] {
  return fields.map((field) => fieldNumber(field, values[field.name]));
}

const TRUE_WORDS = new Set(["true", "yes", "1"]);
const FALSE_WORDS = new Set(["false", "no", "0"]);

/**
 * One raw field's value as the cell the prep program reads. A blank takes the field's starting value, or is a missing value that the program may fill (a field the
 * preprocessing filled is not "required") and otherwise is an error that names the field: never a hidden 0.
 */
export function rawCell(field: SignatureField, raw: FieldValues[string]): Cell {
  const blank = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
  const value = blank ? field.default : raw;
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    if (field.required) throw new Error(`Enter a value for ${field.label}.`);
    return null;
  }
  switch (field.type) {
    case "number":
    case "integer": {
      const n = typeof value === "boolean" ? (value ? 1 : 0) : typeof value === "number" ? value : Number(String(value).trim());
      if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number, not "${String(value)}".`);
      return n;
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      const word = String(value).trim().toLowerCase();
      if (TRUE_WORDS.has(word)) return true;
      if (FALSE_WORDS.has(word)) return false;
      throw new Error(`${field.label} must be yes or no, not "${String(value)}".`);
    }
    default:
      return typeof value === "string" ? value : String(value);
  }
}

/** The numbers a tabular model reads for what a person entered: the values themselves, or what the prep program makes of the raw columns. */
export function tabularFeatures(input: Extract<SignatureInput, { kind: "tabular" }>, values: FieldValues): number[] {
  if (!input.prep) return tabularRow(input.fields, values);
  const raw: Row = {};
  for (const field of input.fields) raw[field.name] = rawCell(field, values[field.name]);
  return runProgram(input.prep, raw);
}

/** Fields whose value lies outside the range seen in training. Allowed, and worth saying. */
export function outOfRange(fields: SignatureField[], values: FieldValues): { field: SignatureField; value: number }[] {
  const out: { field: SignatureField; value: number }[] = [];
  for (const field of fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = typeof raw === "boolean" ? (raw ? 1 : 0) : Number(raw);
    if (Number.isFinite(n) && ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max))) out.push({ field, value: n });
  }
  return out;
}

// ── Text ─────────────────────────────────────────────────────────────────────

function hashToken(token: string, vocabSize: number): number {
  let hash = 0;
  for (let i = 0; i < token.length; i++) hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
  return (hash % (vocabSize - 1)) + 1; // id 0 is padding
}

/** Pads with 0, or cuts, to `length`. */
const fitLength = (ids: number[], length: number): number[] => (ids.length >= length ? ids.slice(0, length) : [...ids, ...new Array<number>(length - ids.length).fill(0)]);

/** PrepFlow's hashing of a word: djb2 over its UTF-16 units, as an unsigned 32-bit number. */
function djb2(word: string): number {
  let h = 5381;
  for (let i = 0; i < word.length; i++) h = ((h << 5) + h) ^ word.charCodeAt(i);
  return h >>> 0;
}

/** A text as the ids a text model reads, by the scheme it was trained with, padded with 0 (or cut) to `maxLength`. */
export function tokenizeWith(tokenizer: { scheme: string; vocabSize: number; vocab?: Record<string, number> }, text: string, maxLength: number): number[] {
  switch (tokenizer.scheme) {
    case "whitespace": {
      const vocab = tokenizer.vocab ?? {};
      return fitLength(
        text
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean)
          .map((word) => (Object.prototype.hasOwnProperty.call(vocab, word) ? vocab[word] : 0)),
        maxLength,
      );
    }
    case "wordpiece-hashing":
      return fitLength(
        text
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean)
          .map((word) => (djb2(word) % (tokenizer.vocabSize - 1)) + 1),
        maxLength,
      );
    case "character":
      return fitLength(Array.from(text).map((ch) => (ch.codePointAt(0) ?? 0) % tokenizer.vocabSize), maxLength);
    default:
      return tokenize(text, maxLength, tokenizer.vocabSize);
  }
}

/** The hashing tokenizer's ids for a text, padded with 0 (or cut) to `maxLength`. */
export function tokenize(text: string, maxLength: number, vocabSize: number): number[] {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) || [];
  const ids = tokens.slice(0, maxLength).map((t) => hashToken(t, vocabSize));
  while (ids.length < maxLength) ids.push(0);
  return ids;
}

// ── Pictures ─────────────────────────────────────────────────────────────────

export type ImageSource = Blob | ImageBitmap | HTMLImageElement | HTMLCanvasElement | ImageData;

/** A picture as the batched [1, height, width, channels] tensor of values in 0..1 that the model reads. */
export async function imageTensor(tf: Tf, source: ImageSource, input: Extract<SignatureInput, { kind: "image" }>): Promise<TfNamespace.Tensor> {
  const pixelSource = source instanceof Blob ? await createImageBitmap(source) : source;
  try {
    return tf.tidy(() => {
      const pixels = tf.browser.fromPixels(pixelSource as ImageData, input.channels);
      const resized = tf.image.resizeBilinear(pixels, [input.height, input.width]);
      const scaled = input.scale === "-1..1" ? resized.toFloat().div(127.5).sub(1) : resized.toFloat().div(255);
      return scaled.expandDims(0);
    });
  } finally {
    if (source instanceof Blob && "close" in pixelSource) (pixelSource as ImageBitmap).close();
  }
}

/** The red, green, blue and alpha bytes of a picture, row by row: what a canvas gives, and what `ImageData` and TF.js's own pixel type are. */
export interface PixelBytes {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

const isPixelBytes = (source: unknown): source is PixelBytes => {
  const s = source as Partial<PixelBytes> | null;
  return !!s && typeof s === "object" && typeof s.width === "number" && typeof s.height === "number" && !!s.data && typeof s.data.length === "number" && s.data.length === s.width * s.height * 4;
};

/** The bytes of any picture the page can hold, by drawing it on a canvas the way TF.js's `fromPixels` does. */
export async function readPixels(source: ImageSource): Promise<PixelBytes> {
  if (isPixelBytes(source)) return source;
  const bitmap = source instanceof Blob ? await createImageBitmap(source) : source;
  try {
    const image = bitmap as ImageBitmap & HTMLImageElement;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new Error("This browser cannot read the pixels of a picture.");
    context.drawImage(bitmap as CanvasImageSource, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  } finally {
    if (source instanceof Blob && "close" in bitmap) (bitmap as ImageBitmap).close();
  }
}

/**
 * Pixels scaled to a model's size, as TF.js does it: the first `channels` of red, green, blue and alpha, then `tf.image.resizeBilinear` without aligned corners or half pixels (the
 * older rule, which is what the model was trained with). Values are 0..255; the result is [height, width, channels] row by row.
 */
export function resizeToModel(pixels: PixelBytes, channels: number, height: number, width: number): Float32Array {
  const { width: inW, height: inH, data } = pixels;
  const out = new Float32Array(height * width * channels);
  const rowScale = inH / height;
  const colScale = inW / width;
  for (let y = 0; y < height; y++) {
    const rowFloat = y * rowScale;
    const top = Math.floor(rowFloat);
    const bottom = Math.min(inH - 1, Math.ceil(rowFloat));
    const rowFrac = rowFloat - top;
    for (let x = 0; x < width; x++) {
      const colFloat = x * colScale;
      const left = Math.floor(colFloat);
      const right = Math.min(inW - 1, Math.ceil(colFloat));
      const colFrac = colFloat - left;
      for (let c = 0; c < channels; c++) {
        const topLeft = data[(top * inW + left) * 4 + c];
        const topRight = data[(top * inW + right) * 4 + c];
        const bottomLeft = data[(bottom * inW + left) * 4 + c];
        const bottomRight = data[(bottom * inW + right) * 4 + c];
        const upper = topLeft + (topRight - topLeft) * colFrac;
        const lower = bottomLeft + (bottomRight - bottomLeft) * colFrac;
        out[(y * width + x) * channels + c] = upper + (lower - upper) * rowFrac;
      }
    }
  }
  return out;
}

/** A picture as the numbers `imageTensor` makes, with no TF.js: [1, height, width, channels] in 0..1 (or -1..1), for a model that does not run on it. */
export async function imageArray(source: ImageSource, input: Extract<SignatureInput, { kind: "image" }>): Promise<Float32Array> {
  const values = resizeToModel(await readPixels(source), input.channels, input.height, input.width);
  if (input.scale === "-1..1") for (let i = 0; i < values.length; i++) values[i] = values[i] / 127.5 - 1;
  else for (let i = 0; i < values.length; i++) values[i] = values[i] / 255;
  return values;
}

// ── A head on an encoder ─────────────────────────────────────────────────────

/** Reduces an encoder's token vectors to one vector per input and, when asked, scales each to length 1. `data` is [n, tokens, size] row-major. */
export function poolTokens(data: ArrayLike<number>, dims: readonly number[], pooling: "mean" | "cls", normalize: boolean): Float32Array {
  const n = dims[0];
  const size = dims[dims.length - 1];
  const out = new Float32Array(n * size);
  if (dims.length === 2) {
    for (let i = 0; i < out.length; i++) out[i] = data[i];
  } else if (dims.length === 3) {
    const tokens = dims[1];
    for (let i = 0; i < n; i++) {
      const base = i * tokens * size;
      if (pooling === "cls") {
        for (let d = 0; d < size; d++) out[i * size + d] = data[base + d];
      } else {
        for (let t = 0; t < tokens; t++) for (let d = 0; d < size; d++) out[i * size + d] += data[base + t * size + d];
        for (let d = 0; d < size; d++) out[i * size + d] /= tokens;
      }
    }
  } else {
    throw new Error(`The encoder answered with ${dims.length} dimensions; expected [inputs, tokens, size] or [inputs, size].`);
  }
  if (normalize) {
    for (let offset = 0; offset < out.length; offset += size) {
      let sum = 0;
      for (let d = 0; d < size; d++) sum += out[offset + d] * out[offset + d];
      const length = Math.sqrt(sum) || 1;
      for (let d = 0; d < size; d++) out[offset + d] /= length;
    }
  }
  return out;
}

interface LoadedEncoder {
  hf: { RawImage: { fromBlob(blob: Blob): Promise<unknown> } };
  pipe: (inputs: unknown[], options?: Record<string, unknown>) => Promise<{ data: ArrayLike<number>; dims: number[] }>;
}

const encoders = new Map<string, Promise<LoadedEncoder>>();

/** Whether the browser's Cache API can be used from this page. A frame the Studio sandboxes for its preview throws when `caches` is even looked at. */
function cacheUsable(): boolean {
  try {
    return typeof caches !== "undefined" && !!caches;
  } catch {
    return false;
  }
}

/** Loads an encoder once per page, from transformers.js, with the settings the model was trained with. */
export function loadEncoder(ref: ModelEncoderRef, onProgress?: (message: string) => void, library: string = ENCODER_LIBRARY_URL): Promise<LoadedEncoder> {
  const key = [ref.kind, ref.modelId, ref.dtype].join("|");
  let loading = encoders.get(key);
  if (!loading) {
    loading = (async () => {
      // Keep this browser-fetched URL external in Next's bundlers and in Vite-based tests.
      const hf = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ library);
      // transformers.js keeps the files it downloads in the Cache API, and in the preview's sandboxed frame there is none: without this it fails on its first
      // read of one. The hosted page has it, and the library is left as it is there. (The Hugging Face page's worker, hub/runtime/worker.ts, does the same.)
      const env = (hf as { env?: { useBrowserCache?: boolean; useWasmCache?: boolean } }).env;
      if (env && !cacheUsable()) {
        env.useBrowserCache = false;
        env.useWasmCache = false;
      }
      const task = ref.kind === "text" ? "feature-extraction" : "image-feature-extraction";
      const pipe = await hf.pipeline(task, ref.modelId, {
        dtype: ref.dtype,
        progress_callback: (p: { file?: string; status?: string }) => onProgress?.(`Loading the encoder ${ref.modelId}: ${p.file || p.status || ""}`),
      });
      return { hf, pipe } as LoadedEncoder;
    })();
    encoders.set(key, loading);
    loading.catch(() => encoders.delete(key));
  }
  return loading;
}

/** The vector a head reads for one input: the encoder run on that input alone (a quantized encoder's vector depends on its batch,
 *  and training embedded one input at a time for that reason). */
export async function encodeInput(ref: ModelEncoderRef, input: string | Blob, onProgress?: (message: string) => void, library?: string): Promise<Float32Array> {
  const encoder = await loadEncoder(ref, onProgress, library);
  let vector: Float32Array;
  if (ref.kind === "text") {
    if (typeof input !== "string" || !input.trim()) throw new Error("Enter some text first.");
    const answered = await encoder.pipe([input], { pooling: ref.pooling ?? "mean", normalize: !!ref.normalize });
    vector = Float32Array.from(answered.data as ArrayLike<number>);
  } else {
    if (typeof input === "string") throw new Error("Choose a picture first.");
    const image = await encoder.hf.RawImage.fromBlob(input);
    const tokens = await encoder.pipe([image]);
    vector = poolTokens(tokens.data, tokens.dims, ref.pooling ?? "cls", !!ref.normalize);
  }
  if (vector.length !== ref.dimension) {
    throw new Error(`The encoder answered with ${vector.length} numbers; this model was trained on ${ref.dimension}.`);
  }
  return vector;
}
