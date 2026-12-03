// The Hough transform for straight lines (cv2.HoughLines): every edge pixel votes for every line that could pass through it, written as a distance `rho` from the corner and an angle `theta`, and the
// lines with the most votes are the lines in the picture. Follows OpenCV's own accumulator and its choice of what counts as a peak, so the lines (and their order) equal cv2's on the same edge picture.

import { canny } from "./canny";
import { sobel } from "./filter";
import { assertGray, type Raster } from "./image";

export interface HoughLine {
  /** Distance of the line from the top-left corner, in pixels. */
  rho: number;
  /** Angle of the line's normal, in radians from 0 to π. */
  theta: number;
  /** Edge pixels that voted for it. */
  votes: number;
}

/** Rounds to the nearest whole number, ties to the even one (cv::cvRound). */
const rint = (v: number): number => {
  const f = Math.floor(v);
  const d = v - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
};

/**
 * The straight lines of an edge picture (non-zero pixels are edges). `rho` and `theta` are the steps of the search in pixels and radians; a line needs MORE than `threshold` votes. Returned strongest
 * first (equal votes in the order cv2 gives them), at most `maxLines`.
 */
export function houghLines(edges: Raster, rho = 1, theta = Math.PI / 180, threshold = 50, maxLines = Number.MAX_SAFE_INTEGER): HoughLine[] {
  assertGray(edges, "Hough lines");
  if (!(rho > 0) || !(theta > 0)) throw new Error("The steps of rho and theta must be above 0.");
  const { width, height, data } = edges;
  const f = Math.fround;
  const irho = f(1 / rho);
  const maxRho = width + height;
  const minRho = -maxRho;
  const numAngle = rint(Math.PI / theta);
  const numRho = rint((maxRho - minRho + 1) / rho);
  const cosTable = new Float32Array(numAngle);
  const sinTable = new Float32Array(numAngle);
  // OpenCV steps the angle in single precision (ang += (float)theta), so a table entry is not quite n·theta; the votes depend on it.
  let angle = 0;
  for (let n = 0; n < numAngle; n++) {
    cosTable[n] = Math.cos(angle) * irho;
    sinTable[n] = Math.sin(angle) * irho;
    angle = f(angle + f(theta));
  }
  const stride = numRho + 2;
  const accum = new Int32Array((numAngle + 2) * stride);
  const half = (numRho - 1) >> 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x] === 0) continue;
      for (let n = 0; n < numAngle; n++) {
        const r = rint(f(f(x * cosTable[n]) + f(y * sinTable[n]))) + half;
        accum[(n + 1) * stride + r + 1]++;
      }
    }
  }
  // A peak beats its neighbours on the lower side and equals or beats those on the higher side, so a flat top gives one line.
  const peaks: number[] = [];
  for (let r = 0; r < numRho; r++) {
    for (let n = 0; n < numAngle; n++) {
      const base = (n + 1) * stride + r + 1;
      const v = accum[base];
      if (v > threshold && v > accum[base - 1] && v >= accum[base + 1] && v > accum[base - stride] && v >= accum[base + stride]) peaks.push(base);
    }
  }
  peaks.sort((a, b) => accum[b] - accum[a] || a - b);
  return peaks.slice(0, maxLines).map((base) => {
    const n = Math.floor(base / stride) - 1;
    const r = base - (n + 1) * stride - 1;
    return { rho: f((r - (numRho - 1) * 0.5) * rho), theta: f(n * theta), votes: accum[base] };
  });
}

/** The lines drawn as white on black, as long as the picture, for looking at what was found. */
export function drawHoughLines(width: number, height: number, lines: readonly HoughLine[]): Raster {
  const out = new Uint8ClampedArray(width * height);
  const reach = width + height;
  for (const line of lines) {
    const a = Math.cos(line.theta);
    const b = Math.sin(line.theta);
    const x0 = a * line.rho;
    const y0 = b * line.rho;
    const x1 = x0 + reach * -b;
    const y1 = y0 + reach * a;
    const x2 = x0 - reach * -b;
    const y2 = y0 - reach * a;
    const steps = Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x1 + ((x2 - x1) * i) / steps);
      const y = Math.round(y1 + ((y2 - y1) * i) / steps);
      if (x >= 0 && y >= 0 && x < width && y < height) out[y * width + x] = 255;
    }
  }
  return { width, height, channels: 1, data: out };
}

export interface HoughCircle {
  x: number;
  y: number;
  radius: number;
  /** Edge pixels on the circle. */
  votes: number;
}

export interface HoughCircleOptions {
  /** The accumulator is the picture divided by this (1 = same size). */
  dp?: number;
  /** The least distance between two circles' centres. */
  minDist: number;
  /** The high threshold of the Canny edge finder inside (the low one is half). */
  cannyHigh?: number;
  /** A centre needs MORE votes than this, and so does the circle's edge. Lower finds more, and partial, circles. */
  accumulatorThreshold?: number;
  minRadius?: number;
  maxRadius?: number;
}

