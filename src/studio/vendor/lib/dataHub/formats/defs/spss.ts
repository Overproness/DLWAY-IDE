import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// An SPSS system file starts with "$FL2" (a "$FL3" file is the zlib-compressed .zsav, which is recognised but not read). It is read in a worker by lib/dataHub/parse/spss.ts: numbers, text, dates, and the value labels
// ("1 = Male") that come as a column beside the coded one. Python's reader for it (pyreadstat) is a C extension that the browser's Python does not have, so this one is written in TypeScript.
export const spssFormat: FormatDescriptor = {
  id: "spss",
  label: "SPSS",
  category: "scientific",
  datasetKind: "tabular",
  extensions: [".sav"],
  mimeTypes: ["application/x-spss-sav"],
  magic: [{ offset: 0, bytes: [0x24, 0x46, 0x4c, 0x32] }], // "$FL2"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: "Read in the browser. Value labels become a '(label)' column beside each coded column. A compressed .zsav file is not supported: save it again as a plain .sav.",
};

registerFormat(spssFormat);
