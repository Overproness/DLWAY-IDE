import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// HDF5's 8-byte signature also identifies MATLAB v7.3+ (.mat) and NetCDF-4 (.nc/.nc4)
// files, since both are HDF5 containers under the hood — magic-byte matching (which
// runs before extension matching in sniffFormat) routes all three here automatically.
export const hdf5Format: FormatDescriptor = {
  id: "hdf5",
  label: "HDF5",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".h5", ".hdf5", ".he5", ".nc4"],
  mimeTypes: ["application/x-hdf5"],
  magic: [{ offset: 0, bytes: [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a] }],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes:
    "A file with exactly one 1D/2D dataset opens as a table; files with multiple or higher-dimensional " +
    "datasets open as a tensor listing (name/dtype/shape) instead. There is no tree-browser yet.",
};

// Classic NetCDF-3 ("CDF\\x01" / "CDF\\x02"). NetCDF-4 files are HDF5 containers and
// are matched by hdf5Format's magic above instead.
export const netcdfFormat: FormatDescriptor = {
  id: "netcdf",
  label: "NetCDF",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".nc", ".cdf"],
  mimeTypes: ["application/x-netcdf"],
  magic: [
    { offset: 0, bytes: [0x43, 0x44, 0x46, 0x01] },
    { offset: 0, bytes: [0x43, 0x44, 0x46, 0x02] },
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes:
    "A file with exactly one 1D/2D variable opens as a table; files with multiple or higher-dimensional " +
    "variables open as a tensor listing (name/dtype/shape) instead. There is no tree-browser yet.",
};

registerFormat(hdf5Format);
registerFormat(netcdfFormat);
