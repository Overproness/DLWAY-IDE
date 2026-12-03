import type { MediaMetaResult } from "./protocol";

/** Pure dispatch table for media metadata extraction — dynamic-imports exifr/utif2 lazily. */
export async function dispatchMediaMeta(formatId: string, file: File): Promise<MediaMetaResult> {
  if (formatId === "tiff") {
    const [{ readTiffMeta }, { readGeoTiffMeta }] = await Promise.all([
      import("../parse/tiff"),
      import("../parse/geotiff"),
    ]);
    const buffer = await file.arrayBuffer();
    const meta = readTiffMeta(buffer);
    const geo = await readGeoTiffMeta(buffer);
    return {
      kind: "media-meta",
      width: meta.width,
      height: meta.height,
      georeferenced: geo.georeferenced,
      bbox: geo.bbox,
      epsgCode: geo.epsgCode,
    };
  }
  if (formatId === "image" || formatId === "heic") {
    const { readImageMeta } = await import("../parse/image");
    // HEIC pixel decode isn't supported by createImageBitmap in most browsers yet —
    // EXIF (which often includes ImageWidth/ImageHeight) is still read either way.
    const meta = await readImageMeta(file, formatId !== "heic");
    return { kind: "media-meta", width: meta.width || undefined, height: meta.height || undefined, exif: meta.exif };
  }
  if (formatId === "audio" || formatId === "video") {
    const { readMediaMeta } = await import("../parse/media");
    const meta = await readMediaMeta(file);
    return { kind: "media-meta", ...meta };
  }
  if (formatId === "nifti") {
    const { readNiftiMeta } = await import("../parse/nifti");
    const meta = await readNiftiMeta(file);
    return { kind: "media-meta", ...meta };
  }
  if (formatId === "dicom") {
    const { readDicomMeta } = await import("../parse/dicom");
    const meta = await readDicomMeta(file);
    return { kind: "media-meta", ...meta };
  }
  throw new Error(`Unsupported format for media worker: "${formatId}"`);
}
