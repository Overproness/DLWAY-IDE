import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const xlsxFormat: FormatDescriptor = {
  id: "xlsx",
  label: "Excel",
  category: "tabular",
  datasetKind: "tabular",
  extensions: [".xlsx", ".xls", ".xlsm", ".xlsb"],
  mimeTypes: [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
  ],
  refines: "zip", // .xlsx is itself a ZIP container and shares its magic bytes
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  configComponent: "sheet-picker",
};

registerFormat(xlsxFormat);
