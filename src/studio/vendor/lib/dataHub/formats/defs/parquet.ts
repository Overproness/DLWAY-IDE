import { quoteLiteral } from "../../engine/sql";
import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const parquetFormat: FormatDescriptor = {
  id: "parquet",
  label: "Parquet",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".parquet"],
  mimeTypes: ["application/vnd.apache.parquet"],
  magic: [{ offset: -4, bytes: [0x50, 0x41, 0x52, 0x31] }], // "PAR1" footer
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  duckdbReader: (name) => `read_parquet(${quoteLiteral(name)})`,
};

registerFormat(parquetFormat);
