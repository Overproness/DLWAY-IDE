// Reading a picture cell into pixels and writing a processed picture back, for the computer-vision steps. A thin layer over
// imageIO.ts so the steps themselves are plain functions on lib/vision rasters (and a test can stand in for the browser).

import type { Raster } from "@/lib/vision/image";
import { decodeImagePixels, storeProcessedMedia } from "./imageIO";

/** The picture a cell refers to (a media reference or a data: URL), as pixels; null when it cannot be read. */
export async function readRaster(cell: string): Promise<Raster | null> {
  const decoded = await decodeImagePixels(cell);
  return decoded ? { width: decoded.width, height: decoded.height, channels: 4, data: decoded.data } : null;
}

/** Saves a picture as a PNG in the project's media store and returns the reference to put in the cell. */
export async function writeRaster(raster: Raster, keyPrefix: string): Promise<string> {
  if (typeof OffscreenCanvas === "undefined") throw new Error("This browser cannot encode pictures here.");
  const rgba = new Uint8ClampedArray(raster.width * raster.height * 4);
  if (raster.channels === 4) rgba.set(raster.data);
  else {
    for (let i = 0; i < raster.data.length; i++) {
      const v = raster.data[i];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
  }
  const canvas = new OffscreenCanvas(raster.width, raster.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw pictures here.");
  ctx.putImageData(new ImageData(rgba, raster.width, raster.height), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return storeProcessedMedia(blob, keyPrefix);
}

// Tests (and anything else without a canvas) can supply their own reading and writing: the transforms are registered once, before
// a test can replace a module, so the replacement is made here instead.
export interface VisionIO {
  read(cell: string): Promise<Raster | null>;
  write(raster: Raster, keyPrefix: string): Promise<string>;
}

let override: VisionIO | null = null;

export function setVisionIO(io: VisionIO | null): void {
  override = io;
}

export const readPicture = (cell: string): Promise<Raster | null> => (override ? override.read(cell) : readRaster(cell));
export const writePicture = (raster: Raster, keyPrefix: string): Promise<string> => (override ? override.write(raster, keyPrefix) : writeRaster(raster, keyPrefix));
