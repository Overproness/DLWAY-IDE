import type { DataHubCell } from "../types";
import { buildTensorListTable, type TensorEntry } from "./tensorRows";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

interface TensorHeaderEntry {
  dtype: string;
  shape: number[];
  data_offsets: [number, number];
}

/**
 * Reads a safetensors file's header and lists its tensors (name/dtype/shape/bytes).
 * Always renders as a listing — these files are typically large multi-tensor model
 * checkpoints, so there is no "single small array -> table" special case here (unlike
 * HDF5/NetCDF/NPY, which are more often small scientific data).
 */
export function parseSafetensors(buffer: ArrayBuffer): ParsedTable {
  if (buffer.byteLength < 8) {
    throw new Error("Not a valid safetensors file (too short).");
  }
  const view = new DataView(buffer);
  const headerLenLow = view.getUint32(0, true);
  const headerLenHigh = view.getUint32(4, true);
  if (headerLenHigh !== 0) {
    throw new Error("Safetensors header is implausibly large; refusing to parse.");
  }
  const headerLen = headerLenLow;
  if (8 + headerLen > buffer.byteLength) {
    throw new Error("Not a valid safetensors file (header length exceeds file size).");
  }

  const headerBytes = new Uint8Array(buffer, 8, headerLen);
  const headerText = new TextDecoder("utf-8").decode(headerBytes);
  let header: Record<string, TensorHeaderEntry | Record<string, string>>;
  try {
    header = JSON.parse(headerText);
  } catch {
    throw new Error("Not a valid safetensors file (header is not valid JSON).");
  }

  const entries: TensorEntry[] = [];
  for (const [name, meta] of Object.entries(header)) {
    if (name === "__metadata__") continue;
    const tensor = meta as TensorHeaderEntry;
    if (!tensor.shape || !tensor.data_offsets) continue;
    const elements = tensor.shape.length === 0 ? 1 : tensor.shape.reduce((a, b) => a * b, 1);
    const bytes = tensor.data_offsets[1] - tensor.data_offsets[0];
    entries.push({ name, dtype: tensor.dtype, shape: tensor.shape, elements, bytes });
  }
  if (entries.length === 0) {
    throw new Error("Safetensors file contains no tensors.");
  }

  return buildTensorListTable(entries);
}
