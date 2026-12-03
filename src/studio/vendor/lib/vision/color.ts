// Colour: RGB to HSV with OpenCV's 8-bit convention (hue 0–179, saturation and value 0–255, its fixed-point tables), and the
// colour mask cv2.inRange.

import { type Raster } from "./image";

const HSV_SHIFT = 12;
const HRANGE = 180;

const sdiv = new Int32Array(256);
const hdiv = new Int32Array(256);
for (let i = 1; i < 256; i++) {
  sdiv[i] = Math.round((255 << HSV_SHIFT) / i);
  hdiv[i] = Math.round((HRANGE << HSV_SHIFT) / (6 * i));
}

/** The picture in HSV, stored in the same four-channel layout: H, S, V, then alpha. */
export function rgbToHsv(image: Raster): Raster {
  if (image.channels !== 4) throw new Error("Colour conversion needs a colour picture.");
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n * 4);
  const round = 1 << (HSV_SHIFT - 1);
  for (let i = 0; i < n; i++) {
    const r = image.data[i * 4], g = image.data[i * 4 + 1], b = image.data[i * 4 + 2];
    const v = Math.max(r, g, b);
    const diff = v - Math.min(r, g, b);
    const s = (diff * sdiv[v] + round) >> HSV_SHIFT;
    let h: number;
    if (v === r) h = g - b;
    else if (v === g) h = b - r + 2 * diff;
    else h = r - g + 4 * diff;
    h = (h * hdiv[diff] + round) >> HSV_SHIFT;
    if (h < 0) h += HRANGE;
    out[i * 4] = h;
    out[i * 4 + 1] = s;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = image.data[i * 4 + 3];
  }
  return { ...image, data: out };
}

export interface ColorRange {
  /** Lower and upper hue (0–179), saturation and value (0–255), inclusive. */
  hue: [number, number];
  saturation: [number, number];
  value: [number, number];
}

/** A 0 / 255 mask of the pixels whose HSV value is inside the range (cv2.inRange on an HSV picture). A hue range with from > to wraps round red. */
export function colorMask(image: Raster, range: ColorRange): Raster {
  const hsv = rgbToHsv(image);
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n);
  const [h0, h1] = range.hue;
  for (let i = 0; i < n; i++) {
    const h = hsv.data[i * 4], s = hsv.data[i * 4 + 1], v = hsv.data[i * 4 + 2];
    const hueOk = h0 <= h1 ? h >= h0 && h <= h1 : h >= h0 || h <= h1;
    if (hueOk && s >= range.saturation[0] && s <= range.saturation[1] && v >= range.value[0] && v <= range.value[1]) out[i] = 255;
  }
  return { width: image.width, height: image.height, channels: 1, data: out };
}
