import type { ParquetRows } from "./types";

/** The rows of a Parquet file as plain objects (nested columns as nested objects), for the actions in a Delta checkpoint. */
export const readParquetObjects: ParquetRows = async (bytes) => {
  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return parquetReadObjects({ file: { byteLength: buffer.byteLength, slice: (start: number, end?: number) => buffer.slice(start, end) }, compressors }) as Promise<Record<string, unknown>[]>;
};
