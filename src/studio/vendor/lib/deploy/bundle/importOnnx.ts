// A bundle made from an ONNX file that was made somewhere else. There is no TensorFlow.js model to say what the sample inputs should answer, so ONNX Runtime does: the bundle is built
// once without them, the model is loaded from it (in a frame, in the Studio) and asked each sample question, and the answers are written as the bundle's tests. They hold every
// copy of the bundle (the page, the Python app, a rebuild) to what the model said when it was brought in; they do not show the model is right, and the page says so.

import type { OnnxFileInfo } from "../import/onnxReader";
import type { LoadedModel } from "../runtime/loaded";
import type { RuntimeFiles } from "./runtimeFiles";
import type { ModelSignature } from "../signature/types";
import { ONNX_RUNTIME, withWebgpu } from "../targets/library";
import { assembleBundle, ONNX_PATH, type BuiltBundle } from "./build";
import type { BundleFile } from "./files";
import { sha256 } from "./files";
import type { BundleModel, OnnxPortInfo } from "./manifest";
import { makeTestFile } from "./tests";

export interface ImportedOnnx {
  bytes: Uint8Array;
  info: OnnxFileInfo;
}

export interface BuildImportedInput {
  onnx: ImportedOnnx;
  signature: ModelSignature;
  name: string;
  app?: unknown;
  runtime: RuntimeFiles;
  /** Loads the bundle's model somewhere ONNX Runtime runs and hands back what can ask it questions. */
  open: (shell: BuiltBundle) => Promise<LoadedModel>;
  /** The page runs the model on ONNX Runtime's WebGPU build where the visitor's browser has WebGPU. Off by default. */
  webgpu?: boolean;
}

function portOf(io: OnnxFileInfo["inputs"][number]): OnnxPortInfo {
  return { name: io.name, type: io.type === "int32" ? "int32" : io.type === "int64" ? "int64" : "float", shape: io.shape.map((d) => (typeof d === "number" ? d : null)) };
}

/** The model entry of the manifest, for a file brought in. */
export function importedModelEntry(onnx: ImportedOnnx, name: string): Extract<BundleModel, { format: "onnx" }> {
  const { info } = onnx;
  return { format: "onnx", url: ONNX_PATH, name, onnx: { opset: info.opset, exporter: info.producer ? `imported (made by ${info.producer})` : "imported", parameters: info.parameters, inputs: info.inputs.map(portOf), outputs: info.outputs.map(portOf) } };
}

/** Builds the bundle of an imported ONNX file, with sample inputs answered by ONNX Runtime. */
export async function buildImportedBundle({ onnx, signature, name, app, runtime, open, webgpu }: BuildImportedInput): Promise<BuiltBundle> {
  const model: BundleFile[] = [{ path: ONNX_PATH, bytes: onnx.bytes, contentType: "application/octet-stream" }];
  const modelEntry = importedModelEntry(onnx, name);
  const runtimeEntry = withWebgpu({ version: runtime.version, backend: "onnx", onnx: ONNX_RUNTIME }, !!webgpu);
  const base = { name, signature, app, runtime, model, modelEntry, runtimeEntry };

  const shell = await assembleBundle({ ...base, testFile: null });
  const loaded = await open(shell);
  let testFile;
  try {
    testFile = await makeTestFile(loaded, parseInt((await sha256(onnx.bytes)).slice("sha256-".length, "sha256-".length + 8), 16));
  } finally {
    loaded.dispose();
  }
  return assembleBundle({ ...base, testFile });
}
