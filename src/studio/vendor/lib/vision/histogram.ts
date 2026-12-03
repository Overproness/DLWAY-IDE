// Histograms and contrast: counts per brightness, histogram equalisation (cv2.equalizeHist, with OpenCV's lookup table), and
// simple brightness / contrast / gamma changes.

import { assertGray, borderIndex, type Raster } from "./image";

export function histogram(image: Raster): Float64Array {
  assertGray(image, "Histogram");
  const counts = new Float64Array(256);
  for (let i = 0; i < image.data.length; i++) counts[image.data[i]]++;
  return counts;
}

/** Spreads the brightness values so the histogram is as flat as it can be. A picture of one brightness is returned unchanged. */
export function equalizeHistogram(image: Raster): Raster {
  assertGray(image, "Equalize");
  const hist = histogram(image);
  const total = image.data.length;
  let first = 0;
  while (first < 256 && hist[first] === 0) first++;
  if (first === 256 || hist[first] === total) return image;
  const scale = 255 / (total - hist[first]);
  const lut = new Uint8ClampedArray(256);
  let sum = 0;
  for (let i = first + 1; i < 256; i++) {
    sum += hist[i];
    // Math.fround: OpenCV multiplies in single precision, and ties go to the even integer.
    lut[i] = Math.fround(sum * Math.fround(scale));
  }
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) out[i] = lut[image.data[i]];
  return { ...image, data: out };
}

/** out = alpha · in + beta, saturated (cv2.convertScaleAbs without the absolute value). The alpha channel is left alone. */
export function brightnessContrast(image: Raster, alpha: number, beta: number): Raster {
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) out[i] = image.channels === 4 && i % 4 === 3 ? image.data[i] : alpha * image.data[i] + beta;
  return { ...image, data: out };
}

/** Gamma correction: out = 255 · (in / 255)^(1 / gamma). Above 1 brightens the shadows. */
export function gamma(image: Raster, value: number): Raster {
  if (!(value > 0)) throw new Error("Gamma must be above 0.");
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = 255 * (i / 255) ** (1 / value);
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) out[i] = image.channels === 4 && i % 4 === 3 ? image.data[i] : lut[image.data[i]];
  return { ...image, data: out };
}

export function invert(image: Raster): Raster {
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) out[i] = image.channels === 4 && i % 4 === 3 ? image.data[i] : 255 - image.data[i];
  return { ...image, data: out };
}

/** Rounds to the nearest whole number, ties to the even one (cv::saturate_cast to a byte, from a float). */
const toByte = (v: number): number => {
  const f = Math.floor(v);
  const d = v - f;
  const r = d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  return r < 0 ? 0 : r > 255 ? 255 : r;
};

/**
 * Contrast-limited adaptive histogram equalisation (cv2.createCLAHE(clipLimit, (tiles, tiles))). The picture is cut into tiles, each is equalised
 * on its own with its tallest histogram bars cut down to `clipLimit` times the average and the cut-off pixels spread back evenly, and each pixel
 * is then mixed from the four nearest tiles so no tile edges show. Brings out local detail without blowing up noise the way plain equalisation does.
 * Single-precision arithmetic in OpenCV's order, so a result is within one level of cv2's.
 */
export function clahe(image: Raster, clipLimit: number, tiles: number): Raster {
  assertGray(image, "CLAHE");
  if (!Number.isInteger(tiles) || tiles < 1) throw new Error("The number of tiles must be a whole number, 1 or more.");
  if (!(clipLimit > 0)) throw new Error("The clip limit must be above 0.");
  const f = Math.fround;
  const { width, height } = image;
  // A picture that does not divide into tiles gets its bottom and right edges mirrored out to a multiple, as OpenCV does. When only one side
  // divides, OpenCV still adds a whole row (or column) of tiles on that side, and so does this: the tiles' size, and so the result, depend on it.
  const divides = width % tiles === 0 && height % tiles === 0;
  const padW = divides ? width : width + (tiles - (width % tiles));
  const padH = divides ? height : height + (tiles - (height % tiles));
  const src = new Uint8Array(padW * padH);
  for (let y = 0; y < padH; y++) {
    const sy = borderIndex(y, height, "reflect101");
    for (let x = 0; x < padW; x++) src[y * padW + x] = image.data[sy * width + borderIndex(x, width, "reflect101")];
  }
  const tileW = padW / tiles;
  const tileH = padH / tiles;
  const tileTotal = tileW * tileH;
  const lutScale = f(255 / tileTotal);
  const limit = Math.max(Math.trunc((clipLimit * tileTotal) / 256), 1);
  const luts = new Uint8Array(tiles * tiles * 256);
  const hist = new Int32Array(256);
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      hist.fill(0);
      for (let y = ty * tileH; y < (ty + 1) * tileH; y++) for (let x = tx * tileW; x < (tx + 1) * tileW; x++) hist[src[y * padW + x]]++;
      let clipped = 0;
      for (let i = 0; i < 256; i++) {
        if (hist[i] > limit) {
          clipped += hist[i] - limit;
          hist[i] = limit;
        }
      }
      const batch = Math.trunc(clipped / 256);
      let residual = clipped - batch * 256;
      for (let i = 0; i < 256; i++) hist[i] += batch;
      if (residual !== 0) {
        const step = Math.max(Math.trunc(256 / residual), 1);
        for (let i = 0; i < 256 && residual > 0; i += step, residual--) hist[i]++;
      }
      let sum = 0;
      const base = (ty * tiles + tx) * 256;
      for (let i = 0; i < 256; i++) {
        sum += hist[i];
        luts[base + i] = toByte(f(sum * lutScale));
      }
    }
  }
  const invW = f(1 / tileW);
  const invH = f(1 / tileH);
  const x1 = new Int32Array(width);
  const x2 = new Int32Array(width);
  const xa = new Float32Array(width);
  const xa1 = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const txf = f(f(x * invW) - 0.5);
    const t1 = Math.floor(txf);
    xa[x] = f(txf - t1);
    xa1[x] = f(1 - xa[x]);
    x1[x] = Math.max(t1, 0) * 256;
    x2[x] = Math.min(t1 + 1, tiles - 1) * 256;
  }
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const tyf = f(f(y * invH) - 0.5);
    const t1 = Math.floor(tyf);
    const ya = f(tyf - t1);
    const ya1 = f(1 - ya);
    const rowA = Math.max(t1, 0) * tiles * 256;
    const rowB = Math.min(t1 + 1, tiles - 1) * tiles * 256;
    for (let x = 0; x < width; x++) {
      const v = image.data[y * width + x];
      const a = f(f(luts[rowA + x1[x] + v] * xa1[x]) + f(luts[rowA + x2[x] + v] * xa[x]));
      const b = f(f(luts[rowB + x1[x] + v] * xa1[x]) + f(luts[rowB + x2[x] + v] * xa[x]));
      out[y * width + x] = toByte(f(f(a * ya1) + f(b * ya)));
    }
  }
  return { ...image, data: out };
}
