// What a loaded model is, whichever library runs it. An engine (TF.js in model.ts, ONNX Runtime in onnx.ts) knows how to turn what a person gives into numbers, run them and
// hand back rows; this file adds what is the same for both: reading the rows by the signature, and checking a copy of the bundle against the answers the Studio got.

import type { BundleManifest, BundleTestCase, BundleTestFile } from "../bundle/manifest";
import type { ModelSignature } from "../signature/types";
import { decodeOutput, type OutputResult } from "./decode";
import { bytesFromBase64, type FileSource } from "./files";
import type { FieldValues, ImageSource } from "./prep";

/** What a person gives a model, by the kind of input its signature says it takes. */
export type PredictInput =
  /** A tabular model: a value for each field, by the field's name. */
  | FieldValues
  /** A text model, or a head on a text encoder. */
  | string
  /** A picture model, or a head on a picture encoder. */
  | ImageSource
  /** Any model, for a developer: the raw numbers of one input. */
  | { tensor: number[]; shape?: number[] };

/** The numbers of one input as the model's own layers read them, without the batch dimension. */
export interface RawTensor {
  data: ArrayLike<number>;
  shape: number[];
  /** "int32" or "int64" for the ids a text model reads; absent for numbers. */
  dtype?: "float32" | "int32" | "int64";
}

export interface TestReport {
  total: number;
  passed: number;
  /** The cases whose answers were not the Studio's, with how far off the worst number was. */
  failures: { label: string; worstDifference: number; message?: string }[];
  /** The bundle carries no test cases. */
  skipped: boolean;
}

export interface LoadedModel {
  manifest: BundleManifest;
  signature: ModelSignature;
  /** What runs the model: the TF.js backend in use ("webgl", "webgpu", "wasm", "cpu"), or "onnx-wasm" or "onnx-webgpu" for ONNX Runtime. */
  backend: string;
  /** Set when the page was published with WebGPU and the model is not running on it: why (gpu.ts). */
  engineNote?: string;
  parameterCount: number;
  /** The raw rows the model answers with, one per output. */
  predictRaw(input: PredictInput): Promise<number[][]>;
  /** The raw rows for one all-zero input of this shape (without the batch dimension). Any kind of model has one, which is why checks use it. */
  predictZeros(shape: number[]): Promise<number[][]>;
  /** The raw rows for the numbers of one input, as the layers read them. How two libraries are held to each other on inputs nobody typed. */
  predictTensor(input: RawTensor): Promise<number[][]>;
  /** The model's answer, read by its signature and keyed by each output's name. */
  predict(input: PredictInput): Promise<Record<string, OutputResult>>;
  /** Runs the bundle's own test cases and says whether this copy answers as the Studio did. */
  runTests(): Promise<TestReport>;
  dispose(): void;
}

/** What a library has to do for a model. Everything else is the same for all of them. */
export interface Engine {
  backend: string;
  parameterCount: number;
  predictRaw(input: PredictInput): Promise<number[][]>;
  predictZeros(shape: number[]): Promise<number[][]>;
  predictTensor(input: RawTensor): Promise<number[][]>;
  /** The rows with the class each output chose by the model's own rule, where that rule is not "the largest score". */
  predictDecided?(input: PredictInput): Promise<{ rows: number[][]; chosen: (number | null)[] }>;
  dispose(): void;
}

/** How far rows are from the ones a test case expects: the worst difference outside its tolerance (0 when every number is within it), or `shapeOk: false` when the shapes differ. */
export function compareRows(rows: number[][], expected: number[][], tolerance: { abs: number; rel: number }): { worst: number; shapeOk: boolean } {
  if (rows.length !== expected.length) return { worst: Infinity, shapeOk: false };
  let worst = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].length !== expected[i].length) return { worst: Infinity, shapeOk: false };
    for (let j = 0; j < rows[i].length; j++) {
      const want = expected[i][j];
      const difference = Math.abs(rows[i][j] - want);
      // `!(x <= y)` so a NaN answer fails instead of passing every comparison.
      if (!(difference <= tolerance.abs + tolerance.rel * Math.abs(want))) worst = Math.max(worst, Number.isNaN(difference) ? Infinity : difference);
    }
  }
  return { worst, shapeOk: true };
}

/** A loaded model: an engine, with answers read by the signature and the bundle's own test cases run against it. */
export function finishModel(manifest: BundleManifest, source: FileSource, engine: Engine): LoadedModel {
  const { signature } = manifest;

  const predict = async (input: PredictInput) => {
    const decided = engine.predictDecided ? await engine.predictDecided(input) : null;
    const rows = decided ? decided.rows : await engine.predictRaw(input);
    if (rows.length !== signature.outputs.length) {
      throw new Error(`The model answered with ${rows.length} output${rows.length === 1 ? "" : "s"}, but its signature lists ${signature.outputs.length}.`);
    }
    const results: Record<string, OutputResult> = {};
    rows.forEach((row, i) => {
      const output = signature.outputs[i];
      let result = decodeOutput(output, row);
      const chosen = decided?.chosen[i];
      if (chosen !== undefined && chosen !== null && result.kind === "classes" && output.kind === "classes") {
        const label = output.labels[chosen] ?? result.label;
        result = { ...result, label, confidence: row[chosen] ?? result.confidence, top: [...result.top.filter((entry) => entry.label === label), ...result.top.filter((entry) => entry.label !== label)] };
      }
      results[result.name in results ? `${result.name}_${i}` : result.name] = result;
    });
    return results;
  };

  const rowsFor = (testCase: BundleTestCase): Promise<number[][]> => {
    if (testCase.kind === "values") return engine.predictRaw(testCase.values);
    if (testCase.kind === "text") return engine.predictRaw(testCase.text);
    if (testCase.kind === "pixels") return engine.predictRaw({ width: testCase.width, height: testCase.height, data: bytesFromBase64(testCase.data) } as unknown as ImageData);
    return engine.predictZeros(testCase.shape);
  };

  async function runTests(): Promise<TestReport> {
    if (!manifest.tests) return { total: 0, passed: 0, failures: [], skipped: true };
    const file = JSON.parse(await source.readText(manifest.tests.url)) as BundleTestFile;
    const failures: TestReport["failures"] = [];
    for (const testCase of file.cases) {
      try {
        const { worst, shapeOk } = compareRows(await rowsFor(testCase), testCase.expected, file.tolerance);
        if (!shapeOk) failures.push({ label: testCase.label, worstDifference: Infinity, message: "The answer has a different shape from the Studio's." });
        else if (worst > 0) failures.push({ label: testCase.label, worstDifference: worst });
      } catch (error) {
        failures.push({ label: testCase.label, worstDifference: Infinity, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { total: file.cases.length, passed: file.cases.length - failures.length, failures, skipped: false };
  }

  return {
    manifest,
    signature,
    backend: engine.backend,
    parameterCount: engine.parameterCount,
    predictRaw: engine.predictRaw,
    predictZeros: engine.predictZeros,
    predictTensor: engine.predictTensor,
    predict,
    runTests,
    dispose: engine.dispose,
  };
}
