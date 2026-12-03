// Smaller weights for the TensorFlow.js files: each 32-bit number kept as a 16-bit float, or as an 8-bit integer between the weight's lowest and highest value. TensorFlow.js reads both
// natively (the weights manifest says how to turn them back, as the format has always allowed), and so does the Python runtime. A smaller model downloads faster and is a little less exact;
// `previewQuantization` says how much less, on inputs made from the shape of the model's input, before anything is chosen. (Not on the data's held-out rows: a deployment does not keep them.)

import type * as TfNamespace from "@tensorflow/tfjs";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { bytesFromBase64 } from "./runtime/files";
import { floatToHalf, readWeights, type WeightSpec } from "./onnx/weights";
import { parityCases } from "./onnx/parity";
import type { WeightPrecision } from "./records";

type Tf = typeof TfNamespace;

export const PRECISIONS: { id: WeightPrecision; label: string; blurb: string }[] = [
  { id: "float32", label: "32-bit", blurb: "As trained." },
  { id: "float16", label: "16-bit", blurb: "Half the size, a little less exact." },
  { id: "uint8", label: "8-bit", blurb: "A quarter of the size, less exact still." },
];

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The artifact with its weights stored at a precision. A weight that is not a 32-bit float (a counter, an integer) is kept as it is. Weights that are already stored smaller are read
 * first, so this is exact about what they were.
 */
export function quantizeArtifact(artifact: ModelArtifactFile, precision: WeightPrecision): ModelArtifactFile {
  if (precision === "float32" && !artifact.weightSpecs.some((s) => (s as WeightSpec).quantization)) return artifact;
  const weights = readWeights(artifact.weightSpecs as WeightSpec[], bytesFromBase64(artifact.weightDataBase64));
  const specs: WeightSpec[] = [];
  const chunks: Uint8Array[] = [];
  weights.forEach((weight) => {
    const base = { name: weight.name, shape: weight.shape };
    if (weight.dtype !== "float32") {
      // Kept as stored: integers and flags are not made smaller.
      specs.push({ ...base, dtype: weight.dtype });
      chunks.push(weight.dtype === "int32" ? new Uint8Array((weight.data as Int32Array).slice().buffer) : (weight.data as Uint8Array));
      return;
    }
    const data = weight.data as Float32Array;
    if (precision === "float32") {
      specs.push({ ...base, dtype: "float32" });
      chunks.push(new Uint8Array(Float32Array.from(data).buffer));
    } else if (precision === "float16") {
      const out = new Uint16Array(data.length);
      for (let i = 0; i < data.length; i++) out[i] = floatToHalf(data[i]);
      specs.push({ ...base, dtype: "float32", quantization: { dtype: "float16", originalDtype: "float32" } });
      chunks.push(new Uint8Array(out.buffer));
    } else {
      let min = Infinity;
      let max = -Infinity;
      for (const v of data) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (data.length === 0) {
        min = 0;
        max = 0;
      }
      const scale = max - min > 0 ? (max - min) / 255 : 1;
      const out = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) out[i] = Math.max(0, Math.min(255, Math.round((data[i] - min) / scale)));
      specs.push({ ...base, dtype: "float32", quantization: { dtype: "uint8", scale, min, originalDtype: "float32" } });
      chunks.push(out);
    }
  });
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { ...artifact, weightSpecs: specs as ModelArtifactFile["weightSpecs"], weightDataBase64: base64Of(bytes) };
}

/** How many bytes a model's weights take as they are stored. */
export function weightBytes(artifact: ModelArtifactFile): number {
  const text = artifact.weightDataBase64;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return (text.length * 3) / 4 - padding;
}

export interface QuantizationPreview {
  precision: WeightPrecision;
  bytes: number;
  /** The share of the 32-bit size that is saved (0 to 1). */
  saved: number;
  /** How many inputs the model was asked. */
  inputs: number;
  /** The largest difference between a number the smaller model gave and the 32-bit one's. */
  worstDifference: number;
  /** The typical size of the numbers the model gives, so that the difference can be read against it. */
  typicalOutput: number;
  /** For a model that picks a class: on how many inputs it picked another. */
  changedAnswers: number;
  /** Set when the smaller model could not be run. */
  error?: string;
}

