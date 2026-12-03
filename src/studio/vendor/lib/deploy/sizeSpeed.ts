// The Size & speed table of a deployment: for each way the model can run (an engine and a precision), what a visitor downloads the first time, what the model
// holds in memory, how its answers differ from the full-precision ones, and how long a prediction takes on this device. Built from facts the Studio already
// measures (the weights at each precision, the drift on generated inputs, the speed in the preview frame, the ONNX parity check); this file only arranges them
// and decides what is worth suggesting. Pure: nothing here measures anything.
//
// Two honest simplifications, both stated in the table:
//   • TensorFlow.js widens 16- and 8-bit weights back to 32-bit when it loads them, so a prediction takes the same time and memory at every precision; the speed is
//     measured once and shown on each row. What differs between precisions is the download and how far the answers move.
//   • A speed measured on this device says nothing about a visitor's; a code pasted back from a phone (share/code.ts) adds that device's own rows below.

import type { WeightPrecision } from "./records";
import type { BackendMeasurement } from "./runtime/measure";
import type { DeviceResult } from "./share/code";
import { ONNX_WASM_ENGINE_BYTES, ONNX_WEBGPU_ENGINE_BYTES, TFJS_ENGINE_BYTES } from "./engineSizes";

export type EngineId = "tfjs" | "onnx-wasm" | "onnx-webgpu";

export const ENGINE_LABEL: Record<EngineId, string> = { tfjs: "TensorFlow.js", "onnx-wasm": "ONNX Runtime · WebAssembly", "onnx-webgpu": "ONNX Runtime · WebGPU" };
export const PRECISION_LABEL: Record<WeightPrecision, string> = { float32: "32-bit", float16: "16-bit", uint8: "8-bit" };

export interface PrecisionFacts {
  precision: WeightPrecision;
  /** The weights' size at this precision; null when it could not be worked out. */
  bytes: number | null;
  /** The largest difference in any output from the 32-bit model, on generated inputs. Null for 32-bit itself and when not measured. */
  worstDifference: number | null;
  /** On how many of the generated inputs the model picked another class (of `inputs`). */
  changedAnswers: number | null;
  inputs: number | null;
  /** The model's score on the data's held-out rows at this precision (accuracy, 0 to 1), when it was scored. */
  heldOut: number | null;
}

export interface SizeSpeedInput {
  precisions: PrecisionFacts[];
  /** The ONNX file, when the export has been shown to give TensorFlow.js's numbers. */
  onnx: { bytes: number } | null;
  /** Measured in the preview frame, per back end; null when not measured yet. */
  measured: readonly BackendMeasurement[] | null;
  /** Whether the WebGPU engine is offered (module plan M11 §4.4); false until it ships. */
  webgpuOffered?: boolean;
}

export interface SizeSpeedRow {
  id: string;
  engine: EngineId;
  precision: WeightPrecision;
  /** The model's own files at this precision. */
  weightsBytes: number | null;
  /** The engine's files, which the browser keeps after the first visit. */
  engineBytes: number;
  /** weights + engine: the first-visit cost. */
  downloadBytes: number | null;
  /** What the model holds in memory, as measured. Null until measured. */
  memoryBytes: number | null;
  heldOut: number | null;
  firstMs: number | null;
  medianMs: number | null;
  /** The back end the speed was measured on. */
  measuredOn: string | null;
  /** How the answers compare with the 32-bit model's, in words. */
  answers: string;
  /** Whether this row is the same model as the 32-bit row but smaller (so a suggestion can be made about it). */
  worstDifference: number | null;
  changedAnswers: number | null;
}

/** The back end whose speed stands for a TensorFlow.js model: the graphics one when it ran, else the first that did. */
export function tfjsMeasurement(measured: readonly BackendMeasurement[] | null): BackendMeasurement | null {
  const tf = (measured ?? []).filter((m) => m.ok && !m.backend.startsWith("onnx"));
  return tf.find((m) => m.backend === "webgl") ?? tf.find((m) => m.backend === "webgpu") ?? tf[0] ?? null;
}

const differenceText = (facts: PrecisionFacts): string => {
  if (facts.precision === "float32") return "the reference";
  if (facts.worstDifference === null || facts.inputs === null) return "not measured";
  const diff = facts.worstDifference < 0.001 ? facts.worstDifference.toExponential(1) : facts.worstDifference.toFixed(4);
  return `up to ${diff} apart; ${facts.changedAnswers ? `another class on ${facts.changedAnswers} of ${facts.inputs}` : `same class on all ${facts.inputs}`}`;
};

