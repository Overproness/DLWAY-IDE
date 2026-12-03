// Linear and rank filters: box, Gaussian and median blur, Sobel / Scharr / Laplacian gradients, and unsharp masking.
// Borders follow OpenCV: reflect-101 for the linear filters, replicate for the median.

import { borderIndex, type Border, type FloatRaster, type Raster, assertGray } from "./image";

/** Convolves with a row kernel then a column kernel (a correlation, as OpenCV's filter2D and Sobel are). */
export function convolveSeparable(src: ArrayLike<number>, width: number, height: number, kx: readonly number[], ky: readonly number[], border: Border = "reflect101"): Float32Array {
  const ax = kx.length >> 1;
  const ay = ky.length >> 1;
  const xIndex = Array.from({ length: kx.length }, (_, k) => Int32Array.from({ length: width }, (_, x) => borderIndex(x + k - ax, width, border)));
  const tmp = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let k = 0; k < kx.length; k++) s += kx[k] * src[row + xIndex[k][x]];
      tmp[row + x] = s;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const rows = Array.from({ length: ky.length }, (_, k) => borderIndex(y + k - ay, height, border) * width);
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let k = 0; k < ky.length; k++) s += ky[k] * tmp[rows[k] + x];
      out[y * width + x] = s;
    }
  }
  return out;
}

/** Convolves with a full 2-D kernel (rows × cols, row-major). */
export function convolve2d(src: ArrayLike<number>, width: number, height: number, kernel: readonly number[], rows: number, cols: number, border: Border = "reflect101"): Float32Array {
  const ax = cols >> 1;
  const ay = rows >> 1;
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let ky = 0; ky < rows; ky++) {
        const yy = borderIndex(y + ky - ay, height, border);
        for (let kx = 0; kx < cols; kx++) s += kernel[ky * cols + kx] * src[yy * width + borderIndex(x + kx - ax, width, border)];
      }
      out[y * width + x] = s;
    }
  }
  return out;
}

const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function toBytes(values: Float32Array, width: number, height: number): Raster {
  const out = new Uint8ClampedArray(values.length);
  for (let i = 0; i < out.length; i++) out[i] = clampByte(values[i]);
  return { width, height, channels: 1, data: out };
}

/** The 1-D Gaussian kernel OpenCV uses (cv2.getGaussianKernel): small fixed tables for sizes up to 7 when sigma is not given. */
export function gaussianKernel(size: number, sigma = 0): number[] {
  if (!Number.isInteger(size) || size < 1 || size % 2 === 0) throw new Error("The blur size must be an odd number, 1 or more.");
  const fixed: Record<number, number[]> = {
    1: [1],
    3: [0.25, 0.5, 0.25],
    5: [0.0625, 0.25, 0.375, 0.25, 0.0625],
    7: [0.03125, 0.109375, 0.21875, 0.28125, 0.21875, 0.109375, 0.03125],
  };
  if (sigma <= 0 && fixed[size]) return fixed[size];
  const s = sigma > 0 ? sigma : 0.3 * ((size - 1) * 0.5 - 1) + 0.8;
  const c = (size - 1) / 2;
  const k = Array.from({ length: size }, (_, i) => Math.exp(-((i - c) ** 2) / (2 * s * s)));
  const sum = k.reduce((a, b) => a + b, 0);
  return k.map((v) => v / sum);
}

function perChannel(image: Raster, apply: (grayPlane: Raster) => Raster): Raster {
  if (image.channels === 1) return apply(image);
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let c = 0; c < 3; c++) {
    const plane = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) plane[i] = image.data[i * 4 + c];
    const result = apply({ width: image.width, height: image.height, channels: 1, data: plane });
    for (let i = 0; i < n; i++) out[i * 4 + c] = result.data[i];
  }
  for (let i = 0; i < n; i++) out[i * 4 + 3] = image.data[i * 4 + 3];
  return { width: image.width, height: image.height, channels: 4, data: out };
}

/** Mean of a size × size neighbourhood (cv2.blur). */
export function boxBlur(image: Raster, size: number, border: Border = "reflect101"): Raster {
  if (!Number.isInteger(size) || size < 1 || size % 2 === 0) throw new Error("The blur size must be an odd number, 1 or more.");
  const k = new Array<number>(size).fill(1 / size);
  return perChannel(image, (p) => toBytes(convolveSeparable(p.data, p.width, p.height, k, k, border), p.width, p.height));
}

