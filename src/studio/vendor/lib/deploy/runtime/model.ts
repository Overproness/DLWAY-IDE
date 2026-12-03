// Loading a bundle's model and asking it things: the runtime proper. The Studio's preview, a published site and the check
// engine all go through this one file, so what is tested is what ships.
//
// It needs the model's library handed to it rather than importing one: a page brings its own from the CDN, the Studio brings
// the one it already has, and a test brings one that runs on the CPU. A model in TF.js layers files runs on TF.js (`tf`); a model
// that was exported to ONNX runs on ONNX Runtime (`ort`, onnx.ts). The bundle's manifest says which.

import type * as TfNamespace from "@tensorflow/tfjs";
import { MANIFEST_PATH, type BundleManifest } from "../bundle/manifest";
import { loadClassicalBundleModel } from "./classical";
import { dirOf, type FileSource } from "./files";
import { loadEngineGlobal, loadEngineScript, preferWebgpu } from "./gpu";
import { finishModel, type LoadedModel, type PredictInput } from "./loaded";
import { loadOnnxModel, type Ort, type OrtOptions } from "./onnx";
import { encodeInput, imageTensor, tabularFeatures, tokenizeWith, type FieldValues, type ImageSource, type Tf } from "./prep";

export type { LoadedModel, PredictInput, RawTensor, TestReport } from "./loaded";

export interface LoadOptions {
  /** TensorFlow.js, for a model in TF.js layers files. */
  tf?: Tf;
  /** ONNX Runtime Web (or `onnxruntime-node` in a test), for a model that was exported to ONNX. */
  ort?: Ort;
  source: FileSource;
  /** Said while something slow happens: the model's files arriving, an encoder downloading. The fraction is how far along, 0 to 1, when that is known. */
  onProgress?: (message: string, fraction?: number) => void;
  /** Where a head's encoder library is imported from. The pinned transformers.js unless a test (or a page that hosts its own copy) says otherwise. */
  encoderLibrary?: string;
  /** ONNX Runtime's own settings for this page (where its engine files are, how a session is made), for a page that cannot take the manifest's. */
  onnx?: OrtOptions;
  /**
   * Run the model on the WebGPU build the manifest names, where this browser has WebGPU and the model gives its sample answers on it (gpu.ts). Off unless asked: a published page asks
   * (mountApp and DLWAY.load do by default); the Studio's checks and frames do not. A page that hands in its own ONNX Runtime settings is not moved off them.
   */
  webgpu?: boolean;
}

interface WeightGroup {
  paths: string[];
  weights: TfNamespace.io.WeightsManifestEntry[];
}

function concat(buffers: ArrayBuffer[]): ArrayBuffer {
  if (buffers.length === 1) return buffers[0];
  const out = new Uint8Array(buffers.reduce((sum, b) => sum + b.byteLength, 0));
  let offset = 0;
  for (const buffer of buffers) {
    out.set(new Uint8Array(buffer), offset);
    offset += buffer.byteLength;
  }
  return out.buffer;
}

