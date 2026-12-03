// Canny edge detection, written step for step as OpenCV does it (cv2.Canny with a 3 × 3 aperture): Sobel gradients with the edge
// pixel repeated, magnitude as |dx| + |dy| (or the true length with `l2`), non-maximum suppression along the gradient's direction using
// OpenCV's integer slopes for 22.5° and 67.5°, then hysteresis: a weak edge survives only if it touches a strong one.

import { assertGray, borderIndex, type Raster } from "./image";

export interface CannyOptions {
  /** Edges weaker than this are dropped. */
  low: number;
  /** Edges stronger than this are certain; weaker ones are kept only when connected to one. */
  high: number;
  /** Measure the gradient as sqrt(dx² + dy²) instead of |dx| + |dy|. A little slower and rounder. */
  l2?: boolean;
}

const SHIFT = 15;
const TG22 = 13573; // tan(22.5°) · 2^15, rounded

/** 3 × 3 Sobel in integers, the edge pixel repeated at the border. */
function sobelInt(data: Uint8ClampedArray, width: number, height: number): { dx: Int32Array; dy: Int32Array } {
  const dx = new Int32Array(width * height);
  const dy = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    const up = borderIndex(y - 1, height, "replicate") * width;
    const mid = y * width;
    const down = borderIndex(y + 1, height, "replicate") * width;
    for (let x = 0; x < width; x++) {
      const l = borderIndex(x - 1, width, "replicate");
      const r = borderIndex(x + 1, width, "replicate");
      const a = data[up + l], b = data[up + x], c = data[up + r];
      const d = data[mid + l], f = data[mid + r];
      const g = data[down + l], h = data[down + x], i = data[down + r];
      dx[mid + x] = c + 2 * f + i - a - 2 * d - g;
      dy[mid + x] = g + 2 * h + i - a - 2 * b - c;
    }
  }
  return { dx, dy };
}

/** Edges as a 0 / 255 picture. */
export function canny(image: Raster, options: CannyOptions): Raster {
  assertGray(image, "Canny");
  const { width, height } = image;
  let low = options.low;
  let high = options.high;
  if (low > high) [low, high] = [high, low];
  if (options.l2) {
    low = Math.min(32767, low);
    high = Math.min(32767, high);
    if (low > 0) low *= low;
    if (high > 0) high *= high;
  }
  const lowI = Math.floor(low);
  const highI = Math.floor(high);

  const { dx, dy } = sobelInt(image.data, width, height);
  const mag = new Int32Array(width * height);
  for (let i = 0; i < mag.length; i++) mag[i] = options.l2 ? dx[i] * dx[i] + dy[i] * dy[i] : Math.abs(dx[i]) + Math.abs(dy[i]);
  // Outside the picture the magnitude is 0, so a border pixel can be a local maximum.
  const at = (y: number, x: number): number => (y < 0 || y >= height || x < 0 || x >= width ? 0 : mag[y * width + x]);

  // 0 = candidate (passed suppression, above low), 1 = not an edge, 2 = edge.
  const map = new Uint8Array(width * height).fill(1);
  const stack: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const m = mag[i];
      if (m <= lowI) continue;
      const xs = dx[i];
      const ys = dy[i];
      const ax = Math.abs(xs);
      const ay = Math.abs(ys) << SHIFT;
      const tg22x = ax * TG22;
      let keep = false;
      if (ay < tg22x) {
        keep = m > at(y, x - 1) && m >= at(y, x + 1);
      } else {
        const tg67x = tg22x + (ax << (SHIFT + 1));
        if (ay > tg67x) keep = m > at(y - 1, x) && m >= at(y + 1, x);
        else {
          const s = (xs ^ ys) < 0 ? -1 : 1;
          keep = m > at(y - 1, x - s) && m > at(y + 1, x + s);
        }
      }
      if (!keep) continue;
      if (m > highI) {
        map[i] = 2;
        stack.push(i);
      } else map[i] = 0;
    }
  }

  while (stack.length > 0) {
    const i = stack.pop()!;
    const y = (i / width) | 0;
    const x = i - y * width;
    for (let dyy = -1; dyy <= 1; dyy++) {
      for (let dxx = -1; dxx <= 1; dxx++) {
        const ny = y + dyy;
        const nx = x + dxx;
        if (ny < 0 || ny >= height || nx < 0 || nx >= width) continue;
        const j = ny * width + nx;
        if (map[j] === 0) {
          map[j] = 2;
          stack.push(j);
        }
      }
    }
  }

  const out = new Uint8ClampedArray(width * height);
  for (let i = 0; i < out.length; i++) if (map[i] === 2) out[i] = 255;
  return { width, height, channels: 1, data: out };
}

/** Thresholds OpenCV's own tutorials suggest when nothing else is known: 0.66 and 1.33 times the median brightness. */
export function autoCannyThresholds(image: Raster): { low: number; high: number } {
  assertGray(image, "Automatic thresholds");
  const counts = new Uint32Array(256);
  for (let i = 0; i < image.data.length; i++) counts[image.data[i]]++;
  let seen = 0;
  let median = 0;
  for (let v = 0; v < 256; v++) {
    seen += counts[v];
    if (seen * 2 >= image.data.length) {
      median = v;
      break;
    }
  }
  return { low: Math.max(0, Math.round(0.66 * median)), high: Math.min(255, Math.round(1.33 * median)) };
}
