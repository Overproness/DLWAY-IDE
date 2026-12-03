import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// PNG/JPEG/WebP/GIF/BMP/AVIF/SVG all decode via the same browser-native
// createImageBitmap() path, so they share one "image" format id. SVG is
// intentionally extension-matched only (no content-sniffing promotes a
// generic XML/text file to "svg") and, like every other image here, is never
// rendered via dangerouslySetInnerHTML or a <object>/<iframe> document
// context — createImageBitmap decodes it the same inert way a plain
// `<img src>` would, so embedded <script>/event-handler content never runs.
export const imageFormat: FormatDescriptor = {
  id: "image",
  label: "Image",
  category: "image",
  datasetKind: "manifest",
  extensions: [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".svg"],
  mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif", "image/svg+xml"],
  magic: [
    { offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }, // PNG
    { offset: 0, bytes: [0xff, 0xd8, 0xff] }, // JPEG
    { offset: 8, bytes: [0x57, 0x45, 0x42, 0x50] }, // "WEBP" at offset 8 (inside a RIFF container)
    { offset: 0, bytes: [0x47, 0x49, 0x46, 0x38] }, // "GIF8"
    { offset: 0, bytes: [0x42, 0x4d] }, // "BM"
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const tiffFormat: FormatDescriptor = {
  id: "tiff",
  label: "TIFF",
  category: "image",
  datasetKind: "manifest",
  extensions: [".tif", ".tiff"],
  mimeTypes: ["image/tiff"],
  magic: [
    { offset: 0, bytes: [0x49, 0x49, 0x2a, 0x00] }, // little-endian
    { offset: 0, bytes: [0x4d, 0x4d, 0x00, 0x2a] }, // big-endian
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: "Large TIFF/GeoTIFF files aren't previewed above the size limit yet, reading metadata requires loading the full file into memory, which isn't safe for very large rasters.",
};

// HEIC/HEIF pixel decode isn't broadly supported by createImageBitmap yet — this is
// metadata-only (EXIF, which often carries the pixel dimensions) until that changes.
export const heicFormat: FormatDescriptor = {
  id: "heic",
  label: "HEIC/HEIF",
  category: "image",
  datasetKind: "manifest",
  extensions: [".heic", ".heif"],
  mimeTypes: ["image/heic", "image/heif"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: false, fullParse: true, streaming: false },
  securityNotes: "HEIC pixel preview isn't supported yet. Only file metadata (EXIF) is read.",
};

registerFormat(imageFormat);
registerFormat(tiffFormat);
registerFormat(heicFormat);
