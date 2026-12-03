import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const fixedWidthFormat: FormatDescriptor = {
  id: "fixed-width",
  label: "Fixed-width text",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".fwf"],
  mimeTypes: ["text/plain"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  configComponent: "fixed-width",
};

registerFormat(fixedWidthFormat);
