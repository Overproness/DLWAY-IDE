// safetensors (https://huggingface.co/docs/safetensors): the file format the portable project keeps weights in. It was chosen because Python reads it
// without running pickled code, the Hugging Face ecosystem uses it, and a reader is small enough to check by hand.
//
// A file is: an unsigned 64-bit little-endian header length N; N bytes of JSON; then the tensor bytes. The JSON maps each tensor name to
// `{ dtype, shape, data_offsets: [begin, end] }` (offsets are into the byte buffer that follows the header) and may hold a `__metadata__` object of strings.
//
// This reader validates what it is given, because a weights file is an input from outside: the header size is bounded, every tensor's offsets must lie in
// the buffer, tile it without gaps or overlaps, and be the size the shape and dtype say. Only the dtypes the portable format uses are accepted (F32 for
// weights, I64 for a batch-norm's batch counter); another dtype is refused by name rather than read wrongly.
//
// The writer is deterministic: tensors are ordered by name and the header is padded with spaces to a multiple of 8 (as the Python library does), so the
// same tensors always make the same bytes and a hash of the file means something.

export type SafetensorsDtype = "F32" | "I64";

export interface Tensor {
  dtype: SafetensorsDtype;
  shape: number[];
  /** Little-endian bytes of the values, row-major. */
  bytes: Uint8Array;
}

export type TensorMap = Map<string, Tensor>;

const BYTES: Record<SafetensorsDtype, number> = { F32: 4, I64: 8 };
/** A header larger than this is not a weights header. (The Python library's own limit is 100 MB.) */
const MAX_HEADER_BYTES = 100 * 1024 * 1024;

export class SafetensorsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafetensorsError";
  }
}

const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);

/** A tensor of float32 values. */
export function f32(shape: number[], values: ArrayLike<number>): Tensor {
  if (product(shape) !== values.length) throw new SafetensorsError(`a tensor of shape [${shape.join(", ")}] has ${product(shape)} values, not ${values.length}`);
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  return { dtype: "F32", shape: [...shape], bytes };
}

/** A tensor of 64-bit integers (given as numbers; a batch counter is far below 2^53). */
export function i64(shape: number[], values: ArrayLike<number>): Tensor {
  if (product(shape) !== values.length) throw new SafetensorsError(`a tensor of shape [${shape.join(", ")}] has ${product(shape)} values, not ${values.length}`);
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) {
    if (!Number.isSafeInteger(values[i])) throw new SafetensorsError(`${values[i]} is not a safe integer`);
    view.setBigInt64(i * 8, BigInt(values[i]), true);
  }
  return { dtype: "I64", shape: [...shape], bytes };
}

/** The values of a tensor, as numbers. */
export function toNumbers(tensor: Tensor): Float64Array {
  const view = new DataView(tensor.bytes.buffer, tensor.bytes.byteOffset, tensor.bytes.byteLength);
  const n = product(tensor.shape);
  const out = new Float64Array(n);
  if (tensor.dtype === "F32") for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  else for (let i = 0; i < n; i++) out[i] = Number(view.getBigInt64(i * 8, true));
  return out;
}

