// Anomaly detection over several columns at once: isolation forest, local outlier factor and Mahalanobis distance. The score is higher the more unusual a row is, in each method. The references are
// scikit-learn's LocalOutlierFactor (exact, it is deterministic), IsolationForest (the same scores up to its random trees) and the covariance a Mahalanobis distance is built on.

import { invert } from "../stats/linalg";
import { makeRandom } from "./explain/random";

export type Point = readonly number[];

// ---- isolation forest ------------------------------------------------------------------------------------------------------------------

interface IsolationNode {
  size: number;
  feature?: number;
  split?: number;
  left?: IsolationNode;
  right?: IsolationNode;
}

const EULER = 0.5772156649015329;
/** The average path length of an unsuccessful search in a binary search tree of n points: the normalizer of the score. */
const averagePath = (n: number): number => (n <= 1 ? 0 : n === 2 ? 1 : 2 * (Math.log(n - 1) + EULER) - (2 * (n - 1)) / n);

function grow(points: readonly Point[], rows: number[], depth: number, limit: number, random: () => number): IsolationNode {
  if (rows.length <= 1 || depth >= limit) return { size: rows.length };
  const dims = points[0].length;
  // A feature that varies among these rows, at random; a split between its smallest and largest value.
  const order = Array.from({ length: dims }, (_, j) => j).sort(() => random() - 0.5);
  for (const feature of order) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const i of rows) {
      lo = Math.min(lo, points[i][feature]);
      hi = Math.max(hi, points[i][feature]);
    }
    if (hi > lo) {
      const split = lo + random() * (hi - lo);
      const left = rows.filter((i) => points[i][feature] < split);
      const right = rows.filter((i) => points[i][feature] >= split);
      if (left.length === 0 || right.length === 0) continue;
      return { size: rows.length, feature, split, left: grow(points, left, depth + 1, limit, random), right: grow(points, right, depth + 1, limit, random) };
    }
  }
  return { size: rows.length };
}

function pathLength(node: IsolationNode, point: Point, depth = 0): number {
  if (node.feature === undefined || !node.left || !node.right) return depth + averagePath(node.size);
  return pathLength(point[node.feature] < (node.split as number) ? node.left : node.right, point, depth + 1);
}

export interface IsolationForest {
  trees: IsolationNode[];
  sampleSize: number;
}

export function fitIsolationForest(points: readonly Point[], options: { trees?: number; sampleSize?: number; seed?: number } = {}): IsolationForest {
  const n = points.length;
  const sampleSize = Math.min(options.sampleSize ?? 256, n);
  const random = makeRandom(options.seed ?? 42);
  const limit = Math.ceil(Math.log2(Math.max(2, sampleSize)));
  const trees: IsolationNode[] = [];
  for (let t = 0; t < (options.trees ?? 100); t++) {
    const pool = Array.from({ length: n }, (_, i) => i);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    trees.push(grow(points, pool.slice(0, sampleSize), 0, limit, random));
  }
  return { trees, sampleSize };
}

/** 2^(−average path / c(sample size)): near 1 is an anomaly, well under 0.5 is normal. */
export function isolationScores(forest: IsolationForest, points: readonly Point[]): number[] {
  const c = averagePath(forest.sampleSize);
  return points.map((p) => {
    const mean = forest.trees.reduce((s, tree) => s + pathLength(tree, p), 0) / forest.trees.length;
    return 2 ** (-mean / (c || 1));
  });
}

// ---- local outlier factor --------------------------------------------------------------------------------------------------------------

/** Local outlier factor (about 1 is normal, well above 1 an outlier), as scikit-learn's LocalOutlierFactor with Euclidean distance: the negative of its negative_outlier_factor_. O(n²). */
export function localOutlierFactor(points: readonly Point[], k = 20): number[] {
  const n = points.length;
  if (n > 20000) throw new Error("Local outlier factor compares every pair of rows: use up to 20,000 rows, or score a sample.");
  const kEff = Math.max(1, Math.min(k, n - 1));
  const dist = (a: Point, b: Point): number => {
    let d = 0;
    for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
    return Math.sqrt(d);
  };
  const neighbours: number[][] = [];
  const kDistance = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const ds: { j: number; d: number }[] = [];
    for (let j = 0; j < n; j++) if (j !== i) ds.push({ j, d: dist(points[i], points[j]) });
    ds.sort((a, b) => a.d - b.d || a.j - b.j);
    kDistance[i] = ds[kEff - 1].d;
    // Everyone as near as the k-th is a neighbour (ties extend the set).
    neighbours.push(ds.filter((x) => x.d <= kDistance[i]).map((x) => x.j));
  }
  const lrd = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let reach = 0;
    for (const j of neighbours[i]) reach += Math.max(kDistance[j], dist(points[i], points[j]));
    lrd[i] = neighbours[i].length / Math.max(reach, 1e-10);
  }
  return Array.from({ length: n }, (_, i) => neighbours[i].reduce((s, j) => s + lrd[j], 0) / neighbours[i].length / lrd[i]);
}

// ---- Mahalanobis -----------------------------------------------------------------------------------------------------------------------

export interface MahalanobisModel {
  mean: number[];
  inverse: number[][];
}

export function fitMahalanobis(points: readonly Point[]): MahalanobisModel {
  const n = points.length;
  const dims = points[0].length;
  const mean = Array.from({ length: dims }, (_, j) => points.reduce((s, p) => s + p[j], 0) / n);
  const cov = Array.from({ length: dims }, (_, a) => Array.from({ length: dims }, (_, b) => points.reduce((s, p) => s + (p[a] - mean[a]) * (p[b] - mean[b]), 0) / Math.max(1, n - 1)));
  // A column that is constant, or two that repeat each other, have no inverse: a small ridge keeps the distance finite.
  const ridge = cov.map((row, i) => row.map((v, j) => (i === j ? v + 1e-9 * Math.max(1, v) : v)));
  const inverse = invert(ridge);
  if (!inverse) throw new Error("The columns are too closely related to measure how far a row is from the rest (a column repeats another).");
  return { mean, inverse };
}

export function mahalanobisDistances(model: MahalanobisModel, points: readonly Point[]): number[] {
  return points.map((p) => {
    const d = p.map((v, j) => v - model.mean[j]);
    let sum = 0;
    for (let a = 0; a < d.length; a++) for (let b = 0; b < d.length; b++) sum += d[a] * model.inverse[a][b] * d[b];
    return Math.sqrt(Math.max(0, sum));
  });
}
