// Texture and shape descriptors: local binary patterns (skimage.feature.local_binary_pattern) and histograms of oriented gradients (skimage.feature.hog). Both are the classic numbers a
// classical model (a forest, a logistic regression) can learn pictures from without a neural network. They follow skimage's own arithmetic, so the numbers equal what a student gets from
// the Python library on the same picture.

import { assertGray, type Raster } from "./image";

export type LbpMethod = "default" | "ror" | "uniform";

/** A grey picture scaled to `width` × `height` by bilinear interpolation (pixel centres aligned, as cv2.resize does), so pictures of any size give a descriptor of one length. */
export function resizeBilinear(image: Raster, width: number, height: number): Raster {
  assertGray(image, "Resize");
  if (width === image.width && height === image.height) return image;
  const out = new Uint8ClampedArray(width * height);
  const sx = image.width / width;
  const sy = image.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), image.height - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, image.height - 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(Math.max((x + 0.5) * sx - 0.5, 0), image.width - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, image.width - 1);
      const wx = fx - x0;
      const top = image.data[y0 * image.width + x0] * (1 - wx) + image.data[y0 * image.width + x1] * wx;
      const bottom = image.data[y1 * image.width + x0] * (1 - wx) + image.data[y1 * image.width + x1] * wx;
      out[y * width + x] = top * (1 - wy) + bottom * wy;
    }
  }
  return { width, height, channels: 1, data: out };
}

/** Local binary pattern of every pixel (skimage.feature.local_binary_pattern). Each of `points` neighbours on a circle of `radius` is compared with the centre: brighter or equal is 1, darker is 0. */
export function localBinaryPattern(image: Raster, points = 8, radius = 1, method: LbpMethod = "uniform"): Float32Array {
  assertGray(image, "Local binary pattern");
  if (!Number.isInteger(points) || points < 2 || points > 16) throw new Error("The number of neighbours must be a whole number from 2 to 16.");
  if (!(radius > 0) || radius > 8) throw new Error("The radius must be above 0 and at most 8.");
  const { width, height, data } = image;
  // Where each neighbour lies, rounded to 5 decimals as skimage does.
  const rows: number[] = [];
  const cols: number[] = [];
  for (let i = 0; i < points; i++) {
    rows.push(Number((-radius * Math.sin((2 * Math.PI * i) / points)).toFixed(5)));
    cols.push(Number((radius * Math.cos((2 * Math.PI * i) / points)).toFixed(5)));
  }
  // Outside the picture counts as 0 (skimage's constant border).
  const at = (r: number, c: number): number => (r < 0 || c < 0 || r >= height || c >= width ? 0 : data[r * width + c]);
  const out = new Float32Array(width * height);
  const signed = new Uint8Array(points);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const centre = data[r * width + c];
      for (let i = 0; i < points; i++) {
        const rr = r + rows[i];
        const cc = c + cols[i];
        const r0 = Math.floor(rr);
        const c0 = Math.floor(cc);
        const dr = rr - r0;
        const dc = cc - c0;
        const top = (1 - dc) * at(r0, c0) + dc * at(r0, c0 + 1);
        const bottom = (1 - dc) * at(r0 + 1, c0) + dc * at(r0 + 1, c0 + 1);
        const value = (1 - dr) * top + dr * bottom;
        signed[i] = value - centre >= 0 ? 1 : 0;
      }
      let code = 0;
      if (method === "uniform") {
        let changes = 0;
        for (let i = 0; i < points - 1; i++) changes += signed[i] !== signed[i + 1] ? 1 : 0;
        if (changes <= 2) for (let i = 0; i < points; i++) code += signed[i];
        else code = points + 1;
      } else {
        for (let i = 0; i < points; i++) code += signed[i] * 2 ** i;
        if (method === "ror") {
          let rotated = code;
          let best = code;
          for (let i = 1; i < points; i++) {
            rotated = (rotated >> 1) | ((rotated & 1) << (points - 1));
            if (rotated < best) best = rotated;
          }
          code = best;
        }
      }
      out[r * width + c] = code;
    }
  }
  return out;
}

/** How many different values a pattern can take: 2^points, or points + 2 for the uniform ones. */
export function lbpBins(points: number, method: LbpMethod): number {
  return method === "uniform" ? points + 2 : 2 ** points;
}

/** The share of pixels with each pattern, summing to 1: the texture descriptor of a picture. */
export function lbpHistogram(image: Raster, points = 8, radius = 1, method: LbpMethod = "uniform"): number[] {
  const codes = localBinaryPattern(image, points, radius, method);
  const bins = new Array<number>(lbpBins(points, method)).fill(0);
  for (let i = 0; i < codes.length; i++) bins[codes[i]]++;
  return bins.map((n) => n / codes.length);
}

