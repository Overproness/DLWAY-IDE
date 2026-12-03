// The gate an ONNX export has to pass before it is offered: the ONNX bundle is built, TensorFlow.js answers some inputs made from the shape of the model's input, and a runtime
// that loads ONNX Runtime Web (the Studio's sandboxed frame, in the browser) answers them again from the ONNX file. judgeGate (parity.ts) compares the two.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { buildBundle, OnnxNotWritten, type BuiltBundle } from "../bundle/build";
import { asMemoryFiles } from "../bundle/files";
import type { RuntimeFiles } from "../bundle/runtimeFiles";
import { memorySource } from "../runtime/files";
import type { Tf } from "../runtime/prep";
import { loadModel } from "../runtime/model";
import type { Ort, OrtOptions } from "../runtime/onnx";
import type { ModelSignature } from "../signature/types";
import { parityCases, type FrameAnswer, type PreparedGate } from "./parity";

export interface GateInput {
  artifact: ModelArtifactFile;
  signature: ModelSignature;
  name: string;
  runtime: RuntimeFiles;
  tf: Tf;
  /** The model as a TF.js bundle, when one has been built already (saves building it again). */
  reference?: BuiltBundle;
}

/** Builds the ONNX bundle and asks TensorFlow.js what the model answers to the inputs the gate will give ONNX Runtime. */
export async function prepareGate({ artifact, signature, name, runtime, tf, reference }: GateInput): Promise<PreparedGate> {
  let bundle: BuiltBundle;
  try {
    bundle = await buildBundle({ artifact, signature, name, runtime, backend: "onnx" }, tf);
  } catch (error) {
    if (error instanceof OnnxNotWritten) return { ok: false, reason: error.message, unsupported: error.unsupported };
    throw error;
  }
  const model = bundle.manifest.model;
  if (model.format !== "onnx") throw new Error("The bundle was not built for ONNX.");
  const tfjs = reference ?? (await buildBundle({ artifact, signature, name, runtime }, tf));
  const loaded = await loadModel({ tf, source: memorySource(asMemoryFiles(tfjs.files)) });
  try {
    const cases = parityCases(model.onnx.inputs, { vocabSize: signature.input.kind === "text" ? signature.input.tokenizer.vocabSize : undefined });
    const expected: number[][][] = [];
    for (const one of cases) expected.push(await loaded.predictTensor(one));
    const onnxFile = bundle.files.find((f) => f.path === model.url);
    return { ok: true, bundle, cases, expected, onnxBytes: onnxFile?.bytes.length ?? 0 };
  } finally {
    loaded.dispose();
  }
}

/**
 * What the Studio's frame does, in this process: loads the ONNX bundle on the ONNX Runtime it is given, runs the bundle's sample inputs and the gate's own. The frame (public/deploy-runtime/
 * preview-frame.js, message "parity") does the same steps with ONNX Runtime Web; tests and scripts use this one.
 */
export async function answerInProcess(prepared: Extract<PreparedGate, { ok: true }>, ort: Ort, onnx?: OrtOptions): Promise<FrameAnswer> {
  const started = Date.now();
  const model = await loadModel({ ort, onnx, source: memorySource(asMemoryFiles(prepared.bundle.files)) });
  const loadMs = Date.now() - started;
  try {
    const report = await model.runTests();
    const rows: number[][][] = [];
    for (const one of prepared.cases) rows.push(await model.predictTensor(one));
    return { report, rows, backend: model.backend, loadMs };
  } finally {
    model.dispose();
  }
}
