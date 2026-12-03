import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const xmlFormat: FormatDescriptor = {
  id: "xml",
  label: "XML",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".xml"],
  mimeTypes: ["application/xml", "text/xml"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  configComponent: "record-path",
};

registerFormat(xmlFormat);