/** Gaussian blur (cv2.GaussianBlur). A sigma of 0 is worked out from the size, as OpenCV does. */
export function gaussianBlur(image: Raster, size: number, sigma = 0, border: Border = "reflect101"): Raster {
  const k = gaussianKernel(size, sigma);
  return perChannel(image, (p) => toBytes(convolveSeparable(p.data, p.width, p.height, k, k, border), p.width, p.height));
}

/** Median of a size × size neighbourhood, edges repeated (cv2.medianBlur). Good against salt-and-pepper noise. */
export function medianBlur(image: Raster, size: number): Raster {
  if (!Number.isInteger(size) || size < 3 || size % 2 === 0) throw new Error("The median size must be an odd number, 3 or more.");
  const half = size >> 1;
  return perChannel(image, (p) => {
    const out = new Uint8ClampedArray(p.data.length);
    const window = new Uint8Array(size * size);
    for (let y = 0; y < p.height; y++) {
      for (let x = 0; x < p.width; x++) {
        let n = 0;
        for (let dy = -half; dy <= half; dy++) {
          const row = borderIndex(y + dy, p.height, "replicate") * p.width;
          for (let dx = -half; dx <= half; dx++) window[n++] = p.data[row + borderIndex(x + dx, p.width, "replicate")];
        }
        window.sort();
        out[y * p.width + x] = window[n >> 1];
      }
    }
    return { width: p.width, height: p.height, channels: 1, data: out };
  });
}

const SMOOTH: Record<number, number[]> = { 3: [1, 2, 1], 5: [1, 4, 6, 4, 1] };
const DERIV: Record<number, number[]> = { 3: [-1, 0, 1], 5: [-1, -2, 0, 2, 1] };

/** The first derivative in x or y, unnormalised (cv2.Sobel, ksize 3 or 5), as real numbers. */
export function sobel(image: Raster, direction: "x" | "y", ksize: 3 | 5 = 3, border: Border = "reflect101"): FloatRaster {
  assertGray(image, "Sobel");
  if (!DERIV[ksize]) throw new Error("Sobel works with a kernel size of 3 or 5.");
  const [kx, ky] = direction === "x" ? [DERIV[ksize], SMOOTH[ksize]] : [SMOOTH[ksize], DERIV[ksize]];
  return { width: image.width, height: image.height, data: convolveSeparable(image.data, image.width, image.height, kx, ky, border) };
}

/** Scharr's more accurate 3 × 3 derivative (cv2.Scharr). */
export function scharr(image: Raster, direction: "x" | "y", border: Border = "reflect101"): FloatRaster {
  assertGray(image, "Scharr");
  const [kx, ky] = direction === "x" ? [[-1, 0, 1], [3, 10, 3]] : [[3, 10, 3], [-1, 0, 1]];
  return { width: image.width, height: image.height, data: convolveSeparable(image.data, image.width, image.height, kx, ky, border) };
}

/** The Laplacian with the 4-neighbour kernel (cv2.Laplacian, ksize 1): large where brightness changes in any direction. */
export function laplacian(image: Raster, border: Border = "reflect101"): FloatRaster {
  assertGray(image, "Laplacian");
  return { width: image.width, height: image.height, data: convolve2d(image.data, image.width, image.height, [0, 1, 0, 1, -4, 1, 0, 1, 0], 3, 3, border) };
}

/** sqrt(dx² + dy²) of two gradient pictures. */
export function gradientMagnitude(dx: FloatRaster, dy: FloatRaster): FloatRaster {
  const out = new Float32Array(dx.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(dx.data[i], dy.data[i]);
  return { width: dx.width, height: dx.height, data: out };
}

/** The largest value to divide by so a gradient picture fills 0…255. */
export function autoScale(image: FloatRaster): number {
  let max = 0;
  for (let i = 0; i < image.data.length; i++) max = Math.max(max, Math.abs(image.data[i]));
  return max === 0 ? 1 : 255 / max;
}

/** Sharpens by adding back the difference from a blurred copy: out = (1 + amount)·image − amount·blurred. */
export function unsharpMask(image: Raster, size: number, sigma: number, amount: number): Raster {
  const blurred = gaussianBlur(image, size, sigma);
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = image.channels === 4 && i % 4 === 3 ? image.data[i] : clampByte((1 + amount) * image.data[i] - amount * blurred.data[i]);
  }
  return { ...image, data: out };
}

