// The whole check an ONNX export has to pass, in one call: the model is written as ONNX, TensorFlow.js answers some inputs made from the shape of its input, and ONNX Runtime Web, in a
// sandboxed frame, answers them again from the file, together with the bundle's own sample inputs. The Deployment screen asks it in the background (useOnnxGate), and a pipeline step that
// publishes asks it before it builds. It needs a page to put the frame in: where there is none, it says so and the model stays on TensorFlow.js and Keras.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { RuntimeFiles } from "../bundle/runtimeFiles";
import type { Tf } from "../runtime/prep";
import type { ModelSignature } from "../signature/types";
import { prepareGate } from "./gate";
import { judgeGate, type GateVerdict } from "./parity";
import { openRemoteModel, type RemoteModel } from "./remote";

/** Where the check stands. */
export type GateState =
  | { status: "off" }
  | { status: "checking"; stage: string }
  /** The model has a layer the exporter cannot write. TensorFlow.js is unaffected. */
  | { status: "unavailable"; reason: string; unsupported: { layer: string; className: string; reason: string }[] }
  /** ONNX Runtime Web gave other numbers than TensorFlow.js, or the check could not run. */
  | { status: "failed"; message: string; verdict?: GateVerdict }
  | { status: "passed"; verdict: GateVerdict; onnxBytes: number; /** The checked ONNX file itself. */ onnx?: Uint8Array };

export interface OnnxCheckInput {
  artifact: ModelArtifactFile;
  signature: ModelSignature;
  name: string;
  runtime: RuntimeFiles;
  tf: Tf;
  /** Tells the caller how far it has got. */
  onStage?: (stage: string) => void;
  /** Opens a model in a frame. A test passes its own. */
  open?: (bundle: Parameters<typeof openRemoteModel>[0]) => Promise<RemoteModel>;
}

/** Runs the check. Never throws: a check that could not run is a failed one, with the reason. */
export async function runOnnxCheck({ artifact, signature, name, runtime, tf, onStage, open = openRemoteModel }: OnnxCheckInput): Promise<GateState> {
  let remote: RemoteModel | null = null;
  try {
    const prepared = await prepareGate({ artifact, signature, name, runtime, tf });
    if (!prepared.ok) return { status: "unavailable", reason: prepared.reason, unsupported: prepared.unsupported };
    onStage?.("Running it on ONNX Runtime Web");
    const started = performance.now();
    remote = await open(prepared.bundle);
    const loadMs = performance.now() - started;
    const report = await remote.runTests();
    const rows: number[][][] = [];
    for (const one of prepared.cases) rows.push(await remote.predictTensor(one));
    const verdict = judgeGate({ report, rows, backend: remote.backend, loadMs }, prepared.expected);
    const model = prepared.bundle.manifest.model;
    const onnx = model.format === "onnx" ? prepared.bundle.files.find((file) => file.path === model.url)?.bytes : undefined;
    return verdict.ok ? { status: "passed", verdict, onnxBytes: prepared.onnxBytes, ...(onnx ? { onnx } : null) } : { status: "failed", message: verdict.message, verdict };
  } catch (error) {
    return { status: "failed", message: `ONNX Runtime Web could not run the model: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    remote?.dispose();
  }
}
