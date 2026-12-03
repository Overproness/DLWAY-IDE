import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const txtFormat: FormatDescriptor = {
  id: "txt",
  label: "Text",
  category: "document",
  datasetKind: "document",
  extensions: [".txt", ".log", ".py", ".js", ".ts"],
  mimeTypes: ["text/plain"],
  weakMatch: true,
  sizeStrategy: "inline",
  parserLocation: "main",
  capabilities: { preview: true, fullParse: false, streaming: false },
};

registerFormat(txtFormat);
