import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const sqliteFormat: FormatDescriptor = {
  id: "sqlite",
  label: "SQLite",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".db", ".sqlite", ".sqlite3"],
  mimeTypes: ["application/vnd.sqlite3"],
  magic: [
    {
      offset: 0,
      bytes: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00],
    }, // "SQLite format 3\0"
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  configComponent: "table-picker",
};

registerFormat(sqliteFormat);
