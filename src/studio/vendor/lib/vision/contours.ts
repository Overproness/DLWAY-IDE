// Contour tracing: the outlines of the white shapes in a black-and-white picture, as lists of points, with which outline sits inside which (cv2.findContours), and the measurements read
// from an outline (cv2.contourArea, arcLength, boundingRect, moments, convexHull, approxPolyDP, drawContours). The tracing is Suzuki and Abe's border following, which OpenCV implements,
// with OpenCV's order of the neighbours and of the outlines, so the points, their order and the hierarchy equal cv2's.

import { assertGray, gray, type Raster } from "./image";

export type Point = [x: number, y: number];

/** Which outlines to return: only the outermost ones; all of them in one flat list; two levels (shapes, and the holes in each); or the whole tree. */
export type ContourMode = "external" | "list" | "ccomp" | "tree";
/** `none` keeps every pixel of an outline; `simple` keeps only the ends of straight runs. */
export type ContourApprox = "none" | "simple";

export interface Contour {
  points: Point[];
  /** True for the outline of a hole (an inner border), false for the outer border of a shape. */
  hole: boolean;
}

export interface ContourResult {
  contours: Contour[];
  /** For each outline: the next and previous at its level, its first child and its parent; -1 for none. */
  hierarchy: [next: number, previous: number, child: number, parent: number][];
}

// The eight neighbours, counter-clockwise on screen from east: E, NE, N, NW, W, SW, S, SE.
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];

interface Border {
  hole: boolean;
  /** Index of the enclosing border in `borders`; 0 is the frame round the picture. */
  parent: number;
  points: Point[];
  children: number[];
}

/** The outlines of the non-zero shapes of a grey picture. Shapes touching the edge of the picture are outlined like any other. */
export function findContours(image: Raster, mode: ContourMode = "tree", approx: ContourApprox = "simple"): ContourResult {
  assertGray(image, "Contour tracing");
  const { width, height, data } = image;
  const stride = width + 2;
  // 0 background, 1 untouched shape, ±n marked by border n. A frame of background goes round the picture.
  const f = new Int32Array(stride * (height + 2));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[y * width + x] !== 0) f[(y + 1) * stride + x + 1] = 1;
  const offsets = DX.map((dx, d) => DY[d] * stride + dx);

  // borders[0] stands for the frame, which counts as a hole border; border k is marked in `f` as k + 1.
  const borders: Border[] = [{ hole: true, parent: 0, points: [], children: [] }];

  const trace = (start: number, x: number, y: number, hole: boolean, mark: number): Point[] => {
    const points: Point[] = [];
    // Look clockwise from the background neighbour for the first shape pixel.
    const stop = hole ? 0 : 4;
    let s = stop;
    let first = -1;
    do {
      s = (s - 1) & 7;
      if (f[start + offsets[s]] !== 0) {
        first = start + offsets[s];
        break;
      }
    } while (s !== stop);
    if (first < 0) {
      f[start] = -mark;
      points.push([x, y]);
      return points;
    }
    let current = start;
    let previousDirection = s ^ 4;
    let px = x;
    let py = y;
    for (;;) {
      const from = s;
      // Look counter-clockwise, starting after the pixel we came from, for the next shape pixel.
      let next = current;
      let d = from;
      for (let k = 0; k < 8; k++) {
        d++;
        const candidate = current + offsets[d & 7];
        if (f[candidate] !== 0) {
          next = candidate;
          break;
        }
      }
      s = d & 7;
      // The pixel to the east was looked at and found empty: this pixel is a right-hand edge.
      if (((s - 1) >>> 0) < from) f[current] = -mark;
      else if (f[current] === 1) f[current] = mark;
      if (approx === "none" || s !== previousDirection) points.push([px, py]);
      previousDirection = s;
      px += DX[s];
      py += DY[s];
      if (next === start && current === first) break;
      current = next;
      s = (s + 4) & 7;
    }
    return points;
  };

  for (let y = 0; y < height; y++) {
    let last = 0; // the last border met on this row (index into borders; 0 = the frame)
    for (let x = 0; x < width; x++) {
      const i = (y + 1) * stride + x + 1;
      const value = f[i];
      if (value === 0) continue;
      let hole: boolean | null = null;
      if (value === 1 && f[i - 1] === 0) hole = false;
      else if (value >= 1 && f[i + 1] === 0) {
        hole = true;
        if (value > 1) last = value - 1;
      }
      if (hole !== null) {
        const index = borders.length;
        const met = borders[last];
        const parent = met.hole === hole ? met.parent : last;
        borders.push({ hole, parent, points: trace(i, x, y, hole, index + 1), children: [] });
      }
      if (f[i] !== 1) last = Math.abs(f[i]) - 1;
    }
  }

  // Where each border goes in the tree the caller asked for. -1 leaves it out.
  const placed: number[] = borders.map((border, index) => {
    if (index === 0) return -1;
    if (mode === "external") return !border.hole && border.parent === 0 ? 0 : -1;
    if (mode === "list") return 0;
    if (mode === "ccomp") return border.hole ? border.parent : 0;
    return border.parent;
  });
  // The newest outline goes to the front of its parent's list, as OpenCV inserts them.
  for (let index = borders.length - 1; index > 0; index--) if (placed[index] >= 0) borders[placed[index]].children.push(index);

  const order: number[] = [];
  const stack = [...borders[0].children].reverse();
  while (stack.length > 0) {
    const index = stack.pop()!;
    order.push(index);
    const children = borders[index].children;
    for (let k = children.length - 1; k >= 0; k--) stack.push(children[k]);
  }
  const position = new Map(order.map((index, at) => [index, at]));
  const contours: Contour[] = order.map((index) => ({ points: borders[index].points, hole: borders[index].hole }));
  // Each outline's place among its siblings, found once: a noisy picture has thousands of outlines.
  const place = new Int32Array(borders.length);
  for (const border of borders) border.children.forEach((index, at) => (place[index] = at));
  const hierarchy: ContourResult["hierarchy"] = order.map((index) => {
    const siblings = borders[placed[index]].children;
    const at = place[index];
    const child = borders[index].children[0];
    return [at + 1 < siblings.length ? position.get(siblings[at + 1])! : -1, at > 0 ? position.get(siblings[at - 1])! : -1, child === undefined ? -1 : position.get(child)!, placed[index] === 0 ? -1 : position.get(placed[index])!];
  });
  return { contours, hierarchy };
}

