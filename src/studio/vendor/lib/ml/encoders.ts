// Pretrained encoders, run in the browser: a sentence or a picture goes in, a vector of numbers comes out. A small model trained on
// those vectors (a "head") is how a pretrained model is tuned here, since transformers.js can run an encoder but cannot back-propagate
// through it. Used by Fine-Tune to embed a dataset's rows once, and by Deployment to embed an input before the head reads it.
//
// It runs on the MAIN THREAD, as Deployment's Hugging Face path does: an ONNX runtime in a Turbopack worker crashes at module
// evaluation (see lib/ml/preprocessing/worker-entry.ts). So it works in small batches that yield to the UI between them.
//
// Two facts measured on 10 and 12 October 2026 shape it:
//  - A quantized (q8) encoder's vector for a sentence depends on what else was in its batch: the quantization scales are worked out
//    per batch (cosine 0.95 to 0.99 between a sentence alone and the same sentence in a batch of six). A full-precision (fp32)
//    vector does not (cosine 1). Serving embeds one input at a time, so a head trained on batched q8 vectors would meet different
//    numbers in use. A quantized encoder therefore embeds one input per call, here and when serving.
//  - An image encoder answers with every token's vector, [n, tokens, dim] ([1, 257, 384] for dinov2-small). The vector of an image is
//    the first token (the CLS token) or the mean of all of them; the choice is part of the encoder's record.
//
// Deliberately imports no TF.js and loads transformers.js only when an encoder is first needed.

import type { ModelEncoderRef } from "./modelArtifact";

export type EncoderDtype = ModelEncoderRef["dtype"];
/** What chooses an encoder: everything in its record except the size of its vectors, which only running it can say. */
export type EncoderSpec = Omit<ModelEncoderRef, "dimension">;
/** A sentence, or a picture. */
export type EncoderInput = string | Blob;

/** Whether an input's vector is the same alone as in a batch. */
export function isBatchInvariant(dtype: EncoderDtype): boolean {
  return dtype === "fp32" || dtype === "fp16";
}

/** Where an encoder runs: the graphics card through WebGPU, or the processor through WebAssembly. */
export type EncoderDevice = "webgpu" | "wasm";

/** Which device to run an encoder on. Measured (finetune_module_plan.md, 10.2): a picture encoder at full precision is about five times
 *  faster on the GPU, and its vectors are the same as on the processor, so the choice changes how long a run takes and nothing it makes.
 *  Nothing else gains: a text encoder is too small for the GPU to pay, and a quantized one is slower there than on the processor. */
export function chooseEncoderDevice(spec: Pick<EncoderSpec, "kind" | "dtype">, gpuAvailable: boolean): EncoderDevice {
  return gpuAvailable && spec.kind === "image" && spec.dtype === "fp32" ? "webgpu" : "wasm";
}

