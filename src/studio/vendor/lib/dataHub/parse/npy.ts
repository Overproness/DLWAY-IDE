import type { DataHubCell } from "../types";
import { arrayToTable, buildTensorListTable, type TensorEntry } from "./tensorRows";

export interface NpyArray {
  name: string;
  dtype: string;
  shape: number[];
  data: ArrayLike<number | bigint> | number[];
}

export interface NpyParseResult {
  kind: "tabular" | "tensor-listing";
  headers: string[];
  rows: DataHubCell[][];
  /** Set when the array has more rows than the cap and the rest were left out (as for Parquet, Arrow and Avro). */
  truncated?: boolean;
}

/** As the Parquet, Arrow, Avro and SQLite readers: a table of this many rows or fewer is read whole. */
export const DEFAULT_NPY_ROW_LIMIT = 100_000;

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // "\x93NUMPY"

type TypedArrayCtor =
  | Int8ArrayConstructor
  | Uint8ArrayConstructor
  | Int16ArrayConstructor
  | Uint16ArrayConstructor
  | Int32ArrayConstructor
  | Uint32ArrayConstructor
  | Float32ArrayConstructor
  | Float64ArrayConstructor
  | BigInt64ArrayConstructor
  | BigUint64ArrayConstructor;

const DTYPE_CTORS: Record<string, TypedArrayCtor> = {
  b1: Uint8Array, // bool
  i1: Int8Array,
  u1: Uint8Array,
  i2: Int16Array,
  u2: Uint16Array,
  i4: Int32Array,
  u4: Uint32Array,
  i8: BigInt64Array,
  u8: BigUint64Array,
  f4: Float32Array,
  f8: Float64Array,
};

/** Parses a single .npy array from a buffer (the format npz members also use). */
export function parseNpyArray(buffer: ArrayBuffer, name = "value"): NpyArray {
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw new Error("Not a valid .npy file (bad magic).");
  }
  const major = bytes[6];
  let headerLenOffset: number;
  let headerLen: number;
  const view = new DataView(buffer);
  if (major === 1) {
    headerLen = view.getUint16(8, true);
    headerLenOffset = 10;
  } else {
    headerLen = view.getUint32(8, true);
    headerLenOffset = 12;
  }
  const headerText = new TextDecoder("latin1").decode(
    bytes.subarray(headerLenOffset, headerLenOffset + headerLen),
  );

  const descrMatch = headerText.match(/'descr'\s*:\s*'([^']+)'/);
  const shapeMatch = headerText.match(/'shape'\s*:\s*\(([^)]*)\)/);
  const fortranMatch = headerText.match(/'fortran_order'\s*:\s*(True|False)/);
  if (!descrMatch || !shapeMatch) {
    throw new Error("Could not parse .npy header (missing descr/shape).");
  }
  const descr = descrMatch[1];
  const shape = shapeMatch[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => parseInt(s, 10));
  const fortranOrder = fortranMatch?.[1] === "True";
  if (fortranOrder && shape.length > 1) {
    throw new Error("Fortran-ordered multi-dimensional .npy arrays are not supported.");
  }

  const byteOrder = descr[0];
  const typeCode = descr.slice(1);
  const dataStart = headerLenOffset + headerLen;

  const Ctor = DTYPE_CTORS[typeCode];
  if (!Ctor) {
    throw new Error(`Unsupported .npy dtype: "${descr}".`);
  }
  const littleEndian = byteOrder !== ">";
  const elementSize = Ctor.BYTES_PER_ELEMENT;
  const numElements = shape.length === 0 ? 1 : shape.reduce((a, b) => a * b, 1);

  let data: ArrayLike<number | bigint>;
  if (littleEndian || elementSize === 1) {
    data = new Ctor(buffer.slice(dataStart, dataStart + numElements * elementSize)) as unknown as ArrayLike<
      number | bigint
    >;
  } else {
    // Big-endian: byte-swap into a fresh little-endian-interpreted buffer.
    const swapped = new Uint8Array(numElements * elementSize);
    for (let i = 0; i < numElements; i++) {
      for (let b = 0; b < elementSize; b++) {
        swapped[i * elementSize + b] = bytes[dataStart + i * elementSize + (elementSize - 1 - b)];
      }
    }
    data = new Ctor(swapped.buffer) as unknown as ArrayLike<number | bigint>;
  }

  return { name, dtype: descr, shape, data };
}

function toTensorEntry(arr: NpyArray): TensorEntry {
  const elements = arr.shape.length === 0 ? 1 : arr.shape.reduce((a, b) => a * b, 1);
  const bytesPerElement = DTYPE_CTORS[arr.dtype.slice(1)]?.BYTES_PER_ELEMENT ?? 0;
  return { name: arr.name, dtype: arr.dtype, shape: arr.shape, elements, bytes: elements * bytesPerElement };
}

/** Renders one or more parsed .npy arrays using the same tabular/tensor-listing rule as HDF5/NetCDF. */
export function npyArraysToResult(arrays: NpyArray[], rowLimit: number = DEFAULT_NPY_ROW_LIMIT): NpyParseResult {
  if (arrays.length === 1 && arrays[0].shape.length <= 2) {
    const { headers, rows, truncated } = arrayToTable(arrays[0].data, arrays[0].shape, arrays[0].name, rowLimit);
    return { kind: "tabular", headers, rows, ...(truncated ? { truncated } : {}) };
  }
  const { headers, rows } = buildTensorListTable(arrays.map(toTensorEntry));
  return { kind: "tensor-listing", headers, rows };
}

export function parseNpy(buffer: ArrayBuffer, fileName = "value", rowLimit: number = DEFAULT_NPY_ROW_LIMIT): NpyParseResult {
  const name = fileName.replace(/\.npy$/i, "");
  return npyArraysToResult([parseNpyArray(buffer, name)], rowLimit);
}
