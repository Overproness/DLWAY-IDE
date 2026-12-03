import { quoteLiteral } from "../../engine/sql";
import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const psvFormat: FormatDescriptor = {
  id: "psv",
  label: "Pipe-separated",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".psv"],
  mimeTypes: ["text/plain"],
  sizeStrategy: "line-cursor",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: true },
  duckdbReader: (name) => `read_csv_auto(${quoteLiteral(name)}, delim='|')`,
};

registerFormat(psvFormat);
