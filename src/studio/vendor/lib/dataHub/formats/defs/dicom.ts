import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// DICOM (.dcm) — single-file, explicit-VR-little-endian tag reading only.
// No series grouping, no implicit-VR, no compressed transfer syntaxes, no
// pixel decode. Registered as "manifest" (one row per file), same tier as
// image/audio/video.
export const dicomFormat: FormatDescriptor = {
  id: "dicom",
  label: "DICOM",
  category: "scientific",
  datasetKind: "manifest",
  extensions: [".dcm"],
  mimeTypes: ["application/dicom"],
  magic: [{ offset: 128, bytes: [0x44, 0x49, 0x43, 0x4d] }], // "DICM"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes:
    "Tag metadata only (Rows/Columns/Modality/BitsAllocated), explicit-VR-LE only. No series " +
    "grouping, no implicit-VR, no compressed transfer syntaxes, no pixel decode.",
};

registerFormat(dicomFormat);
