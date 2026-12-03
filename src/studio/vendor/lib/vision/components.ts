// Connected components: which white pixels of a binary picture belong to one object, and how big and where each object is
// (cv2.connectedComponentsWithStats). This is how DLWAY counts objects and measures them.

import { assertGray, type Raster } from "./image";

export interface Component {
  /** 0 is the background; objects are numbered from 1 in the order their first pixel appears reading left to right, top to bottom. */
  label: number;
  left: number;
  top: number;
  width: number;
  height: number;
  area: number;
  centroidX: number;
  centroidY: number;
}

export interface ComponentsResult {
  /** Number of components including the background, as OpenCV counts. */
  count: number;
  labels: Int32Array;
  /** components[0] is the background. */
  components: Component[];
}

/** Labels objects in a binary picture: any non-zero pixel is part of an object. `connectivity` 8 joins diagonal neighbours, 4 does not. */
export function connectedComponents(image: Raster, connectivity: 4 | 8 = 8): ComponentsResult {
  assertGray(image, "Connected components");
  const { width, height, data } = image;
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const provisional = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (data[i] === 0) continue;
      const neighbours: number[] = [];
      if (x > 0 && provisional[i - 1]) neighbours.push(provisional[i - 1]);
      if (y > 0) {
        if (provisional[i - width]) neighbours.push(provisional[i - width]);
        if (connectivity === 8) {
          if (x > 0 && provisional[i - width - 1]) neighbours.push(provisional[i - width - 1]);
          if (x < width - 1 && provisional[i - width + 1]) neighbours.push(provisional[i - width + 1]);
        }
      }
      if (neighbours.length === 0) {
        provisional[i] = parent.length;
        parent.push(parent.length);
      } else {
        const smallest = Math.min(...neighbours);
        provisional[i] = smallest;
        for (const n of neighbours) union(smallest, n);
      }
    }
  }
  // Renumber so labels are consecutive, in the order of first appearance.
  const renumber = new Map<number, number>([[0, 0]]);
  const labels = new Int32Array(width * height);
  // The background starts with an empty box that grows over its own pixels, so its box is where the background really is.
  const stats: { left: number; top: number; right: number; bottom: number; area: number; sx: number; sy: number }[] = [{ left: width, top: height, right: -1, bottom: -1, area: 0, sx: 0, sy: 0 }];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const raw = provisional[i];
      let label = 0;
      if (raw) {
        const root = find(raw);
        label = renumber.get(root) ?? renumber.size;
        if (!renumber.has(root)) {
          renumber.set(root, label);
          stats.push({ left: x, top: y, right: x, bottom: y, area: 0, sx: 0, sy: 0 });
        }
      }
      labels[i] = label;
      const s = stats[label];
      s.area++;
      s.sx += x;
      s.sy += y;
      if (x < s.left) s.left = x;
      if (x > s.right) s.right = x;
      if (y < s.top) s.top = y;
      if (y > s.bottom) s.bottom = y;
    }
  }
  const components = stats.map((s, label): Component => ({
    label,
    left: s.left,
    top: s.top,
    width: Math.max(0, s.right - s.left + 1),
    height: Math.max(0, s.bottom - s.top + 1),
    area: s.area,
    centroidX: s.area ? s.sx / s.area : 0,
    centroidY: s.area ? s.sy / s.area : 0,
  }));
  return { count: components.length, labels, components };
}

/** Objects (not the background) at least `minArea` pixels large. */
export function objects(result: ComponentsResult, minArea = 1): Component[] {
  return result.components.slice(1).filter((c) => c.area >= minArea);
}