/**
 * Circles in a grey picture by the gradient method of cv2.HoughCircles (HOUGH_GRADIENT): each edge pixel votes along its gradient, in both directions, for the centres of the circles it could lie on;
 * the best-voted points (at least `minDist` apart) are the centres, and each one's radius is the distance most edge pixels around it share. The same method and the same defaults as OpenCV's, in
 * plain arithmetic: the circles agree with cv2's to about a pixel rather than to the last digit.
 */
export function houghCircles(image: Raster, options: HoughCircleOptions): HoughCircle[] {
  assertGray(image, "Hough circles");
  const { width, height } = image;
  const dp = options.dp ?? 1;
  const minDist = options.minDist;
  const high = Math.max(1, Math.floor(options.cannyHigh ?? 100));
  const threshold = options.accumulatorThreshold ?? 30;
  const minRadius = Math.max(0, Math.floor(options.minRadius ?? 0));
  const maxRadius = Math.max(minRadius, Math.floor(options.maxRadius ?? Math.min(width, height)));
  if (!(dp > 0)) throw new Error("dp must be above 0.");
  if (!(minDist > 0)) throw new Error("The least distance between centres must be above 0.");
  const edges = canny(image, { low: Math.max(1, Math.floor(high / 2)), high, l2: false });
  const gx = sobel(image, "x", 3);
  const gy = sobel(image, "y", 3);
  const idp = 1 / dp;
  const cols = Math.ceil(width * idp);
  const rows = Math.ceil(height * idp);
  const stride = cols + 2;
  const accum = new Int32Array((rows + 2) * stride);
  const points: { x: number; y: number }[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (edges.data[y * width + x] === 0) continue;
      points.push({ x, y });
      const vx = gx.data[y * width + x];
      const vy = gy.data[y * width + x];
      if (vx === 0 && vy === 0) continue;
      const magnitude = Math.hypot(vx, vy);
      if (magnitude < 1) continue;
      // The vote's step along the gradient and the start, in 1/1024 of a cell, so a slanted line of votes stays straight.
      let sx = Math.round((vx * idp * 1024) / magnitude);
      let sy = Math.round((vy * idp * 1024) / magnitude);
      const x0 = Math.round(x * idp * 1024);
      const y0 = Math.round(y * idp * 1024);
      for (let side = 0; side < 2; side++) {
        let x1 = x0 + minRadius * sx;
        let y1 = y0 + minRadius * sy;
        for (let r = minRadius; r <= maxRadius; r++, x1 += sx, y1 += sy) {
          const cx = x1 >> 10;
          const cy = y1 >> 10;
          if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) break;
          accum[(cy + 1) * stride + cx + 1]++;
        }
        sx = -sx;
        sy = -sy;
      }
    }
  }
  const peaks: number[] = [];
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const base = (cy + 1) * stride + cx + 1;
      const v = accum[base];
      if (v > threshold && v > accum[base - 1] && v >= accum[base + 1] && v > accum[base - stride] && v >= accum[base + stride]) peaks.push(base);
    }
  }
  peaks.sort((a, b) => accum[b] - accum[a] || a - b);
  const minDist2 = minDist * minDist;
  const minR2 = minRadius * minRadius;
  const maxR2 = maxRadius * maxRadius;
  const circles: HoughCircle[] = [];
  for (const base of peaks) {
    const cy = Math.floor(base / stride) - 1;
    const cx = base - (cy + 1) * stride - 1;
    const centreX = (cx + 0.5) * dp;
    const centreY = (cy + 0.5) * dp;
    if (circles.some((c) => (c.x - centreX) ** 2 + (c.y - centreY) ** 2 < minDist2)) continue;
    // The radius most edge pixels around the centre agree on: the distances, grouped in steps of dp, and the average of the fullest group.
    const distances: number[] = [];
    for (const p of points) {
      const d2 = (centreX - p.x) ** 2 + (centreY - p.y) ** 2;
      if (d2 >= minR2 && d2 <= maxR2) distances.push(Math.sqrt(d2));
    }
    distances.sort((a, b) => a - b);
    let best = 0;
    let bestCount = 0;
    let start = 0;
    let sum = 0;
    for (let end = 0; end < distances.length; end++) {
      sum += distances[end];
      while (distances[end] - distances[start] >= dp) sum -= distances[start++];
      const count = end - start + 1;
      if (count > bestCount) {
        bestCount = count;
        best = sum / count;
      }
    }
    if (bestCount > threshold) circles.push({ x: centreX, y: centreY, radius: best, votes: bestCount });
  }
  return circles;
}

/** Circle outlines drawn as white on black, for looking at what was found. */
export function drawHoughCircles(width: number, height: number, circles: readonly HoughCircle[]): Raster {
  const out = new Uint8ClampedArray(width * height);
  for (const c of circles) {
    const steps = Math.max(24, Math.ceil(c.radius * 8));
    for (let i = 0; i < steps; i++) {
      const a = (2 * Math.PI * i) / steps;
      const x = Math.round(c.x + c.radius * Math.cos(a));
      const y = Math.round(c.y + c.radius * Math.sin(a));
      if (x >= 0 && y >= 0 && x < width && y < height) out[y * width + x] = 255;
    }
  }
  return { width, height, channels: 1, data: out };
}