/** Reads the manifest of a bundle and checks it is one this runtime understands. */
export async function readManifest(source: FileSource): Promise<BundleManifest> {
  let manifest: BundleManifest;
  try {
    manifest = JSON.parse(await source.readText(MANIFEST_PATH)) as BundleManifest;
  } catch (error) {
    throw new Error(`Could not read ${MANIFEST_PATH}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (manifest?.kind !== "dlway-bundle") throw new Error(`${MANIFEST_PATH} is not a DLWAY bundle.`);
  if (manifest.formatVersion !== 1) throw new Error(`This bundle is format ${String(manifest.formatVersion)}; this runtime reads format 1. Use the runtime that came with the bundle.`);
  return manifest;
}

/** Loads a bundle's model, ready to answer. */
export async function loadModel(options: LoadOptions): Promise<LoadedModel> {
  const { source } = options;
  const manifest = await readManifest(source);
  if (manifest.model.format === "classical") return loadClassicalBundleModel({ source, manifest, model: manifest.model });
  const gpu = options.webgpu && manifest.runtime.backend !== "classical" ? manifest.runtime.webgpu : undefined;
  const noted = (model: LoadedModel, note: string): LoadedModel => Object.assign(model, { engineNote: note });

  if (manifest.model.format === "onnx") {
    const ort = options.ort;
    if (!ort) throw new Error("ONNX Runtime is not loaded on this page. Add its script tag before the DLWAY runtime's.");
    const model = manifest.model;
    if (!gpu || options.onnx) return loadOnnxModel({ ...options, ort, manifest, model });
    return preferWebgpu(
      source,
      async (from) => {
        const gpuOrt = await loadEngineGlobal<Ort>(gpu, "ort");
        return loadOnnxModel({ ...options, source: from, ort: gpuOrt, manifest, model, onnx: { wasmPaths: dirOf(gpu.url), session: { executionProviders: ["webgpu"] } } });
      },
      async (from, note) => noted(await loadOnnxModel({ ...options, source: from, ort, manifest, model }), note),
      options.onProgress,
    );
  }

  const tf = options.tf;
  if (!tf) throw new Error("TensorFlow.js is not loaded on this page. Add its script tag before the DLWAY runtime's.");
  if (!gpu) return loadTfjsModel({ ...options, tf }, manifest);
  // TF.js's WebGPU back end adds itself to the page's TF.js; a TF.js handed in from elsewhere would not get it.
  if (tf !== (globalThis as { tf?: Tf }).tf) return noted(await loadTfjsModel({ ...options, tf }, manifest), "WebGPU was not used: the TensorFlow.js given to the runtime is not the page's own.");
  const usualBackend = tf.getBackend();
  return preferWebgpu(
    source,
    async (from) => {
      await loadEngineScript(gpu);
      if (!(await tf.setBackend("webgpu"))) throw new Error("TensorFlow.js could not start its WebGPU back end");
      await tf.ready();
      return loadTfjsModel({ ...options, source: from, tf }, manifest);
    },
    async (from, note) => {
      // Back to the back end the page had (WebGL where there is one), as if WebGPU had not been asked for.
      if (tf.getBackend() !== usualBackend && !(await tf.setBackend(usualBackend && usualBackend !== "webgpu" ? usualBackend : "webgl"))) await tf.setBackend("cpu");
      return noted(await loadTfjsModel({ ...options, source: from, tf }, manifest), note);
    },
    options.onProgress,
  );
}

async function loadTfjsModel({ tf, source, onProgress, encoderLibrary }: LoadOptions & { tf: Tf }, manifest: BundleManifest): Promise<LoadedModel> {
  const { signature } = manifest;

  const modelJson = JSON.parse(await source.readText(manifest.model.url)) as { modelTopology: unknown; weightsManifest?: WeightGroup[] };
  const dir = dirOf(manifest.model.url);
  const groups = modelJson.weightsManifest ?? [];
  const paths = groups.flatMap((g) => g.paths);
  const weightSpecs = groups.flatMap((g) => g.weights);
  let arrived = 0;
  const weightData =
    paths.length > 0
      ? concat(
          await Promise.all(
            paths.map(async (p) => {
              const buffer = await source.read(dir + p);
              arrived += 1;
              onProgress?.(`Downloading the model: ${arrived} of ${paths.length} file${paths.length === 1 ? "" : "s"}`, arrived / paths.length);
              return buffer;
            }),
          ),
        )
      : new ArrayBuffer(0);
  const model = await tf.loadLayersModel(tf.io.fromMemory({ modelTopology: modelJson.modelTopology as object, weightSpecs, weightData }));

  /** The tensor a model reads for one input. The caller disposes it. */
  async function tensorFor(input: PredictInput): Promise<TfNamespace.Tensor> {
    const kind = signature.input;
    switch (kind.kind) {
      case "tabular":
        return tf.tensor2d([tabularFeatures(kind, input as FieldValues)]);
      case "text": {
        if (typeof input !== "string") throw new Error("This model reads text. Give it a string.");
        return tf.tensor2d([tokenizeWith(kind.tokenizer, input, kind.maxLength)], [1, kind.maxLength], "int32");
      }
      case "image":
        return imageTensor(tf, input as ImageSource, kind);
      case "encoded": {
        const vector = await encodeInput(kind.encoder, input as string | Blob, (message) => onProgress?.(message), encoderLibrary);
        return tf.tensor2d([Array.from(vector)], [1, vector.length]);
      }
      case "tensor": {
        const raw = input as { tensor: number[]; shape?: number[] };
        if (!raw || !Array.isArray(raw.tensor)) throw new Error("Give this model { tensor: number[], shape?: number[] }.");
        return tf.tensor(raw.tensor, [1, ...(raw.shape ?? kind.shape)]);
      }
      case "audio":
        throw new Error("Audio input is not supported yet.");
    }
  }

  /** Runs the model on a tensor and reads every output as a row of numbers. Disposes the tensor. */
  async function run(x: TfNamespace.Tensor): Promise<number[][]> {
    let output: TfNamespace.Tensor | TfNamespace.Tensor[];
    try {
      output = tf.tidy(() => model.predict(x)) as TfNamespace.Tensor | TfNamespace.Tensor[];
    } finally {
      x.dispose();
    }
    const outputs = Array.isArray(output) ? output : [output];
    try {
      return await Promise.all(outputs.map(async (t) => Array.from(await t.data())));
    } finally {
      outputs.forEach((t) => t.dispose());
    }
  }

  return finishModel(manifest, source, {
    backend: tf.getBackend(),
    parameterCount: model.countParams(),
    predictRaw: async (input) => run(await tensorFor(input)),
    predictZeros: (shape) => run(tf.zeros([1, ...shape])),
    predictTensor: ({ data, shape, dtype }) => run(tf.tensor(Array.from(data), [1, ...shape], dtype === "int32" || dtype === "int64" ? "int32" : "float32")),
    dispose: () => model.dispose(),
  });
}
