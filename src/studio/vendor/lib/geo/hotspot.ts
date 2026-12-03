// Hot-spot analysis, Getis–Ord Gi*: for each place, is the total of the values around it (itself included, within a distance) higher or lower than chance would give? A large positive z means a hot
// spot (high values among high values), a large negative z a cold spot. The p-value is two-sided, from the normal curve; the classes are the usual 90, 95 and 99% confidence bands.
import { haversine, type Position } from "./geometry";
import { normalCdf } from "../stats/special";

export interface HotspotResult {
  /** Gi* z-score of each place (null when the values have no spread). */
  z: (number | null)[];
  /** Two-sided p-value. */
  p: (number | null)[];
  /** Places within the distance, itself included. */
  neighbours: number[];
}

export function getisOrdGiStar(points: readonly Position[], values: readonly number[], bandMetres: number): HotspotResult {
  const n = points.length;
  if (n < 3) throw new Error("Hot-spot analysis needs at least 3 places.");
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const s = Math.sqrt(values.reduce((t, v) => t + v * v, 0) / n - mean * mean);
  const z: (number | null)[] = new Array(n).fill(null);
  const p: (number | null)[] = new Array(n).fill(null);
  const neighbours = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let w = 0;
    for (let j = 0; j < n; j++) {
      if (i === j || haversine(points[i][0], points[i][1], points[j][0], points[j][1]) <= bandMetres) {
        sum += values[j];
        w++;
      }
    }
    neighbours[i] = w;
    const denominator = s * Math.sqrt((n * w - w * w) / (n - 1));
    if (s > 0 && denominator > 0) {
      z[i] = (sum - mean * w) / denominator;
      p[i] = 2 * (1 - normalCdf(Math.abs(z[i] as number)));
    }
  }
  return { z, p, neighbours };
}

export function hotspotClass(z: number | null): string {
  if (z === null) return "No spread";
  const a = Math.abs(z);
  const confidence = a >= 2.576 ? "99%" : a >= 1.96 ? "95%" : a >= 1.645 ? "90%" : null;
  return confidence === null ? "Not significant" : `${z > 0 ? "Hot" : "Cold"} spot ${confidence}`;
}
