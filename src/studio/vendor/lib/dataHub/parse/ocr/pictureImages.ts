// Pictures as images the OCR engine reads: PNG, JPEG, WebP and BMP as they are; others the browser decodes (GIF, AVIF, and HEIC where it can) redrawn to PNG; TIFF, which browsers do not
// decode, read here page by page.

import UTIF from "utif2";
import { turnedSize, type QuarterTurn } from "./rotation";

/** What the engine reads as it is. */
const ENGINE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/bmp"]);
/** The largest side a decoded TIFF page is drawn at; scans at 600 dpi would not fit in memory. */
const MAX_SIDE = 4200;
const isTiff = (name: string) => /\.tiff?$/i.test(name);
const isHeic = (name: string) => /\.(heic|heif)$/i.test(name);

/** How many pictures a file holds: a TIFF can be a document of several pages. */
export function pictureCount(name: string, bytes: ArrayBuffer): number {
  return isTiff(name) ? Math.max(1, UTIF.decode(bytes).filter((ifd) => ifd.t256 !== undefined).length) : 1;
}

async function toPng(width: number, height: number, draw: (context: OffscreenCanvasRenderingContext2D) => void): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  draw(context);
  return canvas.convertToBlob({ type: "image/png" });
}

/** Page `index` (0-based) of a picture file, as an image the engine reads. */
export async function engineImage(name: string, blob: Blob, index = 0): Promise<Blob> {
  if (isTiff(name)) {
    const bytes = await blob.arrayBuffer();
    const ifd = UTIF.decode(bytes).filter((entry) => entry.t256 !== undefined)[index];
    if (!ifd) throw new Error(`${name} has no page ${index + 1}.`);
    UTIF.decodeImage(bytes, ifd);
    const rgba = UTIF.toRGBA8(ifd);
    const full = new ImageData(new Uint8ClampedArray(rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.byteLength) as ArrayBuffer), ifd.width, ifd.height);
    const scale = Math.min(1, MAX_SIDE / Math.max(ifd.width, ifd.height));
    const bitmap = await createImageBitmap(full);
    const png = await toPng(Math.round(ifd.width * scale), Math.round(ifd.height * scale), (context) => context.drawImage(bitmap, 0, 0, Math.round(ifd.width * scale), Math.round(ifd.height * scale)));
    bitmap.close();
    return png;
  }
  if (ENGINE_TYPES.has(blob.type)) return blob;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error(isHeic(name) ? "This browser cannot decode HEIC pictures (Safari can). Convert them to JPEG or PNG first." : `This browser cannot decode ${name}.`);
  }
  const png = await toPng(bitmap.width, bitmap.height, (context) => context.drawImage(bitmap, 0, 0));
  bitmap.close();
  return png;
}

/** A picture the engine reads, turned clockwise by a quarter turn and drawn at most `maxSide` pixels on its long side (a smaller copy is quicker to try a turn on). */
export async function turnedImage(image: Blob, turn: QuarterTurn, maxSide = Infinity): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const size = turnedSize({ width, height }, turn);
  const png = await toPng(size.width, size.height, (context) => {
    context.translate(size.width / 2, size.height / 2);
    context.rotate((turn * Math.PI) / 180);
    context.drawImage(bitmap, -width / 2, -height / 2, width, height);
  });
  bitmap.close();
  return png;
}
