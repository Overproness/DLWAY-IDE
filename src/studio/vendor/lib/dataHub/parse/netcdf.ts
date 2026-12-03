import type { DataHubCell } from "../types";
import { arrayToTable, buildTensorListTable, type TensorEntry } from "./tensorRows";

export interface NetcdfParseResult {
  kind: "tabular" | "tensor-listing";
  headers: string[];
  rows: DataHubCell[][];
}

/**
 * Parses a classic NetCDF-3 file via netcdfjs. A file with exactly one 1D/2D
 * variable opens as a proper tabular dataset; anything else (multiple
 * variables, or any >2D variable) becomes a tensor listing table — there is
 * no tree-browser UI yet, mirroring the HDF5 scope cut.
 */
export async function readNetcdf(buffer: ArrayBuffer): Promise<NetcdfParseResult> {
  const { NetCDFReader } = await import("netcdfjs");
  const reader = new NetCDFReader(buffer);

  const dims = reader.dimensions;
  const recordDim = reader.recordDimension;
  const dimSize = (dimId: number): number => {
    if (recordDim && dimId === recordDim.id) return recordDim.length;
    return dims[dimId]?.size ?? 0;
  };

  const variables = reader.variables;
  if (variables.length === 0) {
    throw new Error("NetCDF file contains no variables.");
  }

  const entries: TensorEntry[] = variables.map((v) => {
    const shape = v.dimensions.map(dimSize);
    const elements = shape.length ? shape.reduce((a, b) => a * b, 1) : 1;
    return { name: v.name, dtype: v.type, shape, elements, bytes: v.size };
  });

  if (entries.length === 1 && entries[0].shape.length <= 2) {
    const data = reader.getDataVariable(variables[0]);
    const { headers, rows } = arrayToTable(data, entries[0].shape, entries[0].name);
    return { kind: "tabular", headers, rows };
  }

  const { headers, rows } = buildTensorListTable(entries);
  return { kind: "tensor-listing", headers, rows };
}
