// The gridded surface behind the contour and surface charts, and the contour lines drawn across it. Pure functions so they can be tested without a chart.
export interface GridPoint {
  x: number;
  y: number;
  z?: number;
  /** How much this point counts towards a density (default 1). */
  w?: number;
}

export interface Grid {
  /** Number of columns and rows. */
  n: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** values[row][col]: row 0 is the smallest y, column 0 the smallest x. */
  values: number[][];
  min: number;
  max: number;
  /** "density" when no height was given (the surface is where the points crowd), "value" when it is interpolated from a measure. */
  kind: "density" | "value";
}

const MAX_POINTS = 3000;

function even<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  return Array.from({ length: limit }, (_, i) => items[Math.floor((i * items.length) / limit)]);
}

/** Puts points on an n × n grid. With heights, each cell is the inverse-distance-weighted mean of the nearest points (the heights are what is drawn);
 *  without, each cell is a Gaussian kernel density of the points (the bandwidth is Scott's rule per axis), so the surface rises where the points crowd. */
export function gridOf(points: readonly GridPoint[], n = 40): Grid | null {
  const pts = even(points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), MAX_POINTS);
  if (pts.length < 3) return null;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const xMin = Math.min(...xs), xMax = Math.max(...xs), yMin = Math.min(...ys), yMax = Math.max(...ys);
  const sx = xMax - xMin || 1, sy = yMax - yMin || 1;
  const withZ = pts.every((p) => Number.isFinite(p.z));
  const values: number[][] = [];
  if (withZ) {
    for (let r = 0; r < n; r++) {
      const row: number[] = [];
      const y = yMin + (r / (n - 1)) * sy;
      for (let c = 0; c < n; c++) {
        const x = xMin + (c / (n - 1)) * sx;
        let wsum = 0, vsum = 0;
        for (const p of pts) {
          const d2 = ((p.x - x) / sx) ** 2 + ((p.y - y) / sy) ** 2;
          const w = 1 / (d2 + 1e-6) ** 2;
          wsum += w;
          vsum += w * (p.z as number);
        }
        row.push(vsum / wsum);
      }
      values.push(row);
    }
  } else {
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) || 1; };
    const hx = Math.max(sd(xs) * pts.length ** (-1 / 6), sx / n), hy = Math.max(sd(ys) * pts.length ** (-1 / 6), sy / n);
    const weightSum = pts.reduce((s, p) => s + (p.w ?? 1), 0) || 1;
    for (let r = 0; r < n; r++) {
      const row: number[] = [];
      const y = yMin + (r / (n - 1)) * sy;
      for (let c = 0; c < n; c++) {
        const x = xMin + (c / (n - 1)) * sx;
        let total = 0;
        for (const p of pts) total += (p.w ?? 1) * Math.exp(-0.5 * (((p.x - x) / hx) ** 2 + ((p.y - y) / hy) ** 2));
        row.push(total / weightSum);
      }
      values.push(row);
    }
  }
  // the numbers are kept to six decimals, and the range is of the numbers as kept (a cell average can then never fall outside it)
  const rounded = values.map((row) => row.map((v) => Math.round(v * 1e6) / 1e6));
  const flat = rounded.flat();
  return { n, xMin, xMax, yMin, yMax, values: rounded, min: Math.min(...flat), max: Math.max(...flat), kind: withZ ? "value" : "density" };
}

/** `count` levels evenly spaced strictly between the lowest and highest value. */
export function contourLevels(min: number, max: number, count = 8): number[] {
  if (!(max > min)) return [];
  return Array.from({ length: count }, (_, i) => min + ((i + 1) / (count + 1)) * (max - min));
}

export type Segment = [number, number, number, number];

/** The line segments of the contour of `level` over a grid (marching squares, linear interpolation along each cell edge). Coordinates are in grid
 *  units: column and row index, fractions between. */
export function contourSegments(values: readonly (readonly number[])[], level: number): Segment[] {
  const rows = values.length, cols = values[0]?.length ?? 0;
  const out: Segment[] = [];
  const at = (a: number, b: number, c0: number, r0: number, c1: number, r1: number): [number, number] => {
    const t = a === b ? 0.5 : (level - a) / (b - a);
    return [c0 + (c1 - c0) * t, r0 + (r1 - r0) * t];
  };
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const tl = values[r][c], tr = values[r][c + 1], br = values[r + 1][c + 1], bl = values[r + 1][c];
      const code = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const top = () => at(tl, tr, c, r, c + 1, r), right = () => at(tr, br, c + 1, r, c + 1, r + 1);
      const bottom = () => at(bl, br, c, r + 1, c + 1, r + 1), left = () => at(tl, bl, c, r, c, r + 1);
      const push = (a: [number, number], b: [number, number]) => out.push([a[0], a[1], b[0], b[1]]);
      switch (code) {
        case 1: case 14: push(left(), bottom()); break;
        case 2: case 13: push(bottom(), right()); break;
        case 3: case 12: push(left(), right()); break;
        case 4: case 11: push(top(), right()); break;
        case 6: case 9: push(top(), bottom()); break;
        case 7: case 8: push(top(), left()); break;
        case 5: case 10: {
          // a saddle: the centre decides which way the two lines run
          const centre = (tl + tr + br + bl) / 4 >= level;
          if ((code === 5) === centre) { push(top(), left()); push(bottom(), right()); } else { push(top(), right()); push(left(), bottom()); }
          break;
        }
        default: break;
      }
    }
  }
  return out;
}