/** Whether this browser has a GPU it will let a page use. */
async function webGpuAvailable(): Promise<boolean> {
  try {
    const gpu = (globalThis as { navigator?: { gpu?: { requestAdapter(): Promise<unknown> } } }).navigator?.gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** How many inputs one call may take: as many as is fast where the batch does not change the answer, one where it does. */
export function encoderBatchSize(dtype: EncoderDtype): number {
  return isBatchInvariant(dtype) ? 16 : 1;
}

export interface EncoderProgress {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

/** What runs the encoder: transformers.js, or a stand-in in a test. `run` answers one batch as [n, dimension]. */
export interface EncoderRuntime {
  run(inputs: unknown[]): Promise<{ data: ArrayLike<number>; dims: number[] }>;
  /** A small input of the right kind, to learn how many numbers a vector has. */
  probe(): Promise<unknown>;
  /** Turns what a caller has (a string, a blob) into what `run` takes. */
  prepare?(input: EncoderInput): Promise<unknown>;
  /** Where it runs, when that is worth saying. */
  device?: EncoderDevice;
}

export type RuntimeFactory = (spec: EncoderSpec, onProgress?: (info: EncoderProgress) => void) => Promise<EncoderRuntime>;

export interface EmbedProgress {
  done: number;
  total: number;
  /** Inputs embedded per second so far, not counting the ones already known. */
  rowsPerSecond: number;
  /** How many of the inputs were already embedded this session. */
  cached: number;
}

export interface EmbedOptions {
  signal?: AbortSignal;
  onProgress?: (progress: EmbedProgress) => void;
  /** A name for each input, to remember its vector by this session. A picture read from storage is a new object every time it is
   *  read, so it cannot be remembered as itself; the name of its file can. */
  keys?: readonly string[];
}

export interface LoadedEncoder {
  ref: ModelEncoderRef;
  /** Where the encoder runs. */
  device: EncoderDevice;
  /** The vectors of `inputs`, one after another: `inputs.length × ref.dimension` numbers. */
  embed(inputs: readonly EncoderInput[], options?: EmbedOptions): Promise<Float32Array>;
}

export class EncoderCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "EncoderCancelled";
  }
}

// ── Pooling ─────────────────────────────────────────────────────────────────

/** Reduces tokens to one vector per input and, when asked, scales each to length 1. `data` is [n, tokens, dim], row-major. */
export function poolTokens(data: ArrayLike<number>, dims: readonly number[], pooling: "mean" | "cls", normalize: boolean): { data: Float32Array; dims: [number, number] } {
  if (dims.length === 2) return { data: scaled(Float32Array.from(data as ArrayLike<number>), dims[1], normalize), dims: [dims[0], dims[1]] };
  if (dims.length !== 3) throw new Error(`The encoder answered with ${dims.length} dimensions; expected [inputs, tokens, size] or [inputs, size].`);
  const [n, tokens, size] = dims;
  const out = new Float32Array(n * size);
  for (let i = 0; i < n; i++) {
    const base = i * tokens * size;
    if (pooling === "cls") {
      for (let d = 0; d < size; d++) out[i * size + d] = data[base + d];
    } else {
      for (let t = 0; t < tokens; t++) for (let d = 0; d < size; d++) out[i * size + d] += data[base + t * size + d];
      for (let d = 0; d < size; d++) out[i * size + d] /= tokens;
    }
  }
  return { data: scaled(out, size, normalize), dims: [n, size] };
}

function scaled(vectors: Float32Array, size: number, normalize: boolean): Float32Array {
  if (!normalize) return vectors;
  for (let offset = 0; offset < vectors.length; offset += size) {
    let sum = 0;
    for (let d = 0; d < size; d++) sum += vectors[offset + d] * vectors[offset + d];
    const length = Math.sqrt(sum) || 1;
    for (let d = 0; d < size; d++) vectors[offset + d] /= length;
  }
  return vectors;
}

// ── The default runtime: transformers.js ────────────────────────────────────

export const transformersRuntime: RuntimeFactory = async (spec, onProgress) => {
  const hf = await import("@huggingface/transformers");
  (await import("@/lib/ai/runtime-assets")).configureInternalModels(hf.env);
  const task = spec.kind === "text" ? "feature-extraction" : "image-feature-extraction";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const make = (device: EncoderDevice): Promise<any> => hf.pipeline(task as any, spec.modelId, { dtype: spec.dtype, ...(device === "webgpu" ? { device: "webgpu" } : {}), progress_callback: onProgress } as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pipe: any = null;
  let device: EncoderDevice = "wasm";
  if (chooseEncoderDevice(spec, await webGpuAvailable()) === "webgpu") {
    try {
      // A session can be made and then fail on its first run (out of memory, an operator the GPU lacks): find that out now, and stay on the processor.
      const onGpu = await make("webgpu");
      await onGpu(new hf.RawImage(new Uint8ClampedArray(32 * 32 * 3).fill(128), 32, 32, 3));
      pipe = onGpu;
      device = "webgpu";
    } catch {
      pipe = null;
    }
  }
  pipe ??= await make("wasm");
  return {
    device,
    async run(inputs) {
      if (spec.kind === "text") {
        // The pipeline pools with the attention mask, which a padded batch needs and only it can do.
        const out = await pipe(inputs, { pooling: spec.pooling ?? "mean", normalize: spec.normalize });
        return { data: out.data as ArrayLike<number>, dims: out.dims as number[] };
      }
      const out = await pipe(inputs);
      const pooled = poolTokens(out.data as ArrayLike<number>, out.dims as number[], spec.pooling ?? "cls", spec.normalize);
      return { data: pooled.data, dims: pooled.dims };
    },
    async probe() {
      return spec.kind === "text" ? "hello world" : new hf.RawImage(new Uint8ClampedArray(32 * 32 * 3).fill(128), 32, 32, 3);
    },
    async prepare(input) {
      return typeof input === "string" || spec.kind === "text" ? input : hf.RawImage.fromBlob(input);
    },
  };
};

// ── Loading, and the vectors of this session ────────────────────────────────

/** Names an encoder's settings: a different pooling or precision is a different space of vectors. */
export function encoderKey(spec: EncoderSpec): string {
  return [spec.kind, spec.modelId, spec.dtype, spec.pooling ?? "-", spec.normalize ? "n" : "-"].join("|");
}

/** Past this many numbers (32 MB) the session's remembered vectors are dropped and started again. */
const CACHE_LIMIT_FLOATS = 8_000_000;

class VectorCache {
  private strings = new Map<string, Float32Array>();
  private blobs = new WeakMap<Blob, Float32Array>();
  private floats = 0;

  /** A text is remembered as itself, a picture by its name when it has one and by the object otherwise. A name cannot be mistaken for a
   *  text: it carries a prefix that a text of that exact form would have to share. */
  get(input: EncoderInput, key?: string): Float32Array | undefined {
    if (key !== undefined) return this.strings.get(`\u0000${key}`);
    return typeof input === "string" ? this.strings.get(input) : this.blobs.get(input);
  }

  set(input: EncoderInput, vector: Float32Array, key?: string): void {
    if (key === undefined && typeof input !== "string") {
      this.blobs.set(input, vector);
      return;
    }
    if (this.floats + vector.length > CACHE_LIMIT_FLOATS) {
      this.strings.clear();
      this.floats = 0;
    }
    this.strings.set(key !== undefined ? `\u0000${key}` : (input as string), vector);
    this.floats += vector.length;
  }
}

const loaded = new Map<string, Promise<LoadedEncoder>>();
const vectors = new Map<string, VectorCache>();
let defaultFactory: RuntimeFactory | null = null;

/** Replaces what runs encoders when a caller does not pass its own: for a test that exercises code which loads encoders for itself
 *  (Deployment), not for the app. Pass null to go back to transformers.js. */
export function setEncoderRuntimeFactory(factory: RuntimeFactory | null): void {
  defaultFactory = factory;
  clearEncoderCaches();
}

/** Forgets every loaded encoder and every remembered vector. */
export function clearEncoderCaches(): void {
  loaded.clear();
  vectors.clear();
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Loads an encoder (downloading it the first time; the browser keeps it), and learns how many numbers its vectors have. The same
 *  encoder asked for twice is loaded once. */
export function loadEncoder(spec: EncoderSpec, options: { onProgress?: (info: EncoderProgress) => void; factory?: RuntimeFactory } = {}): Promise<LoadedEncoder> {
  const key = encoderKey(spec) + (options.factory ? `|custom:${loadedFactories.id(options.factory)}` : "");
  const existing = loaded.get(key);
  if (existing) return existing;
  const started = (async (): Promise<LoadedEncoder> => {
    const runtime = await (options.factory ?? defaultFactory ?? transformersRuntime)(spec, options.onProgress);
    const probe = await runtime.run([await runtime.probe()]);
    const dimension = probe.dims[probe.dims.length - 1];
    if (!Number.isInteger(dimension) || dimension <= 0) throw new Error("The encoder did not answer with a vector.");
    const ref: ModelEncoderRef = { ...spec, dimension };
    const cache = vectors.get(key) ?? new VectorCache();
    vectors.set(key, cache);
    const batchSize = encoderBatchSize(spec.dtype);

    return {
      ref,
      device: runtime.device ?? "wasm",
      async embed(inputs, embedOptions = {}) {
        const { signal, onProgress, keys } = embedOptions;
        const out = new Float32Array(inputs.length * dimension);
        const missing: number[] = [];
        inputs.forEach((input, index) => {
          const known = cache.get(input, keys?.[index]);
          if (known) out.set(known, index * dimension);
          else missing.push(index);
        });
        const cached = inputs.length - missing.length;
        const startedAt = performance.now();
        onProgress?.({ done: cached, total: inputs.length, rowsPerSecond: 0, cached });
        for (let at = 0; at < missing.length; at += batchSize) {
          if (signal?.aborted) throw new EncoderCancelled();
          const indices = missing.slice(at, at + batchSize);
          const prepared = await Promise.all(indices.map((index) => (runtime.prepare ? runtime.prepare(inputs[index]) : inputs[index])));
          const answer = await runtime.run(prepared);
          const size = answer.dims[answer.dims.length - 1];
          if (size !== dimension || answer.data.length !== indices.length * dimension) throw new Error(`The encoder answered with vectors of ${size} numbers; ${dimension} were expected.`);
          indices.forEach((index, k) => {
            const vector = Float32Array.from({ length: dimension }, (_, d) => answer.data[k * dimension + d]);
            out.set(vector, index * dimension);
            cache.set(inputs[index], vector, keys?.[index]);
          });
          const elapsed = (performance.now() - startedAt) / 1000;
          onProgress?.({ done: cached + at + indices.length, total: inputs.length, rowsPerSecond: elapsed > 0 ? (at + indices.length) / elapsed : 0, cached });
          await yieldToUi();
        }
        return out;
      },
    };
  })();
  loaded.set(key, started);
  started.catch(() => loaded.delete(key));
  return started;
}

/** Gives each custom factory a number, so two tests' stand-ins are never mistaken for one encoder. */
const loadedFactories = (() => {
  const ids = new WeakMap<object, number>();
  let next = 1;
  return { id: (factory: object) => ids.get(factory) ?? (ids.set(factory, next), next++) };
})();
