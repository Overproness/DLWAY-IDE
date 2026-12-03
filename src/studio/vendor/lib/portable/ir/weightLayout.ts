// How one tensor of a TF.js model becomes the IR's canonical (PyTorch) layout, and back. The IR's `parameters` table says *which* permutation applies to
// each tensor (`tfjs.perm`, `tfjs.flattenFrom`); this file is the one place that says what those fields mean, and the tests run a model both ways to hold it
// to that.
//
//   perm          The canonical tensor is the TF.js one with its axes reordered: canonical.shape[i] = tfjs.shape[perm[i]]. A Conv kernel [kh, kw, in, out]
//                 with perm [3, 2, 0, 1] is [out, in, kh, kw]; a Dense kernel [in, out] with perm [1, 0] is [out, in].
//   flattenFrom   The tensor is a Dense weight whose input came from flattening a feature map. TF.js flattens [h, w, c] in H·W·C order and PyTorch flattens
//                 [c, h, w] in C·H·W order, so after `perm` the columns of the [out, in] matrix are re-ordered from the first to the second.

import type { Ir } from "../schema";

type Parameter = Ir["parameters"][number];

const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);

/** Reorders the axes of a row-major tensor: the result has `shape[perm[i]]` as its i-th size. */
export function transpose(data: ArrayLike<number>, shape: readonly number[], perm: readonly number[]): Float32Array {
  if (perm.length !== shape.length || new Set(perm).size !== perm.length || perm.some((p) => p < 0 || p >= shape.length)) {
    throw new Error(`perm [${perm.join(", ")}] is not a permutation of ${shape.length} axes`);
  }
  const out = new Float32Array(data.length);
  const outShape = perm.map((p) => shape[p]);
  const stride = new Array<number>(shape.length);
  for (let i = shape.length - 1, run = 1; i >= 0; i--) {
    stride[i] = run;
    run *= shape[i];
  }
  const index = new Array<number>(shape.length).fill(0);
  for (let flat = 0; flat < out.length; flat++) {
    let source = 0;
    for (let i = 0; i < index.length; i++) source += index[i] * stride[perm[i]];
    out[flat] = data[source];
    for (let i = index.length - 1; i >= 0; i--) {
      if (++index[i] < outShape[i]) break;
      index[i] = 0;
    }
  }
  return out;
}

/** The inverse of a permutation. */
export function inversePerm(perm: readonly number[]): number[] {
  const inverse = new Array<number>(perm.length);
  perm.forEach((p, i) => (inverse[p] = i));
  return inverse;
}

/** The shape a tensor has after `perm`. */
export function permutedShape(shape: readonly number[], perm?: readonly number[]): number[] {
  return perm ? perm.map((p) => shape[p]) : [...shape];
}

/** The columns of an `[rows, h·w·c]` matrix moved between H·W·C order (TF.js) and C·H·W order (PyTorch). */
function reorderColumns(data: Float32Array, rows: number, [h, w, c]: readonly [number, number, number], direction: "hwc-to-chw" | "chw-to-hwc"): Float32Array {
  const columns = h * w * c;
  if (data.length !== rows * columns) throw new Error(`a [${rows}, ${columns}] matrix was expected for a flatten of [${h}, ${w}, ${c}], but there are ${data.length} values`);
  const out = new Float32Array(data.length);
  for (let row = 0; row < rows; row++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < c; k++) {
          const hwc = row * columns + (y * w + x) * c + k;
          const chw = row * columns + (k * h + y) * w + x;
          if (direction === "hwc-to-chw") out[chw] = data[hwc];
          else out[hwc] = data[chw];
        }
      }
    }
  }
  return out;
}

/** A TF.js tensor of this parameter, as the canonical tensor. `tfShape` is the shape TF.js holds it in. */
export function toCanonical(parameter: Parameter, tfShape: readonly number[], data: ArrayLike<number>): Float32Array {
  const spec = parameter.tfjs;
  if (!spec) throw new Error(`${parameter.name} has no TF.js counterpart`);
  const permuted = permutedShape(tfShape, spec.perm);
  if (permuted.length !== parameter.shape.length || permuted.some((n, i) => n !== parameter.shape[i])) {
    throw new Error(`${parameter.name}: TF.js holds [${tfShape.join(", ")}], which is [${permuted.join(", ")}] after the permutation, not the [${parameter.shape.join(", ")}] the IR lists`);
  }
  let out: Float32Array = spec.perm ? transpose(data, tfShape, spec.perm) : Float32Array.from(data);
  if (spec.flattenFrom) out = reorderColumns(out, parameter.shape[0], spec.flattenFrom.hwc, "hwc-to-chw");
  return out;
}

/** A canonical tensor of this parameter, as TF.js holds it. */
export function fromCanonical(parameter: Parameter, data: ArrayLike<number>): { shape: number[]; data: Float32Array } {
  const spec = parameter.tfjs;
  if (!spec) throw new Error(`${parameter.name} has no TF.js counterpart`);
  if (data.length !== product(parameter.shape)) throw new Error(`${parameter.name}: ${data.length} values for a tensor of [${parameter.shape.join(", ")}]`);
  let canonical: Float32Array = Float32Array.from(data);
  if (spec.flattenFrom) canonical = reorderColumns(canonical, parameter.shape[0], spec.flattenFrom.hwc, "chw-to-hwc");
  if (!spec.perm) return { shape: [...parameter.shape], data: canonical };
  const back = inversePerm(spec.perm);
  return { shape: back.map((p) => parameter.shape[p]), data: transpose(canonical, parameter.shape, back) };
}
