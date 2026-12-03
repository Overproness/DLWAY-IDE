import { parse as parseExifTags } from "exifr";

export interface ImageMeta {
  width: number;
  height: number;
  exif?: Record<string, unknown>;
}

/** Reads pixel dimensions for any format the browser can natively decode (PNG/JPEG/WebP/GIF/BMP/AVIF). */
export async function readImageDimensions(file: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  bitmap.close();
  return { width, height };
}

export async function readExif(file: Blob): Promise<Record<string, unknown> | null> {
  try {
    const tags = await parseExifTags(file);
    return tags ?? null;
  } catch {
    return null;
  }
}

export async function readImageMeta(file: Blob, decodeDimensions = true): Promise<ImageMeta> {
  const [dims, exif] = await Promise.all([
    decodeDimensions ? readImageDimensions(file).catch(() => ({ width: 0, height: 0 })) : Promise.resolve({ width: 0, height: 0 }),
    readExif(file),
  ]);
  return { width: dims.width, height: dims.height, exif: exif ?? undefined };
}
