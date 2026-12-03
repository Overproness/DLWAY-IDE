import { unzipSync } from "fflate";
import { parseNpyArray, npyArraysToResult, type NpyParseResult } from "./npy";

/** NPZ is a plain ZIP of one .npy file per array (numpy.savez's own format). */
export function parseNpz(buffer: ArrayBuffer): NpyParseResult {
  const files = unzipSync(new Uint8Array(buffer));
  const entries = Object.entries(files).filter(([path]) => path.toLowerCase().endsWith(".npy"));
  if (entries.length === 0) {
    throw new Error("NPZ archive contains no .npy arrays.");
  }
  const arrays = entries.map(([path, data]) => {
    const name = path.replace(/\.npy$/i, "");
    const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    return parseNpyArray(arrayBuffer, name);
  });
  return npyArraysToResult(arrays);
}
