// The ONNX back end of the runtime: a model that was exported to ONNX (lib/deploy/onnx/) runs on ONNX Runtime instead of TF.js, with the same inputs and the same answers. What a person
// gives is turned into numbers here, in plain code, because ONNX Runtime has no tf.browser.fromPixels or tf.image.resizeBilinear: those two are written out in prep.ts to do what TF.js
// does, and the bundle's test cases (answers TF.js gave) are what hold this back end to it.
//
// ONNX Runtime is handed in (`ort`), as TF.js is: a page brings its own from the CDN under an integrity hash, and a test brings `onnxruntime-node`.

import type { BundleManifest, BundleModel } from "../bundle/manifest";
import type { FileSource } from "./files";
import { finishModel, type LoadedModel, type PredictInput, type RawTensor } from "./loaded";
import { encodeInput, imageArray, tabularFeatures, tokenizeWith, type FieldValues, type ImageSource } from "./prep";

/** The parts of ONNX Runtime this runtime uses. (`onnxruntime-web` and `onnxruntime-node` both have them.) */
export interface OrtTensor {
  readonly data: unknown;
  readonly dims: readonly number[];
  readonly type: string;
}

export interface OrtSession {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  release?(): Promise<void> | void;
}

export interface Ort {
  InferenceSession: { create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array | Int32Array | BigInt64Array, dims: readonly number[]) => OrtTensor;
  /** Present in the browser build, which keeps its settings here. */
  env?: { wasm?: { wasmPaths?: string | { mjs?: string; wasm?: string }; numThreads?: number } };
}

export interface OrtOptions {
  /** Where ONNX Runtime fetches its engine from: a folder, or an address for each of its two files. Absent, it looks beside its own script. */
  wasmPaths?: string | { mjs?: string; wasm?: string };
  /** How the session is made (ONNX Runtime's session options). Absent, `{ executionProviders: ["wasm"] }`: the browser build, on WebAssembly. */
  session?: Record<string, unknown>;
}

interface Prepared {
  data: ArrayLike<number>;
  shape: number[];
  dtype: "float32" | "int32" | "int64";
}

/** Pixels row by row (height, width, channels) as channels first (channels, height, width), for the models that take them that way. */
function channelsFirst(data: Float32Array, height: number, width: number, channels: number): Float32Array {
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) out[(c * height + y) * width + x] = data[(y * width + x) * channels + c];
  return out;
}

export interface OnnxLoadOptions {
  ort: Ort;
  manifest: BundleManifest;
  model: Extract<BundleModel, { format: "onnx" }>;
  source: FileSource;
  onProgress?: (message: string, fraction?: number) => void;
  encoderLibrary?: string;
  onnx?: OrtOptions;
}

export async function loadOnnxModel({ ort, manifest, model, source, onProgress, encoderLibrary, onnx }: OnnxLoadOptions): Promise<LoadedModel> {
  const { signature } = manifest;
  onProgress?.("Downloading the model…");
  const bytes = new Uint8Array(await source.read(model.url));
  onProgress?.("Starting the model…");
  if (onnx?.wasmPaths !== undefined && ort.env?.wasm) ort.env.wasm.wasmPaths = onnx.wasmPaths;
  const sessionOptions = onnx?.session ?? { executionProviders: ["wasm"] };
  const session = await ort.InferenceSession.create(bytes, sessionOptions);
  const first = [sessionOptions.executionProviders].flat()[0] as string | { name?: string } | undefined;
  const provider = typeof first === "string" ? first : (first?.name ?? "wasm");
  const inputName = session.inputNames[0];
  const inputType = model.onnx.inputs[0]?.type ?? "float";
  const wholeType = inputType === "int64" ? "int64" : inputType === "int32" ? "int32" : "float32";

  /** The numbers the model reads for what a person gave. */
  async function prepare(input: PredictInput): Promise<Prepared> {
    const kind = signature.input;
    switch (kind.kind) {
      case "tabular": {
        const row = tabularFeatures(kind, input as FieldValues);
        return { data: row, shape: [row.length], dtype: wholeType === "float32" ? "float32" : wholeType };
      }
      case "text": {
        if (typeof input !== "string") throw new Error("This model reads text. Give it a string.");
        return { data: tokenizeWith(kind.tokenizer, input, kind.maxLength), shape: [kind.maxLength], dtype: inputType === "int64" ? "int64" : "int32" };
      }
      case "image": {
        const pixels = await imageArray(input as ImageSource, kind);
        return kind.layout === "chw" ? { data: channelsFirst(pixels, kind.height, kind.width, kind.channels), shape: [kind.channels, kind.height, kind.width], dtype: "float32" } : { data: pixels, shape: [kind.height, kind.width, kind.channels], dtype: "float32" };
      }
      case "encoded": {
        const vector = await encodeInput(kind.encoder, input as string | Blob, (message) => onProgress?.(message), encoderLibrary);
        return { data: vector, shape: [vector.length], dtype: "float32" };
      }
      case "tensor": {
        const raw = input as { tensor: number[]; shape?: number[] };
        if (!raw || !Array.isArray(raw.tensor)) throw new Error("Give this model { tensor: number[], shape?: number[] }.");
        return { data: raw.tensor, shape: raw.shape ?? kind.shape, dtype: wholeType };
      }
      case "audio":
        throw new Error("Audio input is not supported yet.");
    }
  }

  // One run at a time: a session of the WebAssembly build refuses a second while one is under way.
  let queue: Promise<unknown> = Promise.resolve();
  function run({ data, shape, dtype }: Prepared): Promise<number[][]> {
    const job = queue.then(async () => {
      const values = dtype === "int64" ? BigInt64Array.from(Array.from(data as ArrayLike<number>, (v) => BigInt(Math.round(v)))) : dtype === "int32" ? Int32Array.from(data as ArrayLike<number>) : Float32Array.from(data as ArrayLike<number>);
      const outputs = await session.run({ [inputName]: new ort.Tensor(dtype, values, [1, ...shape]) });
      // Whole-number outputs (a class's index) come as 64-bit integers, which JSON cannot hold: they are read as numbers.
      return session.outputNames.map((name) => Array.from(outputs[name].data as ArrayLike<number | bigint>, Number));
    });
    queue = job.catch(() => undefined);
    return job;
  }

  const zeros = (shape: number[]): Prepared => ({ data: new Array<number>(shape.reduce((a, b) => a * b, 1)).fill(0), shape, dtype: wholeType });

  return finishModel(manifest, source, {
    backend: `onnx-${provider}`,
    parameterCount: model.onnx.parameters,
    predictRaw: async (input) => run(await prepare(input)),
    predictZeros: (shape) => run(zeros(shape)),
    predictTensor: ({ data, shape, dtype }: RawTensor) => run({ data, shape, dtype: dtype ?? wholeType }),
    dispose: () => {
      void Promise.resolve(session.release?.()).catch(() => undefined);
    },
  });
}