/** The values of a float tensor as a Float32Array. */
export function toFloat32(tensor: Tensor): Float32Array {
  if (tensor.dtype !== "F32") throw new SafetensorsError(`expected float32, got ${tensor.dtype}`);
  const n = product(tensor.shape);
  const out = new Float32Array(n);
  const view = new DataView(tensor.bytes.buffer, tensor.bytes.byteOffset, tensor.bytes.byteLength);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function writeSafetensors(tensors: TensorMap, metadata: Record<string, string> = {}): Uint8Array {
  const names = [...tensors.keys()].sort();
  const header: Record<string, unknown> = {};
  if (Object.keys(metadata).length > 0) header.__metadata__ = Object.fromEntries(Object.entries(metadata).sort(([a], [b]) => (a < b ? -1 : 1)));
  let offset = 0;
  for (const name of names) {
    const tensor = tensors.get(name)!;
    if (name === "__metadata__") throw new SafetensorsError("a tensor cannot be called __metadata__");
    if (tensor.bytes.byteLength !== product(tensor.shape) * BYTES[tensor.dtype]) throw new SafetensorsError(`${name}: ${tensor.bytes.byteLength} bytes for shape [${tensor.shape.join(", ")}] of ${tensor.dtype}`);
    header[name] = { dtype: tensor.dtype, shape: tensor.shape, data_offsets: [offset, offset + tensor.bytes.byteLength] };
    offset += tensor.bytes.byteLength;
  }
  const json = new TextEncoder().encode(JSON.stringify(header));
  const padded = Math.ceil(json.length / 8) * 8;
  const out = new Uint8Array(8 + padded + offset);
  new DataView(out.buffer).setBigUint64(0, BigInt(padded), true);
  out.set(json, 8);
  out.fill(0x20, 8 + json.length, 8 + padded);
  let at = 8 + padded;
  for (const name of names) {
    const { bytes } = tensors.get(name)!;
    out.set(bytes, at);
    at += bytes.byteLength;
  }
  return out;
}

export interface ReadResult {
  tensors: TensorMap;
  metadata: Record<string, string>;
}

export function readSafetensors(file: Uint8Array): ReadResult {
  if (file.byteLength < 8) throw new SafetensorsError("this is not a safetensors file: it is shorter than its 8-byte header length");
  const length = new DataView(file.buffer, file.byteOffset, file.byteLength).getBigUint64(0, true);
  if (length > BigInt(MAX_HEADER_BYTES)) throw new SafetensorsError(`the header claims ${length} bytes, which is too large to be a weights header`);
  const n = Number(length);
  if (8 + n > file.byteLength) throw new SafetensorsError(`the header claims ${n} bytes, but the file has only ${file.byteLength - 8} after its length`);
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.subarray(8, 8 + n)));
  } catch {
    throw new SafetensorsError("the header is not valid UTF-8 JSON");
  }
  if (!header || typeof header !== "object" || Array.isArray(header)) throw new SafetensorsError("the header is not a JSON object");
  const body = file.subarray(8 + n);
  const metadata: Record<string, string> = {};
  const entries: { name: string; dtype: SafetensorsDtype; shape: number[]; begin: number; end: number }[] = [];
  for (const [name, value] of Object.entries(header as Record<string, unknown>)) {
    if (name === "__metadata__") {
      if (!value || typeof value !== "object") throw new SafetensorsError("__metadata__ must be an object");
      for (const [k, v] of Object.entries(value)) {
        if (typeof v !== "string") throw new SafetensorsError(`__metadata__.${k} must be a string`);
        metadata[k] = v;
      }
      continue;
    }
    const spec = value as { dtype?: unknown; shape?: unknown; data_offsets?: unknown };
    if (spec.dtype !== "F32" && spec.dtype !== "I64") throw new SafetensorsError(`${name} has dtype ${JSON.stringify(spec.dtype)}; this reader accepts F32 and I64 only`);
    if (!Array.isArray(spec.shape) || spec.shape.some((d) => !Number.isSafeInteger(d) || d < 0)) throw new SafetensorsError(`${name} has an invalid shape`);
    if (!Array.isArray(spec.data_offsets) || spec.data_offsets.length !== 2 || spec.data_offsets.some((d) => !Number.isSafeInteger(d) || d < 0)) throw new SafetensorsError(`${name} has invalid data_offsets`);
    const [begin, end] = spec.data_offsets as [number, number];
    if (end < begin || end > body.byteLength) throw new SafetensorsError(`${name} reads bytes ${begin} to ${end}, outside the ${body.byteLength} bytes of data`);
    if (end - begin !== product(spec.shape as number[]) * BYTES[spec.dtype]) throw new SafetensorsError(`${name} has ${end - begin} bytes, but a ${spec.dtype} tensor of shape [${(spec.shape as number[]).join(", ")}] has ${product(spec.shape as number[]) * BYTES[spec.dtype]}`);
    entries.push({ name, dtype: spec.dtype, shape: spec.shape as number[], begin, end });
  }
  // The data must be tiled by the tensors: in order, no gaps, no overlaps, nothing left over.
  entries.sort((a, b) => a.begin - b.begin);
  let expected = 0;
  for (const entry of entries) {
    if (entry.begin !== expected) throw new SafetensorsError(`${entry.name} starts at byte ${entry.begin}, where ${expected} was expected: the tensors overlap or leave a gap`);
    expected = entry.end;
  }
  if (expected !== body.byteLength) throw new SafetensorsError(`${body.byteLength - expected} bytes of data belong to no tensor`);
  const tensors: TensorMap = new Map();
  for (const entry of entries) tensors.set(entry.name, { dtype: entry.dtype, shape: entry.shape, bytes: body.slice(entry.begin, entry.end) });
  return { tensors, metadata };
}
