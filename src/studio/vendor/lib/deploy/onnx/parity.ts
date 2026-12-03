// Holding an ONNX export to TensorFlow.js: the bundle's own sample inputs (made from what the signature knows, with TensorFlow.js's answers), and inputs nobody typed, made here from
// the shape of what the model reads, whose answers TensorFlow.js gives too. Both are run through ONNX Runtime Web (in a sandboxed frame, because that is what the page will load), and
// the export is offered only when every number is within the tolerance bundles are held to.

import type { BuiltBundle } from "../bundle/build";
import type { OnnxPortInfo } from "../bundle/manifest";
import { TEST_TOLERANCE } from "../bundle/tests";
import type { TestReport } from "../runtime/loaded";


/** The numbers of one input, without the batch dimension: the form `predictTensor` takes. */
export interface ParityCase {
  data: number[];
  shape: number[];
  dtype: "float32" | "int32";
}

export const PARITY_CASES = 16;

/** A small deterministic generator, so the same model always gets the same inputs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 1e5) / 1e5;

/**
 * Inputs for the model's first input: numbers across the ranges a model sees (−1 to 1, 0 to 1, a few standard deviations either side), and for an integer input (a text's ids) whole
 * numbers below `vocabSize`. A size left open (not the batch) is taken as 8.
 */
export function parityCases(inputs: OnnxPortInfo[], options: { vocabSize?: number; count?: number; seed?: number } = {}): ParityCase[] {
  const port = inputs[0];
  if (!port) return [];
  const shape = port.shape.slice(1).map((d) => d ?? 8);
  const size = shape.reduce((a, b) => a * b, 1);
  const random = mulberry32(options.seed ?? 20261016);
  const count = options.count ?? PARITY_CASES;
  const out: ParityCase[] = [];
  for (let i = 0; i < count; i++) {
    if (port.type === "int32") {
      const limit = Math.max(2, options.vocabSize ?? 100);
      out.push({ dtype: "int32", shape, data: Array.from({ length: size }, () => Math.floor(random() * limit)) });
      continue;
    }
    const [low, high] = [[-1, 1], [0, 1], [-3, 3], [-0.1, 0.1]][i % 4];
    out.push({ dtype: "float32", shape, data: Array.from({ length: size }, () => round(low + random() * (high - low))) });
  }
  return out;
}

export interface ParityResult {
  /** How many inputs were compared. */
  cases: number;
  /** The largest difference between a number ONNX Runtime gave and the one TensorFlow.js gave. */
  worst: number;
  ok: boolean;
}

/** Compares ONNX Runtime's rows (one list of output rows for each input) with TensorFlow.js's. */
export function compareParity(actual: number[][][], expected: number[][][], tolerance: { abs: number; rel: number } = TEST_TOLERANCE): ParityResult {
  let worst = 0;
  let ok = actual.length === expected.length;
  for (let i = 0; ok && i < actual.length; i++) {
    ok = actual[i].length === expected[i].length;
    for (let j = 0; ok && j < actual[i].length; j++) {
      ok = actual[i][j].length === expected[i][j].length;
      for (let k = 0; ok && k < actual[i][j].length; k++) {
        const difference = Math.abs(actual[i][j][k] - expected[i][j][k]);
        if (Number.isNaN(difference)) return { cases: actual.length, worst: Infinity, ok: false };
        worst = Math.max(worst, difference);
        if (!(difference <= tolerance.abs + tolerance.rel * Math.abs(expected[i][j][k]))) ok = false;
      }
    }
  }
  return { cases: expected.length, worst: ok || Number.isFinite(worst) ? worst : Infinity, ok };
}

/** What the frame says after running the ONNX bundle. */
export interface FrameAnswer {
  report: TestReport;
  rows: number[][][];
  backend: string;
  loadMs: number;
}

export interface GateVerdict {
  ok: boolean;
  /** The bundle's own sample inputs. */
  tests: { total: number; passed: number };
  /** The inputs made from the shape of the model's input. */
  parity: ParityResult;
  backend: string;
  loadMs: number;
  /** One sentence for the person. */
  message: string;
}

/** Whether ONNX Runtime Web gave TensorFlow.js's numbers, on the bundle's sample inputs and on the raw inputs. */
export function judgeGate(answer: FrameAnswer, expected: number[][][]): GateVerdict {
  const parity = compareParity(answer.rows, expected);
  const { total, passed } = answer.report;
  const testsOk = answer.report.failures.length === 0;
  const ok = testsOk && parity.ok;
  const message = ok
    ? `ONNX Runtime Web gave TensorFlow.js's numbers on all ${total} sample inputs and on ${parity.cases} others (largest difference ${parity.worst === 0 ? "none" : parity.worst.toExponential(1)}).`
    : !testsOk
      ? `ONNX Runtime Web gave different answers from TensorFlow.js on ${answer.report.failures.length} of ${total} sample inputs, so the ONNX file is not offered.`
      : `ONNX Runtime Web gave different answers from TensorFlow.js on inputs made from the shape of the model's input (largest difference ${Number.isFinite(parity.worst) ? parity.worst.toExponential(1) : "a different shape"}), so the ONNX file is not offered.`;
  return { ok, tests: { total, passed }, parity, backend: answer.backend, loadMs: answer.loadMs, message };
}

/** What preparing a gate comes to: the ONNX bundle and what TensorFlow.js answers, or why there is no ONNX file for this model. */
export type PreparedGate =
  | { ok: true; bundle: BuiltBundle; cases: ParityCase[]; expected: number[][][]; onnxBytes: number }
  | { ok: false; reason: string; unsupported: { layer: string; className: string; reason: string }[] };
