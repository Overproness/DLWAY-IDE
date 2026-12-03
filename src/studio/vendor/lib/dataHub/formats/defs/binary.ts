import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

/** Terminal fallback returned by `sniffFormat` when nothing else matches. Not part of any accept list. */
export const binaryFormat: FormatDescriptor = {
  id: "binary",
  label: "Binary",
  category: "unsupported",
  datasetKind: "tabular",
  extensions: [],
  mimeTypes: [],
  weakMatch: true,
  sizeStrategy: "blob-reference",
  parserLocation: "worker",
  capabilities: { preview: false, fullParse: false, streaming: false },
};

registerFormat(binaryFormat);