/** The pattern codes as a picture: the code's share of the range, so patterns can be seen. */
export function lbpPicture(image: Raster, points = 8, radius = 1, method: LbpMethod = "uniform"): Raster {
  const codes = localBinaryPattern(image, points, radius, method);
  const top = lbpBins(points, method) - 1;
  const out = new Uint8ClampedArray(codes.length);
  for (let i = 0; i < out.length; i++) out[i] = (codes[i] / top) * 255;
  return { width: image.width, height: image.height, channels: 1, data: out };
}

export interface HogOptions {
  orientations?: number;
  /** Pixels on a side of a cell. */
  cell?: number;
  /** Cells on a side of a block. */
  block?: number;
}

/** How many numbers a picture of this size gives, or why it gives none. */
export function hogLength(width: number, height: number, options: HogOptions = {}): number {
  const { orientations = 9, cell = 8, block = 2 } = options;
  const cellsX = Math.floor(width / cell);
  const cellsY = Math.floor(height / cell);
  if (cellsX < block || cellsY < block) return 0;
  return (cellsX - block + 1) * (cellsY - block + 1) * block * block * orientations;
}

/**
 * Histogram of oriented gradients (skimage.feature.hog with block_norm "L2-Hys"): gradients by central differences, each cell's histogram of their directions (0 to 180°, weighted by strength),
 * every block of cells normalised by its own length, the strongest bins cut to 0.2 and normalised again. Returns the descriptor in skimage's order.
 */
export function hog(image: Raster, options: HogOptions = {}): Float64Array {
  assertGray(image, "HOG");
  const { orientations = 9, cell = 8, block = 2 } = options;
  if (!Number.isInteger(orientations) || orientations < 2 || orientations > 32) throw new Error("Use from 2 to 32 orientations.");
  if (!Number.isInteger(cell) || cell < 2) throw new Error("A cell must be at least 2 pixels on a side.");
  if (!Number.isInteger(block) || block < 1) throw new Error("A block must be at least 1 cell on a side.");
  const { width, height, data } = image;
  const cellsX = Math.floor(width / cell);
  const cellsY = Math.floor(height / cell);
  if (cellsX < block || cellsY < block) throw new Error(`The picture holds ${cellsX} × ${cellsY} cells of ${cell} pixels, fewer than a block of ${block} × ${block}. Use a bigger picture or smaller cells.`);
  const magnitude = new Float64Array(width * height);
  const angle = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = x > 0 && x < width - 1 ? data[y * width + x + 1] - data[y * width + x - 1] : 0;
      const gy = y > 0 && y < height - 1 ? data[(y + 1) * width + x] - data[(y - 1) * width + x] : 0;
      magnitude[y * width + x] = Math.hypot(gx, gy);
      // Direction folded into 0–180° (a dark-to-light edge and a light-to-dark one are the same edge).
      let degrees = (Math.atan2(gy, gx) * 180) / Math.PI;
      degrees %= 180;
      if (degrees < 0) degrees += 180;
      angle[y * width + x] = degrees;
    }
  }
  // Each cell's histogram: the mean strength of its pixels whose direction falls in the bin.
  const hist = new Float64Array(cellsY * cellsX * orientations);
  const binWidth = 180 / orientations;
  for (let cy = 0; cy < cellsY; cy++) {
    for (let cx = 0; cx < cellsX; cx++) {
      for (let y = cy * cell; y < (cy + 1) * cell; y++) {
        for (let x = cx * cell; x < (cx + 1) * cell; x++) {
          const bin = Math.min(orientations - 1, Math.floor(angle[y * width + x] / binWidth));
          hist[(cy * cellsX + cx) * orientations + bin] += magnitude[y * width + x];
        }
      }
      for (let o = 0; o < orientations; o++) hist[(cy * cellsX + cx) * orientations + o] /= cell * cell;
    }
  }
  const blocksX = cellsX - block + 1;
  const blocksY = cellsY - block + 1;
  const eps = 1e-5;
  const out = new Float64Array(blocksY * blocksX * block * block * orientations);
  const piece = new Float64Array(block * block * orientations);
  let at = 0;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let n = 0;
      for (let y = 0; y < block; y++) for (let x = 0; x < block; x++) for (let o = 0; o < orientations; o++) piece[n++] = hist[((by + y) * cellsX + (bx + x)) * orientations + o];
      let sum = 0;
      for (let i = 0; i < piece.length; i++) sum += piece[i] * piece[i];
      const first = Math.sqrt(sum + eps * eps);
      let clipped = 0;
      for (let i = 0; i < piece.length; i++) {
        piece[i] = Math.min(piece[i] / first, 0.2);
        clipped += piece[i] * piece[i];
      }
      const second = Math.sqrt(clipped + eps * eps);
      for (let i = 0; i < piece.length; i++) out[at++] = piece[i] / second;
    }
  }
  return out;
}
