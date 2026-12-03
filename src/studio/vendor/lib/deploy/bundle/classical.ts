// A bundle of a classical model: the model file, scored by the runtime itself, with sample inputs answered by that same scorer. The manifest says so, and the page loads no library.

import type { ClassicalModelFile } from "@/lib/ml/classical/types";
import { memorySource } from "../runtime/files";
import { loadModel } from "../runtime/model";
import type { ModelSignature } from "../signature/types";
import { assembleBundle, manifestOf, seedOfBytes, type BuiltBundle } from "./build";
import { asMemoryFiles, jsonFile, sha256 } from "./files";
import { MANIFEST_PATH, type BundleModel, type BundleRuntime } from "./manifest";
import type { RuntimeFiles } from "./runtimeFiles";
import { makeTestFile } from "./tests";

export const CLASSICAL_PATH = "model/classical.json";

export async function buildClassicalBundle(input: { file: ClassicalModelFile; signature: ModelSignature; name?: string; app?: unknown; runtime: RuntimeFiles }): Promise<BuiltBundle> {
  const { file, signature, runtime } = input;
  const name = (input.name ?? file.name).trim() || file.name;
  const model = [jsonFile(CLASSICAL_PATH, file)];
  const modelEntry: BundleModel = { format: "classical", url: CLASSICAL_PATH, name: file.name, algorithm: file.algorithm };
  const runtimeEntry: BundleRuntime = { version: runtime.version, backend: "classical" };
  const trial = manifestOf(name, modelEntry, signature, runtimeEntry, model, await Promise.all(model.map((f) => sha256(f.bytes))), null);
  const loaded = await loadModel({ source: memorySource({ ...asMemoryFiles(model), [MANIFEST_PATH]: JSON.stringify(trial) }) });
  let testFile;
  try {
    testFile = await makeTestFile(loaded, await seedOfBytes(model[0].bytes));
  } finally {
    loaded.dispose();
  }
  return assembleBundle({ name, signature, app: input.app, runtime, model, modelEntry, runtimeEntry, testFile });
}
