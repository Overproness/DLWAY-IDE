import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const arrowFormat: FormatDescriptor = {
  id: "arrow",
  label: "Arrow / Feather",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".arrow", ".feather"],
  mimeTypes: ["application/vnd.apache.arrow.file"],
  magic: [{ offset: 0, bytes: [0x41, 0x52, 0x52, 0x4f, 0x57, 0x31, 0x00, 0x00] }], // "ARROW1\0\0"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

registerFormat(arrowFormat);
