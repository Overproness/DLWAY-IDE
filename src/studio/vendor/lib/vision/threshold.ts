// Thresholds: fixed (cv2.threshold with binary, inverse, truncate and to-zero), Otsu's automatic value, and the adaptive
// threshold that compares each pixel with its own neighbourhood (cv2.adaptiveThreshold).

import { assertGray, type Raster } from "./image";
import { boxBlur, gaussianBlur } from "./filter";

export type ThresholdMode = "binary" | "binary_inv" | "trunc" | "tozero" | "tozero_inv";

export function threshold(image: Raster, value: number, mode: ThresholdMode = "binary", maxValue = 255): Raster {
  assertGray(image, "Threshold");
  const out = new Uint8ClampedArray(image.data.length);
  const t = Math.floor(value);
  for (let i = 0; i < out.length; i++) {
    const v = image.data[i];
    switch (mode) {
      case "binary": out[i] = v > t ? maxValue : 0; break;
      case "binary_inv": out[i] = v > t ? 0 : maxValue; break;
      case "trunc": out[i] = v > t ? t : v; break;
      case "tozero": out[i] = v > t ? v : 0; break;
      case "tozero_inv": out[i] = v > t ? 0 : v; break;
    }
  }
  return { width: image.width, height: image.height, channels: 1, data: out };
}

/** The threshold that best separates the histogram into two classes (largest between-class variance), as OpenCV's THRESH_OTSU finds it. */
export function otsuThreshold(image: Raster): number {
  assertGray(image, "Otsu");
  const hist = new Float64Array(256);
  for (let i = 0; i < image.data.length; i++) hist[image.data[i]]++;
  const total = image.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let threshold = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

export type AdaptiveMethod = "mean" | "gaussian";

/** Each pixel against the mean (or Gaussian-weighted mean) of its blockSize × blockSize neighbourhood minus `c`. blockSize is odd and 3 or more. */
export function adaptiveThreshold(image: Raster, method: AdaptiveMethod, blockSize: number, c: number, invert = false, maxValue = 255): Raster {
  assertGray(image, "Adaptive threshold");
  if (!Number.isInteger(blockSize) || blockSize < 3 || blockSize % 2 === 0) throw new Error("The block size must be an odd number, 3 or more.");
  const mean = method === "mean" ? boxBlur(image, blockSize, "replicate") : gaussianBlur(image, blockSize, 0, "replicate");
  // OpenCV rounds the offset towards the side that keeps the comparison strict.
  const delta = invert ? Math.floor(c) : Math.ceil(c);
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) {
    const above = image.data[i] - mean.data[i] > -delta;
    out[i] = (invert ? !above : above) ? maxValue : 0;
  }
  return { width: image.width, height: image.height, channels: 1, data: out };
}
