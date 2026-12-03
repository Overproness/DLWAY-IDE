// Building a bundle from a trained model: its files in the standard TF.js layout, the signature and the sample inputs with the
// Studio's answers, the runtime, and the page that opens them. Everything is derived from the model and the signature, and the
// same model built the same way always gives the same bytes, so an identical rebuild is recognised by its hash.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { EXPORTER_VERSION, exportOnnx, type UnsupportedLayer } from "../onnx/export";
import { OPSET_VERSION } from "../onnx/proto";
import { loadModel } from "../runtime/model";
import { bytesFromBase64, memorySource } from "../runtime/files";
import type { Tf } from "../runtime/prep";
import type { ModelSignature } from "../signature/types";
import { resolveAppSpec, APP_PATH, type AppSpec } from "../app/spec";
import { defaultAppSpec } from "../app/defaults";
import { ICON_PATH, SERVICE_WORKER_PATH, WEB_MANIFEST_PATH, iconSvg, serviceWorker, webManifest } from "../targets/offline";
import { libraryOf, ONNX_RUNTIME, TFJS_RUNTIME, withWebgpu } from "../targets/library";
import { indexHtml, readme } from "../targets/webApp";
import { safeFileName } from "../targets/html";
import { asMemoryFiles, jsonFile, sha256, textFile, type BundleFile } from "./files";
import { BUNDLE_FORMAT_VERSION, MANIFEST_PATH, type BundleManifest, type BundleModel, type BundleRuntime, type BundleTestFile, type OnnxPortInfo } from "./manifest";
import { MODEL_JSON_PATH, modelFiles } from "./modelFiles";
import type { RuntimeFiles } from "./runtimeFiles";
import { makeTestFile } from "./tests";

export const TESTS_PATH = "tests.json";
export const ONNX_PATH = "model/model.onnx";

/** What runs the model in a bundle: TF.js, on the model's layers files, or ONNX Runtime, on the exported file. */
export type BundleBackend = "tfjs" | "onnx";

/** The model cannot be written as ONNX, and which layers are why. The TF.js form of the same model is unaffected. */
export class OnnxNotWritten extends Error {
  constructor(readonly unsupported: UnsupportedLayer[]) {
    super(`This model cannot be written as ONNX: ${unsupported.map((u) => `${u.layer} (${u.reason})`).join("; ")}.`);
    this.name = "OnnxNotWritten";
  }
}

/** A model as an ONNX file, with what the manifest says about it. Throws OnnxNotWritten when a layer is not one the exporter can write. */
export function onnxModelEntry(artifact: ModelArtifactFile): { file: BundleFile; model: Extract<BundleModel, { format: "onnx" }> } {
  const written = exportOnnx({ name: artifact.modelName, topology: artifact.topology, weightSpecs: artifact.weightSpecs as never, weightData: bytesFromBase64(artifact.weightDataBase64) });
  if (!written.ok) throw new OnnxNotWritten(written.unsupported);
  const port = (p: { name: string; type: string; shape: (number | null)[] }): OnnxPortInfo => ({ name: p.name, type: p.type === "int32" ? "int32" : "float", shape: p.shape });
  const parameters = (artifact.weightSpecs as { shape: number[] }[]).reduce((sum, spec) => sum + spec.shape.reduce((a, b) => a * b, 1), 0);
  return {
    file: { path: ONNX_PATH, bytes: written.bytes, contentType: "application/octet-stream" },
    model: { format: "onnx", url: ONNX_PATH, name: artifact.modelName, onnx: { opset: OPSET_VERSION, exporter: EXPORTER_VERSION, parameters, inputs: written.inputs.map(port), outputs: written.outputs.map(port) } },
  };
}

export interface BuildBundleInput {
  artifact: ModelArtifactFile;
  signature: ModelSignature;
  /** What the bundle is called. Defaults to the model's name. */
  name?: string;
  /** What the web app shows. Whatever it leaves out is the starting page for the signature; absent, the whole page is. */
  app?: unknown;
  runtime: RuntimeFiles;
  /** Which library runs the model. "tfjs" (the default) writes the model's TF.js files; "onnx" writes the exported file instead and a page that loads ONNX Runtime. */
  backend?: BundleBackend;
  /** The page runs the model on that library's WebGPU build where the visitor's browser has WebGPU (lib/deploy/runtime/gpu.ts). Off by default. */
  webgpu?: boolean;
}

export interface BuiltBundle {
  name: string;
  /** A safe stem for file names made from this bundle. */
  stem: string;
  /** The app description the page was drawn from, complete. */
  app: AppSpec;
  manifest: BundleManifest;
  /** Every file, `dlway.json` included, in path order. */
  files: BundleFile[];
  /** "sha256-<hex>" of `dlway.json`. It names every file by hash, so it names the bundle. */
  hash: string;
  /** How many sample inputs the bundle carries. */
  testCount: number;
}

/** The number a test generator is seeded with: the model's own bytes, so the same model always gets the same samples. */
export async function seedOf(files: BundleFile[]): Promise<number> {
  return seedOfBytes(files.find((f) => f.path === MODEL_JSON_PATH)?.bytes ?? new Uint8Array());
}

export async function seedOfBytes(bytes: Uint8Array): Promise<number> {
  const hash = await sha256(bytes);
  return parseInt(hash.slice("sha256-".length, "sha256-".length + 8), 16);
}

