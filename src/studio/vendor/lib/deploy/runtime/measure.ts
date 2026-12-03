// What a model costs to run, measured where it will run: how long it takes to load, how much memory it holds, and how long one prediction
// takes, on each TensorFlow.js back end this browser offers. The Studio asks the preview frame for it (the frame has a TensorFlow.js of its
// own, so measuring never disturbs the one the Studio trains with).

import { zeroShape } from "./describe";
import type { FileSource } from "./files";
import { loadModel, readManifest, type LoadedModel } from "./model";
import type { Ort, OrtOptions } from "./onnx";
import type { Tf } from "./prep";

export interface BackendMeasurement {
  backend: string;
  ok: boolean;
  /** Why this back end could not be used, when it could not. */
  error?: string;
  loadMs: number;
  /** The first prediction, which on a graphics back end includes compiling its shaders. */
  firstMs: number;
  /** The middle one of the predictions after it. */
  medianMs: number;
  /** What the model holds in memory on this back end. */
  memoryBytes: number;
}

const failed = (backend: string, error: unknown): BackendMeasurement => ({
  backend,
  ok: false,
  error: error instanceof Error ? error.message : String(error),
  loadMs: 0,
  firstMs: 0,
  medianMs: 0,
  memoryBytes: 0,
});

/** Times a loaded model's first and later predictions. The caller disposes the model. */
export async function timePredictions(model: LoadedModel, runs: number): Promise<{ firstMs: number; medianMs: number }> {
  const shape = zeroShape(model.signature.input);
  const time = async () => {
    const start = performance.now();
    await model.predictZeros(shape);
    return performance.now() - start;
  };
  const firstMs = await time();
  const later: number[] = [];
  for (let i = 0; i < runs; i++) later.push(await time());
  later.sort((a, b) => a - b);
  return { firstMs, medianMs: later[Math.floor(later.length / 2)] ?? firstMs };
}

/** A model that runs on ONNX Runtime has the one back end the page loads (WebAssembly), so there is one measurement to make. */
async function measureOnnx({ ort, source, onnx, runs }: { ort: Ort; source: FileSource; onnx?: OrtOptions; runs: number }): Promise<BackendMeasurement[]> {
  const backend = "onnx-wasm";
  try {
    const t0 = performance.now();
    const model = await loadModel({ ort, source, onnx });
    const loadMs = performance.now() - t0;
    try {
      // ONNX Runtime does not say what it holds, so this is the size of the numbers in the model (4 bytes each).
      return [{ backend, ok: true, loadMs, ...(await timePredictions(model, runs)), memoryBytes: model.parameterCount * 4 }];
    } finally {
      model.dispose();
    }
  } catch (error) {
    return [failed(backend, error)];
  }
}

/** Measures the bundle on each of the named back ends, leaving TensorFlow.js on the one it started with. A model that runs on ONNX Runtime has one back end, and is measured on it. */
export async function measureBackends({ tf, ort, source, onnx, backends = ["webgl", "cpu"], runs = 7 }: { tf?: Tf; ort?: Ort; source: FileSource; onnx?: OrtOptions; backends?: string[]; runs?: number }): Promise<BackendMeasurement[]> {
  const manifest = await readManifest(source);
  if (manifest.model.format === "classical") {
    try {
      const t0 = performance.now();
      const model = await loadModel({ source });
      const loadMs = performance.now() - t0;
      return [{ backend: "javascript", ok: true, loadMs, ...(await timePredictions(model, runs)), memoryBytes: model.parameterCount * 8 }];
    } catch (error) {
      return [failed("javascript", error)];
    }
  }
  if (manifest.model.format === "onnx") {
    if (!ort) return [failed("onnx", "ONNX Runtime is not loaded on this page.")];
    return measureOnnx({ ort, source, onnx, runs });
  }
  if (!tf) return [failed("tfjs", "TensorFlow.js is not loaded on this page.")];
  const original = tf.getBackend();
  const out: BackendMeasurement[] = [];
  try {
    for (const backend of backends) {
      try {
        if (!(await tf.setBackend(backend))) {
          out.push(failed(backend, "This browser does not offer it."));
          continue;
        }
        await tf.ready();
        const before = tf.memory().numBytes;
        const t0 = performance.now();
        const model = await loadModel({ tf, source });
        const loadMs = performance.now() - t0;
        try {
          const memoryBytes = Math.max(0, tf.memory().numBytes - before);
          out.push({ backend, ok: true, loadMs, ...(await timePredictions(model, runs)), memoryBytes });
        } finally {
          model.dispose();
        }
      } catch (error) {
        out.push(failed(backend, error));
      }
    }
  } finally {
    await tf.setBackend(original).catch(() => false);
  }
  return out;
}