/** One row per way the page can run the model. */
export function buildSizeSpeedRows(input: SizeSpeedInput): SizeSpeedRow[] {
  const rows: SizeSpeedRow[] = [];
  const tf = tfjsMeasurement(input.measured);
  for (const facts of input.precisions) {
    rows.push({
      id: `tfjs-${facts.precision}`,
      engine: "tfjs",
      precision: facts.precision,
      weightsBytes: facts.bytes,
      engineBytes: TFJS_ENGINE_BYTES,
      downloadBytes: facts.bytes === null ? null : facts.bytes + TFJS_ENGINE_BYTES,
      memoryBytes: tf?.memoryBytes ?? null,
      heldOut: facts.heldOut,
      firstMs: tf?.firstMs ?? null,
      medianMs: tf?.medianMs ?? null,
      measuredOn: tf?.backend ?? null,
      answers: differenceText(facts),
      worstDifference: facts.worstDifference,
      changedAnswers: facts.changedAnswers,
    });
  }
  const onnx = input.measured?.find((m) => m.ok && m.backend === "onnx-wasm") ?? null;
  if (input.onnx) {
    rows.push({
      id: "onnx-wasm-float32",
      engine: "onnx-wasm",
      precision: "float32",
      weightsBytes: input.onnx.bytes,
      engineBytes: ONNX_WASM_ENGINE_BYTES,
      downloadBytes: input.onnx.bytes + ONNX_WASM_ENGINE_BYTES,
      memoryBytes: onnx?.memoryBytes ?? null,
      heldOut: input.precisions.find((p) => p.precision === "float32")?.heldOut ?? null,
      firstMs: onnx?.firstMs ?? null,
      medianMs: onnx?.medianMs ?? null,
      measuredOn: onnx ? "onnx-wasm" : null,
      answers: "same as TensorFlow.js on the parity check",
      worstDifference: null,
      changedAnswers: null,
    });
    if (input.webgpuOffered) {
      const gpu = input.measured?.find((m) => m.ok && m.backend === "onnx-webgpu") ?? null;
      rows.push({
        id: "onnx-webgpu-float32",
        engine: "onnx-webgpu",
        precision: "float32",
        weightsBytes: input.onnx.bytes,
        engineBytes: ONNX_WEBGPU_ENGINE_BYTES,
        downloadBytes: input.onnx.bytes + ONNX_WEBGPU_ENGINE_BYTES,
        memoryBytes: gpu?.memoryBytes ?? null,
        heldOut: input.precisions.find((p) => p.precision === "float32")?.heldOut ?? null,
        firstMs: gpu?.firstMs ?? null,
        medianMs: gpu?.medianMs ?? null,
        measuredOn: gpu ? "onnx-webgpu" : null,
        answers: "same as TensorFlow.js on the parity check",
        worstDifference: null,
        changedAnswers: null,
      });
    }
  }
  return rows;
}

export interface PrecisionSuggestion {
  precision: WeightPrecision;
  /** One sentence: what it saves and what it costs. */
  text: string;
}

/** How many points of held-out score a smaller precision may lose for the suggestion to still be made. */
export const SUGGESTION_MAX_SCORE_DROP = 0.005;

/**
 * Whether a smaller precision is worth offering: the smallest TensorFlow.js row that picked the same class on every generated input and, where the model was scored on
 * held-out rows at both precisions, gave up at most half a point. A suggestion is never applied: the person chooses (decision D7). Null when nothing qualifies, and when
 * the 32-bit row's drift could not be measured (a suggestion needs evidence).
 */
export function suggestPrecision(rows: readonly SizeSpeedRow[]): PrecisionSuggestion | null {
  const tf = rows.filter((r) => r.engine === "tfjs");
  const full = tf.find((r) => r.precision === "float32");
  if (!full || full.weightsBytes === null || full.weightsBytes <= 0) return null;
  const candidates = tf
    .filter((r) => r.precision !== "float32" && r.weightsBytes !== null && r.weightsBytes < full.weightsBytes! && r.changedAnswers === 0 && r.worstDifference !== null)
    .filter((r) => full.heldOut === null || r.heldOut === null || full.heldOut - r.heldOut <= SUGGESTION_MAX_SCORE_DROP)
    .sort((a, b) => (a.weightsBytes as number) - (b.weightsBytes as number));
  const best = candidates[0];
  if (!best) return null;
  const times = (full.weightsBytes / (best.weightsBytes as number)).toFixed(1).replace(/\.0$/, "");
  const score = full.heldOut !== null && best.heldOut !== null ? ` Its held-out score is ${best.heldOut >= full.heldOut ? "the same or higher" : `${((full.heldOut - best.heldOut) * 100).toFixed(1)} points lower`}.` : " Its held-out score was not measured at both precisions.";
  return { precision: best.precision, text: `${PRECISION_LABEL[best.precision]} weights are ${times}× smaller and picked the same class on every generated input.${score}` };
}

/** A result pasted back from a device, kept beside the table. */
export interface PastedResult {
  id: string;
  code: string;
  result: DeviceResult;
  /** When the author pasted it, in milliseconds since 1970. */
  addedAt: number;
}
