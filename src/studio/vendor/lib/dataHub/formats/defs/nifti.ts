import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// NIfTI-1 (.nii/.nii.gz) — the standard volumetric format for MRI/CT/fMRI-style
// scans. Registered as "manifest" (one row per file, like image/audio/video)
// rather than "tabular" (like hdf5/npy) since a scan is a single large blob,
// not something to flatten into a spreadsheet. .nii.gz needs no special
// handling here — the existing generic gzip pipeline decompresses and
// re-sniffs the inner bytes under the stripped filename automatically.
export const niftiFormat: FormatDescriptor = {
  id: "nifti",
  label: "NIfTI",
  category: "scientific",
  datasetKind: "manifest",
  extensions: [".nii"],
  mimeTypes: ["application/x-nifti"],
  magic: [
    { offset: 344, bytes: [0x6e, 0x2b, 0x31, 0x00] }, // "n+1\0" — single-file .nii
    { offset: 344, bytes: [0x6e, 0x69, 0x31, 0x00] }, // "ni1\0" — paired .hdr/.img (recognized, not supported)
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes:
    "Header metadata only (dimensions, voxel dtype, pixel spacing). No voxel-array decode. " +
    "Paired .hdr/.img (Analyze75-style) volumes are recognized but not supported; single-file " +
    ".nii/.nii.gz only.",
};

registerFormat(niftiFormat);
