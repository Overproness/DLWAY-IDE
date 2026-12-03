import type { DataHubCell } from "../types";
import { arrayToTable, buildTensorListTable, type TensorEntry } from "./tensorRows";

export interface Hdf5ParseResult {
  kind: "tabular" | "tensor-listing";
  headers: string[];
  rows: DataHubCell[][];
}

interface H5Dataset {
  shape: number[] | null;
  dtype: unknown;
  metadata: { size: number; total_size: number };
  to_array(): unknown;
  value: unknown;
}

/**
 * Parses an HDF5 (or MATLAB v7.3 / NetCDF-4, both HDF5-based) file via h5wasm.
 * A file with exactly one 1D/2D dataset opens as a proper tabular dataset;
 * anything else (multiple datasets, or any >2D array) becomes a tensor listing
 * table (name/dtype/shape/elements/bytes) — there is no tree-browser UI yet.
 */
export async function readHdf5(buffer: ArrayBuffer, fileName: string): Promise<Hdf5ParseResult> {
  const h5wasm = await import("h5wasm");
  const Module = await h5wasm.ready;
  const { FS } = Module;

  const safeName = fileName.replace(/[^\w.\-]/g, "_");
  const tempPath = `/tmp_${Date.now()}_${Math.random().toString(36).slice(2)}_${safeName}`;
  FS.writeFile(tempPath, new Uint8Array(buffer));

  let file: InstanceType<typeof h5wasm.File> | null = null;
  try {
    file = new h5wasm.File(tempPath, "r");

    const datasetPaths: string[] = [];
    for (const path of file.paths()) {
      const entity = file.get(path);
      if (entity instanceof h5wasm.Dataset) datasetPaths.push(path);
    }

    if (datasetPaths.length === 0) {
      throw new Error("HDF5 file contains no datasets.");
    }

    const entries: TensorEntry[] = datasetPaths.map((path) => {
      const dataset = file!.get(path) as unknown as H5Dataset;
      const shape = dataset.shape ?? [];
      return {
        name: path,
        dtype: String(dataset.dtype),
        shape,
        elements: dataset.metadata.total_size,
        bytes: dataset.metadata.size * dataset.metadata.total_size,
      };
    });

    if (entries.length === 1 && entries[0].shape.length <= 2) {
      const dataset = file.get(datasetPaths[0]) as unknown as H5Dataset;
      const shape = entries[0].shape;
      const data = dataset.to_array() ?? dataset.value;
      const { headers, rows } = arrayToTable(data, shape, entries[0].name.split("/").pop() || "value");
      return { kind: "tabular", headers, rows };
    }

    const { headers, rows } = buildTensorListTable(entries);
    return { kind: "tensor-listing", headers, rows };
  } finally {
    file?.close();
    try {
      FS.unlink(tempPath);
    } catch {
      // best-effort cleanup of the in-memory FS
    }
  }
}
