// ONNX Runtime Web's engine for the Studio's own frames: the Deployment preview and the check that holds an ONNX export to TensorFlow.js run it from our own origin
// (scripts/postinstall-tfjs.mjs copies it into public/deploy-runtime/vendor/ under the pinned version), and hand the two engine files to the sandboxed frame, which has no connection to
// this origin. A published page never uses this: it loads ONNX Runtime from the CDN under the hash in lib/deploy/pins.ts.

import { ORT_VERSION } from "../pins";

export const ORT_VENDOR_BASE = "/deploy-runtime/vendor";
/** The script, by the name the frame is allowed to ask for. */
export const ORT_VENDOR_SCRIPT = `ort-${ORT_VERSION}.wasm.min.js`;

export interface OrtEngineFiles {
  /** The script the frame loads from our own origin. */
  file: string;
  /** The engine's loader module and its WebAssembly. */
  mjs: ArrayBuffer;
  wasm: ArrayBuffer;
}

let loading: Promise<OrtEngineFiles> | null = null;

/** The engine files, read once. A failure is not kept, so the next ask tries again. */
export function loadOrtEngine(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<OrtEngineFiles> {
  if (!loading) {
    const read = async (name: string) => {
      const response = await fetchFn(`${ORT_VENDOR_BASE}/${name}`);
      if (!response.ok) throw new Error(`ONNX Runtime is not installed for the preview (${name}: ${response.status}). Run npm install again.`);
      return response.arrayBuffer();
    };
    loading = Promise.all([read(`ort-${ORT_VERSION}.engine.mjs`), read(`ort-${ORT_VERSION}.engine.wasm`)])
      .then(([mjs, wasm]) => ({ file: ORT_VENDOR_SCRIPT, mjs, wasm }))
      .catch((error) => {
        loading = null;
        throw error;
      });
  }
  return loading;
}