/** The area inside an outline, through the centres of its pixels (cv2.contourArea): a filled 5 × 5 square has area 16, a single pixel or a line 0. */
export function contourArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) sum += points[j][0] * points[i][1] - points[j][1] * points[i][0];
  return Math.abs(sum) / 2;
}

/** The length of an outline (cv2.arcLength). */
export function arcLength(points: readonly Point[], closed = true): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  if (closed && points.length > 1) total += Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]);
  return total;
}

/** The upright box round an outline (cv2.boundingRect). */
export function boundingRect(points: readonly Point[]): { x: number; y: number; width: number; height: number } {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** The centre of the area inside an outline (from cv2.moments); for an outline with no area, the mean of its points. */
export function contourCentroid(points: readonly Point[]): { x: number; y: number } {
  let twice = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const cross = points[j][0] * points[i][1] - points[i][0] * points[j][1];
    twice += cross;
    sx += (points[j][0] + points[i][0]) * cross;
    sy += (points[j][1] + points[i][1]) * cross;
  }
  if (twice !== 0) return { x: sx / (3 * twice), y: sy / (3 * twice) };
  const n = points.length || 1;
  return { x: points.reduce((s, p) => s + p[0], 0) / n, y: points.reduce((s, p) => s + p[1], 0) / n };
}

/** The smallest convex outline round the points (cv2.convexHull), by Andrew's monotone chain. */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** An outline with fewer points that stays within `epsilon` pixels of the original (cv2.approxPolyDP, Douglas–Peucker as OpenCV does it). */
export function approxPolyDP(points: readonly Point[], epsilon: number, closed = true): Point[] {
  const count = points.length;
  if (count === 0) return [];
  const eps = epsilon * epsilon;
  const out: Point[] = [];
  const stack: [start: number, end: number][] = [];
  if (!closed) {
    // An open line whose ends are the same point has nothing between them to keep.
    if (points[0][0] !== points[count - 1][0] || points[0][1] !== points[count - 1][1]) stack.push([0, count - 1]);
  } else {
    // First, two points of the outline that are about as far apart as any.
    let start = 0;
    let far = 0;
    let pos = 0;
    let within = false;
    for (let pass = 0; pass < 3; pass++) {
      pos = (pos + far) % count;
      start = pos;
      const origin = points[pos];
      let best = 0;
      for (let j = 1; j < count; j++) {
        const p = points[(pos + j) % count];
        const d = (p[0] - origin[0]) ** 2 + (p[1] - origin[1]) ** 2;
        if (d > best) {
          best = d;
          far = j;
        }
      }
      within = best <= eps;
    }
    if (within) out.push(points[start]);
    else {
      const other = (start + far) % count;
      stack.push([other, start], [start, other]);
    }
  }
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    const end = points[to];
    const start = points[from];
    let split = -1;
    let within = true;
    if ((from + 1) % count !== to) {
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      let best = 0;
      for (let pos = (from + 1) % count; pos !== to; pos = (pos + 1) % count) {
        const p = points[pos];
        const d = Math.abs((p[1] - start[1]) * dx - (p[0] - start[0]) * dy);
        if (d > best) {
          best = d;
          split = pos;
        }
      }
      within = best * best <= eps * (dx * dx + dy * dy);
    }
    if (within || split < 0) out.push(start);
    else stack.push([split, to], [from, split]);
  }
  if (!closed) out.push(points[count - 1]);

  // Last, take away points that lie (almost) on the straight line between their neighbours.
  const total = out.length;
  let remaining = total;
  if (total === 0) return out;
  let pos = closed ? total - 1 : 0;
  const read = (): Point => {
    const p = out[pos];
    if (++pos >= total) pos = 0;
    return p;
  };
  let start = read();
  let write = pos;
  let point = read();
  const put = (p: Point) => {
    out[write] = p;
    if (++write >= total) write = 0;
  };
  const first = closed ? 0 : 1;
  for (let i = first; i < total - first && remaining > 2; i++) {
    const end = read();
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const dist = Math.abs((point[0] - start[0]) * dy - (point[1] - start[1]) * dx);
    const inner = (point[0] - start[0]) * (end[0] - point[0]) + (point[1] - start[1]) * (end[1] - point[1]);
    if (dist * dist <= 0.5 * eps * (dx * dx + dy * dy) && dx !== 0 && dy !== 0 && inner >= 0) {
      remaining--;
      start = end;
      put(end);
      point = read();
      i++;
      continue;
    }
    start = point;
    put(point);
    point = end;
  }
  if (!closed) out[write] = point;
  return out.slice(0, remaining);
}