export function manifestOf(name: string, model: BundleModel, signature: ModelSignature, runtime: BundleRuntime, files: BundleFile[], hashes: string[], tests: number | null): BundleManifest {
  return {
    formatVersion: BUNDLE_FORMAT_VERSION,
    kind: "dlway-bundle",
    name,
    model,
    signature,
    runtime,
    ...(tests === null ? {} : { tests: { url: TESTS_PATH, count: tests } }),
    files: files.map((file, i) => ({ path: file.path, size: file.bytes.length, hash: hashes[i] })),
  };
}

/**
 * Builds the bundle. The model is loaded once, through the runtime that ships, to get the answers the sample inputs are
 * expected to give; that is also the first proof that the files load. The answers are always TF.js's: a bundle that runs on
 * ONNX Runtime is held to them, so its sample inputs and their answers are the same as the TF.js bundle of the same model.
 */
export async function buildBundle(input: BuildBundleInput, tf: Tf): Promise<BuiltBundle> {
  const { artifact, signature, runtime } = input;
  const name = (input.name ?? artifact.modelName).trim() || artifact.modelName;
  const tfjsModel: BundleModel = { format: "tfjs-layers", url: MODEL_JSON_PATH, name: artifact.modelName };
  const tfjsRuntime: BundleRuntime = { version: runtime.version, backend: "tfjs", tfjs: TFJS_RUNTIME };
  const tfjsFiles = modelFiles(artifact);

  // Load the model from just its own TF.js files, and ask it the sample questions.
  const trial = manifestOf(name, tfjsModel, signature, tfjsRuntime, tfjsFiles, await Promise.all(tfjsFiles.map((f) => sha256(f.bytes))), null);
  const loaded = await loadModel({ tf, source: memorySource({ ...asMemoryFiles(tfjsFiles), [MANIFEST_PATH]: JSON.stringify(trial) }) });
  let testFile;
  try {
    testFile = await makeTestFile(loaded, await seedOf(tfjsFiles));
  } finally {
    loaded.dispose();
  }

  // What the bundle carries as its model, and what runs it.
  let model: BundleFile[] = tfjsFiles;
  let modelEntry: BundleModel = tfjsModel;
  let runtimeEntry: BundleRuntime = tfjsRuntime;
  if (input.backend === "onnx") {
    const written = onnxModelEntry(artifact);
    model = [written.file];
    modelEntry = written.model;
    runtimeEntry = { version: runtime.version, backend: "onnx", onnx: ONNX_RUNTIME };
  }

  return assembleBundle({ name, signature, app: input.app, runtime, model, modelEntry, runtimeEntry: withWebgpu(runtimeEntry, !!input.webgpu), testFile });
}

export interface AssembleInput {
  name: string;
  signature: ModelSignature;
  /** What the web app shows; whatever it leaves out is the starting page for the signature. */
  app?: unknown;
  runtime: RuntimeFiles;
  /** The files of the model, in the bundle's `model/` folder. */
  model: BundleFile[];
  modelEntry: BundleModel;
  runtimeEntry: BundleRuntime;
  /** The sample inputs with their answers. Null for a bundle that is only to be loaded (to have its answers asked). */
  testFile: BundleTestFile | null;
}

/** Puts a model, its sample inputs and the page that opens them together as a bundle: the manifest, the README, the offline files and the hashes. */
export async function assembleBundle({ name, signature, app: appInput, runtime, model, modelEntry, runtimeEntry, testFile }: AssembleInput): Promise<BuiltBundle> {
  const tests = testFile ? testFile.cases.length : null;
  const app = resolveAppSpec(appInput, defaultAppSpec(signature, name));
  const body: BundleFile[] = [
    ...model,
    ...(testFile ? [jsonFile(TESTS_PATH, testFile)] : []),
    jsonFile(APP_PATH, app, true),
    textFile("index.html", indexHtml(app, runtimeEntry), "text/html"),
    ...runtime.files,
  ];
  if (app.offline) {
    // The worker is named after what it keeps, so a new release opens a new cache and the old one is dropped.
    body.push(textFile(ICON_PATH, iconSvg(app), "image/svg+xml"), textFile(WEB_MANIFEST_PATH, webManifest(app), "application/manifest+json"));
    const key = (await sha256(new TextEncoder().encode([...(await Promise.all(body.map((f) => sha256(f.bytes)))), runtime.version].join("|")))).slice("sha256-".length, "sha256-".length + 12);
    const library = libraryOf(runtimeEntry);
    body.push(textFile(SERVICE_WORKER_PATH, serviceWorker(key, [...body.map((f) => f.path), MANIFEST_PATH], [library.url, ...library.engineFiles].filter(Boolean), library.webgpu?.files ?? []), "text/javascript"));
  }
  // The README describes the manifest, so it is written from a manifest of everything but itself.
  const draft = manifestOf(name, modelEntry, signature, runtimeEntry, body, await Promise.all(body.map((f) => sha256(f.bytes))), tests);
  body.push(textFile("README.md", readme(draft, app), "text/markdown"));

  const sorted = body.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = manifestOf(name, modelEntry, signature, runtimeEntry, sorted, await Promise.all(sorted.map((f) => sha256(f.bytes))), tests);
  const manifestFile = jsonFile(MANIFEST_PATH, manifest, true);
  const files = [manifestFile, ...sorted];
  return { name, stem: safeFileName(name), app, manifest, files, hash: await sha256(manifestFile.bytes), testCount: tests ?? 0 };
}
