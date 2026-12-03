// Which library a bundle's page loads to run its model, and the words and tags that follow from it. A bundle is TF.js layers files or an ONNX file; its manifest says which, and every
// target that names the library (the page's script tag, the README, the snippets, the offline cache, the model card) asks here.

import type { BundleManifest, BundleRuntime, GpuEngine } from "../bundle/manifest";
import { ORT_BASE_URL, ORT_ENGINE_FILES, ORT_INTEGRITY, ORT_URL, ORT_VERSION, ORT_WEBGPU_ENGINE_FILES, ORT_WEBGPU_INTEGRITY, ORT_WEBGPU_URL, TFJS_INTEGRITY, TFJS_URL, TFJS_VERSION, TFJS_WEBGPU_INTEGRITY, TFJS_WEBGPU_URL } from "../pins";

export interface Library {
  /** "none" for a model the runtime scores itself: there is no script, import or package. */
  id: "tfjs" | "onnx" | "none";
  /** In a sentence: "TensorFlow.js". */
  name: string;
  version: string;
  /** The script a page loads, and the hash its tag is held to. */
  url: string;
  integrity: string;
  /** The npm package a project installs instead of the script tag. */
  npm: string;
  /** The name the script puts on the page, and the option the runtime takes it by. */
  global: "tf" | "ort";
  /** The line that imports it in a project. */
  importLine: string;
  /** Files the library fetches by itself once it is loaded, which a page that works offline has to keep as well. */
  engineFiles: string[];
  /** The WebGPU build the page loads where the browser has WebGPU, when the deployment asked for it; null otherwise. */
  webgpu: (GpuEngine & {
    /** "TF.js's WebGPU back end", for a sentence. */
    name: string;
    /** Every file it brings (the script and what it fetches by itself), which a page that works offline keeps once a visit has fetched them. */
    files: string[];
  }) | null;
}

export const TFJS_RUNTIME: Extract<BundleRuntime, { backend: "tfjs" }>["tfjs"] = { version: TFJS_VERSION, url: TFJS_URL, integrity: TFJS_INTEGRITY };
export const ONNX_RUNTIME: Extract<BundleRuntime, { backend: "onnx" }>["onnx"] = { version: ORT_VERSION, url: ORT_URL, integrity: ORT_INTEGRITY };
export const TFJS_WEBGPU: GpuEngine = { url: TFJS_WEBGPU_URL, integrity: TFJS_WEBGPU_INTEGRITY };
export const ONNX_WEBGPU: GpuEngine = { url: ORT_WEBGPU_URL, integrity: ORT_WEBGPU_INTEGRITY };

/** A runtime section with WebGPU asked for (`on`) or not. A classical model has no library, so nothing to run on WebGPU. */
export function withWebgpu(runtime: BundleRuntime, on: boolean): BundleRuntime {
  if (runtime.backend === "classical") return runtime;
  const out = { ...runtime };
  delete out.webgpu;
  if (on) out.webgpu = runtime.backend === "onnx" ? ONNX_WEBGPU : TFJS_WEBGPU;
  return out;
}

/** The library a bundle's runtime section names (TF.js, for a page that does not say). */
export function libraryOf(runtime?: BundleRuntime): Library {
  if (runtime?.backend === "classical") return { id: "none", name: "plain JavaScript", version: "", url: "", integrity: "", npm: "", global: "tf", importLine: "", engineFiles: [], webgpu: null };
  if (runtime?.backend === "onnx") {
    return {
      id: "onnx",
      name: "ONNX Runtime Web",
      version: runtime.onnx.version,
      url: runtime.onnx.url,
      integrity: runtime.onnx.integrity,
      npm: "onnxruntime-web",
      global: "ort",
      importLine: 'import * as ort from "onnxruntime-web";',
      engineFiles: ORT_ENGINE_FILES.map((file) => ORT_BASE_URL + file),
      webgpu: runtime.webgpu ? { ...runtime.webgpu, name: "ONNX Runtime's WebGPU build", files: [runtime.webgpu.url, ...ORT_WEBGPU_ENGINE_FILES.map((file) => dirOf(runtime.webgpu!.url) + file)] } : null,
    };
  }
  const tfjs = runtime?.tfjs ?? TFJS_RUNTIME;
  const webgpu = runtime?.backend === "tfjs" && runtime.webgpu ? { ...runtime.webgpu, name: "TF.js's WebGPU back end", files: [runtime.webgpu.url] } : null;
  return { id: "tfjs", name: "TensorFlow.js", version: tfjs.version, url: tfjs.url, integrity: tfjs.integrity, npm: "@tensorflow/tfjs", global: "tf", importLine: 'import * as tf from "@tensorflow/tfjs";', engineFiles: [], webgpu };
}

/** The folder an address is in, with its slash. */
const dirOf = (url: string): string => url.slice(0, url.lastIndexOf("/") + 1);

export const libraryOfManifest = (manifest: BundleManifest): Library => libraryOf(manifest.runtime);

/** The tag that loads the library under its hash. */
export const libraryTag = (library: Library): string => (library.url ? `<script src="${library.url}" integrity="${library.integrity}" crossorigin="anonymous"></script>` : "");

/** The model's files, in words: "the model, in the standard TensorFlow.js format", or the ONNX file. */
export function modelFormatName(manifest: BundleManifest): string {
  return manifest.model.format === "onnx" ? "ONNX" : manifest.model.format === "classical" ? "classical (JSON)" : "TensorFlow.js layers";
}