export interface ShapeMeasures {
  area: number;
  perimeter: number;
  /** The upright box round the shape. */
  box: { x: number; y: number; width: number; height: number };
  centroid: { x: number; y: number };
  /** 4π · area ÷ perimeter²: 1 for a circle, less the longer or more ragged the shape. */
  circularity: number;
  /** Area ÷ area of the convex outline round it: 1 for a shape with no dents. */
  solidity: number;
  /** Width ÷ height of the box. */
  aspect: number;
  /** Area ÷ area of the box. */
  extent: number;
  /** Corners left when the outline is simplified to within 2 % of its length: 3 for a triangle, 4 for a rectangle, many for a circle. */
  corners: number;
}

export function shapeMeasures(points: readonly Point[]): ShapeMeasures {
  const area = contourArea(points);
  const perimeter = arcLength(points, true);
  const box = boundingRect(points);
  const hull = contourArea(convexHull(points));
  return {
    area,
    perimeter,
    box,
    centroid: contourCentroid(points),
    circularity: perimeter > 0 ? (4 * Math.PI * area) / (perimeter * perimeter) : 0,
    solidity: hull > 0 ? area / hull : 0,
    aspect: box.height > 0 ? box.width / box.height : 0,
    extent: box.width * box.height > 0 ? area / (box.width * box.height) : 0,
    corners: approxPolyDP(points, 0.02 * perimeter, true).length,
  };
}

/** Draws the outlines white on a black picture, each closed, pixel for pixel as cv2.drawContours does with thickness 1. */
export function drawContours(width: number, height: number, outlines: readonly (readonly Point[])[]): Raster {
  const out = gray(width, height);
  const set = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < width && y < height) out.data[y * width + x] = 255;
  };
  // OpenCV's 8-connected line (cv::LineIterator, always walked left to right, so a line is the same from either end).
  const line = (a: Point, b: Point) => {
    const [from, to] = b[0] < a[0] ? [b, a] : [a, b];
    let [x, y] = from;
    let dx = to[0] - from[0];
    let dy = Math.abs(to[1] - from[1]);
    const up = to[1] < from[1] ? -1 : 1;
    const steep = dy > dx;
    if (steep) [dx, dy] = [dy, dx];
    let error = dx - 2 * dy;
    for (let i = 0; i <= dx; i++) {
      set(x, y);
      const aside = error < 0;
      error += (aside ? 2 * dx : 0) - 2 * dy;
      if (steep) {
        y += up;
        if (aside) x += 1;
      } else {
        x += 1;
        if (aside) y += up;
      }
    }
  };
  for (const points of outlines) for (let i = 0; i < points.length; i++) line(points[i], points[(i + 1) % points.length]);
  return out;
}

export interface TracedShapes {
  /** Outer outlines at least `minArea` large, with their measures, biggest first. */
  shapes: { outline: Point[]; measures: ShapeMeasures; holes: number }[];
  /** Holes at least `minArea` large, over all shapes. */
  holes: number;
}

/** The shapes of a black-and-white picture and the holes in them, each measured. */
export function traceShapes(image: Raster, minArea = 0): TracedShapes {
  const { contours, hierarchy } = findContours(image, "ccomp", "simple");
  let holes = 0;
  const found: TracedShapes["shapes"] = [];
  contours.forEach((contour, index) => {
    if (contour.hole || contourArea(contour.points) < minArea) return;
    let inside = 0;
    for (let child = hierarchy[index][2]; child >= 0; child = hierarchy[child][0]) if (contourArea(contours[child].points) >= minArea) inside++;
    holes += inside;
    found.push({ outline: contour.points, measures: shapeMeasures(contour.points), holes: inside });
  });
  found.sort((a, b) => b.measures.area - a.measures.area);
  return { shapes: found, holes };
}
