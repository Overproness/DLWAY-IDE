// Weights between the two runtimes: a TF.js model's tensors (as a saved model artifact holds them) and the canonical tensors of the portable format
// (PyTorch layout, named by the IR's `parameters`, as `weights.safetensors` holds them).
//
// Both directions are driven by the IR's `parameters` table and nothing else: each entry names the TF.js layer and variable it lives in (`tfjs.layer`,
// `tfjs.var`) and how to permute it (`tfjs.perm`, `tfjs.flattenFrom`, what lib/portable/ir/weightLayout.ts defines). So every permutation of the exchange
// is in that one table and one file, and a layer the table does not know cannot be converted by accident: weights that belong to no parameter, or
// parameters with no weights, are reported with their names instead of being skipped.
//
// Neither direction throws on a mismatch a person can cause (a model edited since, a file from another design): it returns the list of problems.

import type { Ir } from "../schema";
import { fromCanonical, toCanonical } from "../ir/weightLayout";
import { f32, i64, toFloat32, type TensorMap } from "./safetensors";

type Parameter = Ir["parameters"][number];

/** A TF.js weight as a model artifact lists it. */
export interface WeightSpec {
  name: string;
  shape: number[];
  dtype: string;
  quantization?: unknown;
}

/** The weights of a TF.js model: what `weightSpecs` and the concatenated weight bytes of a model artifact say. */
export interface TfjsWeights {
  specs: readonly WeightSpec[];
  data: ArrayBuffer | Uint8Array;
}

/** What a saved model artifact (lib/ml/modelArtifact.ts) holds of its weights. */
export interface ArtifactWeights {
  weightSpecs: readonly WeightSpec[];
  weightDataBase64: string;
}

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

/** The weights of a saved model artifact, ready for `tfjsToCanonical`. */
export function weightsOfArtifact(artifact: ArtifactWeights): TfjsWeights {
  return { specs: artifact.weightSpecs, data: decodeBase64(artifact.weightDataBase64) };
}

export type Converted<T> = ({ ok: true } & T) | { ok: false; problems: string[] };

const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);
const sameShape = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((n, i) => n === b[i]);
const tfName = (p: Parameter) => `${p.tfjs!.layer}/${p.tfjs!.var}`;

/** A weight's name without what TensorFlow.js makes up: a bidirectional layer's two halves are named after layers it counts as it goes (`forward_lstm_LSTM7`), which the table calls `forward` and `backward`. */
export const stableWeightName = (name: string) => name.replace(/\/(forward|backward)_[^/]+\//, "/$1/");

/** The shape TF.js holds a parameter in: the canonical shape with `perm` undone. */
export function tfjsShapeOf(parameter: Parameter): number[] {
  const perm = parameter.tfjs?.perm;
  if (!perm) return [...parameter.shape];
  const out = new Array<number>(perm.length);
  perm.forEach((p, i) => (out[p] = parameter.shape[i]));
  return out;
}

/** A TF.js model's weights as the canonical tensors of the IR, plus the integer batch counter PyTorch keeps for each batch-norm (0: TF.js has none). */
export function tfjsToCanonical(weights: TfjsWeights, ir: Pick<Ir, "ops" | "parameters">): Converted<{ tensors: TensorMap }> {
  const problems: string[] = [];
  const bytes = weights.data instanceof Uint8Array ? weights.data : new Uint8Array(weights.data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byName = new Map<string, { spec: WeightSpec; offset: number }>();
  let offset = 0;
  for (const spec of weights.specs) {
    if (spec.quantization) problems.push(`${spec.name} is stored quantized, which is not converted (save the model without quantization)`);
    else if (spec.dtype !== "float32") problems.push(`${spec.name} is ${spec.dtype}; only float32 weights are converted`);
    else byName.set(stableWeightName(spec.name), { spec, offset });
    offset += product(spec.shape) * 4;
  }
  if (offset > bytes.byteLength) problems.push(`the weight list needs ${offset} bytes, but the data has only ${bytes.byteLength}`);
  if (problems.length > 0) return { ok: false, problems };

  const tensors: TensorMap = new Map();
  const used = new Set<string>();
  for (const parameter of ir.parameters) {
    if (!parameter.tfjs) continue;
    const name = tfName(parameter);
    const found = byName.get(name);
    if (!found) {
      problems.push(`the model has no weight ${name}, which the design needs for ${parameter.name}`);
      continue;
    }
    used.add(name);
    const expected = tfjsShapeOf(parameter);
    if (!sameShape(found.spec.shape, expected)) {
      problems.push(`${name} is [${found.spec.shape.join(", ")}] in the model, but the design needs [${expected.join(", ")}] for ${parameter.name}`);
      continue;
    }
    const values = new Float32Array(product(found.spec.shape));
    for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(found.offset + i * 4, true);
    try {
      tensors.set(parameter.name, f32(parameter.shape, toCanonical(parameter, found.spec.shape, values)));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const name of byName.keys()) if (!used.has(name)) problems.push(`the model has a weight ${name} that the design does not list`);
  if (problems.length > 0) return { ok: false, problems };
  for (const op of ir.ops) if (op.kind === "batchnorm") tensors.set(`${op.id}.num_batches_tracked`, i64([], [0]));
  return { ok: true, tensors };
}

export interface TfjsTensor {
  name: string;
  shape: number[];
  data: Float32Array;
}

/**
 * Canonical tensors as TF.js weights, in the order of the IR's `parameters`: the names, shapes and values to set on a model of the design, and the
 * `weightSpecs` plus bytes a model artifact stores them as. A tensor the IR does not list is a problem, except PyTorch's `num_batches_tracked`.
 */
export function canonicalToTfjs(tensors: TensorMap, ir: Pick<Ir, "ops" | "parameters">): Converted<{ weights: TfjsTensor[]; weightSpecs: WeightSpec[]; weightData: Uint8Array }> {
  const problems: string[] = [];
  const weights: TfjsTensor[] = [];
  const listed = new Set<string>();
  for (const parameter of ir.parameters) {
    if (!parameter.tfjs) continue;
    listed.add(parameter.name);
    const tensor = tensors.get(parameter.name);
    if (!tensor) {
      problems.push(`the file has no tensor ${parameter.name}`);
      continue;
    }
    if (tensor.dtype !== "F32") {
      problems.push(`${parameter.name} is ${tensor.dtype}, not float32`);
      continue;
    }
    if (!sameShape(tensor.shape, parameter.shape)) {
      problems.push(`${parameter.name} is [${tensor.shape.join(", ")}] in the file, but the design says [${parameter.shape.join(", ")}]`);
      continue;
    }
    const converted = fromCanonical(parameter, toFloat32(tensor));
    weights.push({ name: tfName(parameter), shape: converted.shape, data: converted.data });
  }
  const counters = new Set(ir.ops.filter((op) => op.kind === "batchnorm").map((op) => `${op.id}.num_batches_tracked`));
  for (const name of tensors.keys()) if (!listed.has(name) && !counters.has(name)) problems.push(`the file has a tensor ${name} that the design does not list`);
  if (problems.length > 0) return { ok: false, problems };
  const weightData = new Uint8Array(weights.reduce((n, w) => n + w.data.length * 4, 0));
  const out = new DataView(weightData.buffer);
  let at = 0;
  for (const w of weights) for (let i = 0; i < w.data.length; i++, at += 4) out.setFloat32(at, w.data[i], true);
  return { ok: true, weights, weightSpecs: weights.map((w) => ({ name: w.name, shape: w.shape, dtype: "float32" })), weightData };
}
