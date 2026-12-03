import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

const PYODIDE_NOTE =
  "Parsed entirely in-browser via a Python engine (first use downloads ~20MB); your data never leaves the browser.";

// MATLAB v7.3+ .mat files are HDF5 containers and are matched by hdf5Format's magic
// bytes first (magic-byte matching runs before extension matching) — this format only
// ever receives older v4/v6/v7 (<=7.2) .mat files, which scipy.io.loadmat handles.
export const matFormat: FormatDescriptor = {
  id: "mat",
  label: "MATLAB (<=v7.2)",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".mat"],
  mimeTypes: ["application/x-matlab-data"],
  sizeStrategy: "inline",
  parserLocation: "pyodide",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: PYODIDE_NOTE,
};

export const stataFormat: FormatDescriptor = {
  id: "stata",
  label: "Stata",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".dta"],
  mimeTypes: ["application/x-stata-dta"],
  // Modern Stata format (v13+, releases 117-119) wraps the file in an XML-like
  // "<stata_dta>" envelope; older binary releases fall back to extension matching.
  magic: [{ offset: 0, bytes: [0x3c, 0x73, 0x74, 0x61, 0x74, 0x61, 0x5f, 0x64, 0x74, 0x61, 0x3e] }],
  sizeStrategy: "inline",
  parserLocation: "pyodide",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: PYODIDE_NOTE,
};

export const sasFormat: FormatDescriptor = {
  id: "sas",
  label: "SAS",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".sas7bdat"],
  mimeTypes: ["application/x-sas-data"],
  magic: [
    {
      offset: 0,
      bytes: [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc2, 0xea, 0x81, 0x60, 0xb3, 0x14,
        0x11, 0xcf, 0xbd, 0x92, 0x08, 0x00, 0x09, 0xc7, 0x31, 0x8c, 0x18, 0x1f, 0x10, 0x11,
      ],
    },
  ],
  sizeStrategy: "inline",
  parserLocation: "pyodide",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: PYODIDE_NOTE,
};

export const orcFormat: FormatDescriptor = {
  id: "orc",
  label: "Apache ORC",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".orc"],
  mimeTypes: ["application/x-orc"],
  magic: [{ offset: 0, bytes: [0x4f, 0x52, 0x43] }],
  sizeStrategy: "inline",
  parserLocation: "pyodide",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: `${PYODIDE_NOTE} Support depends on pyarrow's ORC build being available in the Python engine; if it isn't, convert to Parquet instead.`,
};

registerFormat(matFormat);
registerFormat(stataFormat);
registerFormat(sasFormat);
registerFormat(orcFormat);
