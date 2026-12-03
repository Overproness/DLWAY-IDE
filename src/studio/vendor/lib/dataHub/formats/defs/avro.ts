import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const avroFormat: FormatDescriptor = {
  id: "avro",
  label: "Avro",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".avro"],
  mimeTypes: ["application/vnd.apache.avro"],
  magic: [{ offset: 0, bytes: [0x4f, 0x62, 0x6a, 0x01] }], // "Obj\x01"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

registerFormat(avroFormat);