async function modelOf(tf: Tf, artifact: ModelArtifactFile): Promise<TfNamespace.LayersModel> {
  return tf.loadLayersModel(tf.io.fromMemory({ modelTopology: artifact.topology as object, weightSpecs: artifact.weightSpecs, weightData: bytesFromBase64(artifact.weightDataBase64).slice().buffer as ArrayBuffer }));
}

async function rowsOf(tf: Tf, model: TfNamespace.LayersModel, cases: ReturnType<typeof parityCases>): Promise<number[][][]> {
  const out: number[][][] = [];
  for (const one of cases) {
    const input = tf.tensor(one.data, [1, ...one.shape], one.dtype);
    const answered = model.predict(input) as TfNamespace.Tensor | TfNamespace.Tensor[];
    const list = Array.isArray(answered) ? answered : [answered];
    out.push(await Promise.all(list.map(async (t) => Array.from(await t.data()))));
    list.forEach((t) => t.dispose());
    input.dispose();
  }
  return out;
}

const pick = (row: number[]): number => (row.length === 1 ? (row[0] >= 0.5 ? 1 : 0) : row.indexOf(Math.max(...row)));

/**
 * What a precision costs: the size of the weights and how far the answers move, on inputs made from the shape of the model's input. Measured by running the model at that precision
 * beside the 32-bit one, in TensorFlow.js. Never throws: a model that cannot be run says why in `error`.
 */
export async function previewQuantization(tf: Tf, artifact: ModelArtifactFile, precisions: WeightPrecision[] = ["float16", "uint8"], vocabSize?: number): Promise<QuantizationPreview[]> {
  const reference = quantizeArtifact(artifact, "float32");
  const fullBytes = weightBytes(reference);
  const out: QuantizationPreview[] = [];
  let original: TfNamespace.LayersModel | null = null;
  try {
    original = await modelOf(tf, reference);
    const shape = (original.inputs[0].shape as (number | null)[]).slice();
    const integer = original.layers[0]?.getClassName() === "Embedding";
    const cases = parityCases([{ name: "input", type: integer ? "int32" : "float", shape }], { vocabSize, count: 24 });
    const wanted = await rowsOf(tf, original, cases);
    for (const precision of precisions) {
      const smaller = quantizeArtifact(artifact, precision);
      const bytes = weightBytes(smaller);
      try {
        const model = await modelOf(tf, smaller);
        const got = await rowsOf(tf, model, cases);
        model.dispose();
        let worst = 0;
        let total = 0;
        let count = 0;
        let changed = 0;
        got.forEach((rows, i) => {
          let differs = false;
          rows.forEach((row, j) => {
            row.forEach((v, k) => {
              worst = Math.max(worst, Math.abs(v - wanted[i][j][k]));
              total += Math.abs(wanted[i][j][k]);
              count += 1;
            });
            if (pick(row) !== pick(wanted[i][j])) differs = true;
          });
          if (differs) changed += 1;
        });
        out.push({ precision, bytes, saved: fullBytes > 0 ? 1 - bytes / fullBytes : 0, inputs: cases.length, worstDifference: worst, typicalOutput: count > 0 ? total / count : 0, changedAnswers: changed });
      } catch (error) {
        out.push({ precision, bytes, saved: fullBytes > 0 ? 1 - bytes / fullBytes : 0, inputs: cases.length, worstDifference: 0, typicalOutput: 0, changedAnswers: 0, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch (error) {
    for (const precision of precisions) out.push({ precision, bytes: 0, saved: 0, inputs: 0, worstDifference: 0, typicalOutput: 0, changedAnswers: 0, error: error instanceof Error ? error.message : String(error) });
  } finally {
    original?.dispose();
  }
  return out;
}
