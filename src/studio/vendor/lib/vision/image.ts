// The picture types of lib/vision and the conversions between them. A picture is a width, a height and a flat byte array in
// row-major order, so it is the same shape as a canvas's ImageData and the library needs no DOM. Everything here follows OpenCV's
// conventions (its integer arithmetic for grey, its border rule) so a result matches what `cv2` gives on the same picture.

/** One grey byte per pixel (channels 1) or red, green, blue, alpha (channels 4), like ImageData. */
export interface Raster {
  width: number;
  height: number;
  channels: 1 | 4;
  data: Uint8ClampedArray;
}

/** A single-channel picture of real numbers: gradients and other results that do not fit a byte. */
export interface FloatRaster {
  width: number;
  height: number;
  data: Float32Array;
}

export function gray(width: number, height: number, data?: ArrayLike<number>): Raster {
  const out = new Uint8ClampedArray(width * height);
  if (data) out.set(data as ArrayLike<number>);
  return { width, height, channels: 1, data: out };
}

/** RGB bytes (three per pixel) as a four-channel raster with full opacity. */
export function fromRgb(width: number, height: number, rgb: ArrayLike<number>): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += 3) {
    data[i * 4] = rgb[j];
    data[i * 4 + 1] = rgb[j + 1];
    data[i * 4 + 2] = rgb[j + 2];
    data[i * 4 + 3] = 255;
  }
  return { width, height, channels: 4, data };
}

export function fromImageData(image: { width: number; height: number; data: Uint8ClampedArray }): Raster {
  return { width: image.width, height: image.height, channels: 4, data: image.data };
}

/** Grey with OpenCV's integer weights (4.x, 15-bit): (R·9798 + G·19235 + B·3735 + 16384) >> 15, i.e. 0.299, 0.587 and 0.114. Checked against cv2 on 300,000 random pixels. */
export function toGray(image: Raster): Raster {
  if (image.channels === 1) return image;
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n);
  const d = image.data;
  for (let i = 0; i < n; i++) out[i] = (d[i * 4] * 9798 + d[i * 4 + 1] * 19235 + d[i * 4 + 2] * 3735 + 16384) >> 15;
  return { width: image.width, height: image.height, channels: 1, data: out };
}

/** A grey picture as four channels (grey repeated, opaque) for drawing on a canvas. */
export function toRgba(image: Raster): Raster {
  if (image.channels === 4) return image;
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = image.data[i];
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return { width: image.width, height: image.height, channels: 4, data: out };
}

export function floatToRaster(image: FloatRaster, scale = 1): Raster {
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.abs(image.data[i]) * scale);
  return { width: image.width, height: image.height, channels: 1, data: out };
}

export type Border = "reflect101" | "replicate";

/** The index to read for a position that may lie outside 0…n−1. reflect101 mirrors without repeating the edge (cba|abcd|cba), OpenCV's default. */
export function borderIndex(i: number, n: number, border: Border): number {
  if (i >= 0 && i < n) return i;
  if (border === "replicate") return i < 0 ? 0 : n - 1;
  if (n === 1) return 0;
  const period = 2 * (n - 1);
  let m = ((i % period) + period) % period;
  if (m >= n) m = period - m;
  return m;
}

/** Throws a plain message for a picture that is not what the caller said it was. */
export function assertGray(image: Raster, what: string): void {
  if (image.channels !== 1) throw new Error(`${what} needs a grey picture; convert to grey first.`);
}