/** Rounds to the nearest whole number, ties to the even one: what cv::cvRound does. */
const rint = (v: number): number => {
  const f = Math.floor(v);
  const d = v - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
};

/**
 * Smooths flat areas and keeps edges (cv2.bilateralFilter). Each pixel becomes the average of its neighbours, weighted by how near they are
 * and by how close their brightness is to its own, so a neighbour across an edge counts for almost nothing. A colour picture uses the
 * three channels together, as OpenCV does, and keeps its alpha. `diameter` is the neighbourhood's width (0 takes it from sigmaSpace).
 * Single-precision sums in OpenCV's order, so a result is within one level of cv2's.
 */
export function bilateralFilter(image: Raster, diameter: number, sigmaColor: number, sigmaSpace: number): Raster {
  if (!Number.isInteger(diameter) || diameter < 0) throw new Error("The bilateral diameter must be a whole number, 0 or more.");
  const sColor = sigmaColor <= 0 ? 1 : sigmaColor;
  const sSpace = sigmaSpace <= 0 ? 1 : sigmaSpace;
  const colorCoeff = -0.5 / (sColor * sColor);
  const spaceCoeff = -0.5 / (sSpace * sSpace);
  const radius = Math.max(diameter <= 0 ? rint(sSpace * 1.5) : diameter >> 1, 1);
  const cn = image.channels === 1 ? 1 : 3;
  const stride = image.channels;
  const colorWeight = new Float32Array(256 * cn);
  for (let i = 0; i < colorWeight.length; i++) colorWeight[i] = Math.exp(i * i * colorCoeff);
  const spaceWeight: number[] = [];
  const offsetY: number[] = [];
  const offsetX: number[] = [];
  for (let i = -radius; i <= radius; i++) {
    for (let j = -radius; j <= radius; j++) {
      const r = Math.sqrt(i * i + j * j);
      if (r > radius) continue;
      spaceWeight.push(Math.fround(Math.exp(r * r * spaceCoeff)));
      offsetY.push(i);
      offsetX.push(j);
    }
  }
  // The picture with its edges mirrored (reflect-101) so every neighbour exists.
  const w = image.width;
  const h = image.height;
  const pw = w + 2 * radius;
  const padded = new Uint8Array(pw * (h + 2 * radius) * stride);
  for (let y = -radius; y < h + radius; y++) {
    const sy = borderIndex(y, h, "reflect101");
    for (let x = -radius; x < w + radius; x++) {
      const sx = borderIndex(x, w, "reflect101");
      const to = ((y + radius) * pw + (x + radius)) * stride;
      const from = (sy * w + sx) * stride;
      for (let c = 0; c < stride; c++) padded[to + c] = image.data[from + c];
    }
  }
  const delta = offsetY.map((dy, k) => (dy * pw + offsetX[k]) * stride);
  const out = new Uint8ClampedArray(image.data.length);
  const f = Math.fround;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = ((y + radius) * pw + (x + radius)) * stride;
      if (cn === 1) {
        const v0 = padded[at];
        let sum = 0;
        let wsum = 0;
        for (let k = 0; k < delta.length; k++) {
          const v = padded[at + delta[k]];
          const wt = f(spaceWeight[k] * colorWeight[Math.abs(v - v0)]);
          sum = f(sum + f(v * wt));
          wsum = f(wsum + wt);
        }
        out[y * w + x] = rint(f(sum / wsum));
      } else {
        const r0 = padded[at];
        const g0 = padded[at + 1];
        const b0 = padded[at + 2];
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let wsum = 0;
        for (let k = 0; k < delta.length; k++) {
          const p = at + delta[k];
          const r = padded[p];
          const g = padded[p + 1];
          const b = padded[p + 2];
          const wt = f(spaceWeight[k] * colorWeight[Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0)]);
          sr = f(sr + f(r * wt));
          sg = f(sg + f(g * wt));
          sb = f(sb + f(b * wt));
          wsum = f(wsum + wt);
        }
        const inv = f(1 / wsum);
        const o = (y * w + x) * 4;
        out[o] = rint(f(sr * inv));
        out[o + 1] = rint(f(sg * inv));
        out[o + 2] = rint(f(sb * inv));
        out[o + 3] = image.data[o + 3];
      }
    }
  }
  return { ...image, data: out };
}
