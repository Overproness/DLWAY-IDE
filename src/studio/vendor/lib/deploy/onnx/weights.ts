// A model's weights, cut out of the bytes TensorFlow.js wrote them as: each as an array of numbers with its shape and the layer it belongs to. Reads the stored forms the
// TensorFlow.js format has (32-bit floats, integers, and weights kept as 16-bit floats or 8- and 16-bit integers with the numbers to turn them back), so that a model whose
// weights were made smaller is read as exactly what it will answer with.

export interface WeightSpec {
  name: string;
  shape: number[];
  dtype: string;
  quantization?: { dtype: string; min?: number; scale?: number; originalDtype?: string };
}

export interface Weight {
  /** The name TensorFlow.js gave it: "dense_Dense1/kernel". */
  name: string;
  /** The part after the last slash: "kernel". */
  short: string;
  /** The layer it belongs to: everything before the last slash. */
  layer: string;
  shape: number[];
  dtype: "float32" | "int32" | "bool";
  data: Float32Array | Int32Array | Uint8Array;
}

/** A 16-bit float's bits as the number. */
export function halfToFloat(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * Math.pow(2, -14) * (fraction / 1024);
  if (exponent === 0x1f) return fraction ? NaN : sign * Infinity;
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024);
}

/** A number as the bits of the nearest 16-bit float (round to nearest, ties to even; beyond its range the nearest infinity). */
export function floatToHalf(value: number): number {
  if (Number.isNaN(value)) return 0x7e00;
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  const a = Math.abs(value);
  if (a === Infinity || a >= 65520) return sign | 0x7c00;
  if (a < Math.pow(2, -24) / 2) return sign;
  if (a < Math.pow(2, -14)) {
    // A subnormal number: the fraction counted in 2^-24.
    return sign | Math.round(a / Math.pow(2, -24));
  }
  let exponent = Math.floor(Math.log2(a));
  let mantissa = a / Math.pow(2, exponent) - 1;
  // Log2 can be off by one at an exact power of two.
  if (mantissa < 0) {
    exponent -= 1;
    mantissa = a / Math.pow(2, exponent) - 1;
  } else if (mantissa >= 1) {
    exponent += 1;
    mantissa = a / Math.pow(2, exponent) - 1;
  }
  let fraction = mantissa * 1024;
  const floor = Math.floor(fraction);
  const diff = fraction - floor;
  fraction = diff > 0.5 || (diff === 0.5 && floor % 2 === 1) ? floor + 1 : floor;
  if (fraction === 1024) {
    fraction = 0;
    exponent += 1;
  }
  if (exponent > 15) return sign | 0x7c00;
  return sign | ((exponent + 15) << 10) | fraction;
}

const BYTES: Record<string, number> = { float32: 4, int32: 4, bool: 1 };

/** Cuts the weight bytes into the weights the specs list, in order. Throws when the specs and the bytes do not agree. */
export function readWeights(specs: WeightSpec[], bytes: Uint8Array): Weight[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Weight[] = [];
  let offset = 0;
  for (const spec of specs) {
    const count = spec.shape.reduce((a, b) => a * b, 1);
    const slash = spec.name.lastIndexOf("/");
    const base = { name: spec.name, short: spec.name.slice(slash + 1), layer: slash < 0 ? "" : spec.name.slice(0, slash), shape: spec.shape };
    const q = spec.quantization;
    if (q) {
      const width = q.dtype === "uint8" ? 1 : 2;
      const data = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const at = offset + i * width;
        if (q.dtype === "float16") data[i] = halfToFloat(view.getUint16(at, true));
        else if (q.dtype === "uint8") data[i] = (q.min ?? 0) + (q.scale ?? 1) * view.getUint8(at);
        else if (q.dtype === "uint16") data[i] = (q.min ?? 0) + (q.scale ?? 1) * view.getUint16(at, true);
        else throw new Error(`The weight ${spec.name} is stored as ${q.dtype}, which cannot be read.`);
      }
      offset += count * width;
      out.push({ ...base, dtype: "float32", data });
      continue;
    }
    const width = BYTES[spec.dtype];
    if (!width) throw new Error(`The weight ${spec.name} has type ${spec.dtype}, which cannot be read.`);
    if (offset + count * width > bytes.length) throw new Error(`The weight files are shorter than the model's weights need (at ${spec.name}).`);
    if (spec.dtype === "float32") {
      const data = new Float32Array(count);
      for (let i = 0; i < count; i++) data[i] = view.getFloat32(offset + i * 4, true);
      out.push({ ...base, dtype: "float32", data });
    } else if (spec.dtype === "int32") {
      const data = new Int32Array(count);
      for (let i = 0; i < count; i++) data[i] = view.getInt32(offset + i * 4, true);
      out.push({ ...base, dtype: "int32", data });
    } else out.push({ ...base, dtype: "bool", data: bytes.slice(offset, offset + count) });
    offset += count * width;
  }
  if (offset !== bytes.length) throw new Error(`The weight files hold ${bytes.length} bytes and the model's weights come to ${offset}.`);
  return out;
}

/** The weights of each layer, by the name each is given inside it ("kernel", "bias"). */
export function weightsByLayer(weights: Weight[]): Map<string, Map<string, Weight>> {
  const out = new Map<string, Map<string, Weight>>();
  for (const w of weights) {
    const layer = out.get(w.layer) ?? new Map<string, Weight>();
    layer.set(w.short, w);
    out.set(w.layer, layer);
  }
  return out;
}
