// WebGPU, for a deployment that asked for it (module plan M11 §4.4; decided 30 November 2026: an option per deployment, off unless the person turns it on).
//
// The page loads its usual library as always (TF.js, which runs on WebGL, or ONNX Runtime's WebAssembly build). When the manifest names a WebGPU build and the browser has WebGPU
// with an adapter, the runtime also loads that build (under its integrity hash), starts the model on it, and holds it to the bundle's sample answers (tests.json, at its own
// tolerance) before using it. Anything that goes wrong (no WebGPU, the script refused, the model not starting, an answer that differs) leaves the model on the usual library, exactly
// as a page without the option runs it, and `engineNote` says why. Only a published page asks for this (mountApp, DLWAY.load): the Studio's checks and frames never do.

import type { GpuEngine } from "../bundle/manifest";
import type { FileSource } from "./files";
import type { LoadedModel } from "./loaded";
import { loadScript, once } from "./script";

/** Whether this browser offers WebGPU and a graphics adapter for it. Never throws. */
export async function hasWebgpu(): Promise<boolean> {
  try {
    const gpu = (globalThis as { navigator?: { gpu?: { requestAdapter(): Promise<unknown> } } }).navigator?.gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Loads a WebGPU build's script once per page (TF.js's back end, which adds itself to the page's TF.js). */
export function loadEngineScript(engine: GpuEngine): Promise<void> {
  return once(`script:${engine.url}`, () => loadScript(engine.url, engine.integrity));
}

/**
 * Loads a build that puts its library on a global name (all of ONNX Runtime's builds use `ort`), and hands back what it put there. The name is left as it was, so the page's own copy
 * stays the page's and a fallback, or a second model on the same page, still finds it.
 */
export function loadEngineGlobal<T>(engine: GpuEngine, name: string): Promise<T> {
  return once(`global:${engine.url}`, async () => {
    const globals = globalThis as Record<string, unknown>;
    const before = globals[name];
    try {
      await loadScript(engine.url, engine.integrity);
      const loaded = globals[name];
      if (!loaded || loaded === before) throw new Error(`${engine.url} did not put its library on the page.`);
      return loaded as T;
    } finally {
      globals[name] = before;
    }
  });
}

/** The bundle's files, each read once while a model is tried on WebGPU and loaded the usual way if it has to be, so a fallback does not download the model again. `forget` lets them go. */
export function remembering(source: FileSource): { source: FileSource; forget(): void } {
  const kept = new Map<string, Promise<ArrayBuffer>>();
  return {
    source: {
      read: (path) => {
        let bytes = kept.get(path);
        if (!bytes) {
          bytes = source.read(path);
          kept.set(path, bytes);
          bytes.catch(() => kept.delete(path));
        }
        // A copy each time: a library may take over the buffer it is given.
        return bytes.then((b) => b.slice(0));
      },
      readText: (path) => source.readText(path),
    },
    forget: () => kept.clear(),
  };
}

/** A model started on WebGPU and held to the bundle's sample answers, or why it was not used (in words that finish "WebGPU was not used: …"). */
export type Tried = { model: LoadedModel; reason?: undefined } | { model: null; reason: string };

/** Starts the model with `start` and runs the bundle's sample inputs through it. A model that fails to start, or answers any of them differently, is let go. */
export async function holdToSamples(start: () => Promise<LoadedModel>): Promise<Tried> {
  let model: LoadedModel | null = null;
  let reason: string;
  try {
    model = await start();
    const report = await model.runTests();
    if (report.failures.length === 0) return { model };
    reason = `on it, the model answered ${report.failures.length} of its ${report.total} sample inputs differently from the Studio`;
  } catch (error) {
    reason = `the model could not run on it (${error instanceof Error ? error.message : String(error)})`;
  }
  try {
    model?.dispose();
  } catch {
    // Already let go.
  }
  return { model: null, reason };
}

/**
 * Loads a model on WebGPU where the browser has it, and the usual way otherwise. `start` loads it on the WebGPU build; `usual` loads it as a page without the option does, and is
 * handed the sentence that says why WebGPU is not in use.
 */
export async function preferWebgpu(source: FileSource, start: (source: FileSource) => Promise<LoadedModel>, usual: (source: FileSource, note: string) => Promise<LoadedModel>, onProgress?: (message: string) => void): Promise<LoadedModel> {
  if (!(await hasWebgpu())) return usual(source, "This browser has no WebGPU, so the model runs on the usual engine.");
  const kept = remembering(source);
  try {
    onProgress?.("Starting the model on WebGPU…");
    const tried = await holdToSamples(() => start(kept.source));
    if (tried.model) return tried.model;
    return await usual(kept.source, `WebGPU was not used: ${tried.reason}. The model runs on the usual engine.`);
  } finally {
    kept.forget();
  }
}
