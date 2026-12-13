// Shared pixel decode/encode/storage helpers for the imaging transforms in this directory.
// Not a Transform itself — just the plumbing that connects a manifest dataset's "media_ref"
// (or a literal data: URL) column to real pixel data, since nothing else in the app produces
// data-URL columns today (see imageResize.ts's original "data URL strings" label — that column
// shape was declared but never actually populated by any ingestion path until this).

import { resolveMediaRef } from "@/lib/dataHub/mediaStore";
import { storeBlob } from "@/lib/dataHub/storage";

function canDecodeImages(): boolean {
  // Guards the same way the original stubs did ("In browser/worker: uses OffscreenCanvas; in
  // Node/test: skip and return placeholder") — createImageBitmap/OffscreenCanvas are available
  // on both window and Worker global scopes, but not under Node (this repo's vitest environment).
  return typeof createImageBitmap !== "undefined" && typeof OffscreenCanvas !== "undefined";
}

async function resolveImageBlob(ref: string): Promise<Blob | null> {
  if (ref.startsWith("data:")) {
    try {
      const res = await fetch(ref);
      return await res.blob();
    } catch {
      return null;
    }
  }
  return resolveMediaRef(ref);
}

export interface DecodedImagePixels {
  width: number;
  height: number;
  /** RGBA, row-major, 4 bytes/pixel — the same layout Canvas ImageData uses. */
  data: Uint8ClampedArray;
}

/** The column a step's "column" setting names: a text, or a list of one (what a column picker keeps). */
export function columnNameOf(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : typeof value === "string" ? value : "";
}

/** Decodes a media_ref/data-URL cell into raw RGBA pixels. */
export async function decodeImagePixels(ref: string): Promise<DecodedImagePixels | null> {
  if (!canDecodeImages()) return null;
  const blob = await resolveImageBlob(ref);
  if (!blob) return null;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, data: imageData.data };
  } catch {
    return null;
  }
}

/** Decodes a media_ref/data-URL cell into an ImageBitmap — for transforms that draw via canvas
 *  (flip/rotate/crop) rather than reading raw pixels directly. */
export async function decodeImageBitmap(ref: string): Promise<ImageBitmap | null> {
  if (!canDecodeImages()) return null;
  const blob = await resolveImageBlob(ref);
  if (!blob) return null;
  try {
    return await createImageBitmap(blob);
  } catch {
    return null;
  }
}

/** Stores a processed blob (image or .npy tensor) to OPFS and returns its new media_ref key. */
export async function storeProcessedMedia(blob: Blob, keyPrefix: string): Promise<string> {
  const key = `${keyPrefix}-${crypto.randomUUID()}`;
  await storeBlob(key, blob);
  return key;
}

/** Small seeded PRNG (mulberry32) so a fixed randomSeed reproduces the same augmentations across
 *  runs, matching imageAugment's paramsSchema-declared "Random seed" field. */
export function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return function next(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
