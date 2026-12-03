// Real per-image width/height for the Manifest tab's "dimensions" column (design artboard 4d) —
// closes the one disclosed content-parsing gap this arc's Manifest pass explicitly called out as
// NOT built, unlike COCO-annotation parsing (a genuinely different kind of "content" — JSON
// structure, not an image's own header) or per-file class labels (Stratified splitting), image
// dimensions are a cheap, general, format-agnostic decode: createImageBitmap() only needs to read
// enough of the file to know its size, not fully render it, and works for every raster format the
// browser can decode (jpg/png/gif/webp/bmp/etc.) with no per-format code here at all.
//
// Not unit-tested directly — createImageBitmap needs a real browser image decoder unavailable in
// vitest's node environment (no local shim exists for it, unlike OPFS/IndexedDB); verified via a
// live browser check instead (see the plan doc's own follow-on entry for this pass).

export interface ImageDimensions {
  width: number;
  height: number;
}

/** Null (never throws) for anything that isn't a decodable raster image — a corrupt file, an
 *  unsupported format, or a non-image file mistakenly tagged the "image" role. */
export async function readImageDimensions(file: File): Promise<ImageDimensions | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return null;
  }
}
