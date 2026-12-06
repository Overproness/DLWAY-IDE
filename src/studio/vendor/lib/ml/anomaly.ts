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
  // One list of the rows, put back in order for each tree and shuffled in full (Fisher–Yates, the same draws in the same order, so the same sample): a new list of
  // a million numbers for each of a hundred trees, and a swap by destructuring, took seconds.
  const pool = new Int32Array(n);
  for (let t = 0; t < (options.trees ?? 100); t++) {
    for (let i = 0; i < n; i++) pool[i] = i;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = pool[i];
      pool[i] = pool[j];
      pool[j] = swap;
    }
    trees.push(grow(points, Array.from(pool.subarray(0, sampleSize)), 0, limit, random));
  }
  return { trees, sampleSize };
}

/**
 * A tree as arrays, for walking it in a loop. `child[2 * i]` is the node a number below `split[i]` goes to, `child[2 * i + 1]` the other way; a leaf (`leaf[i]` is the
 * depth plus the average path of the rows it holds, what a walk down the tree ends with) is its own two children, so a walk of `depth` steps ends on its leaf
 * wherever it got there, with no test for "is this a leaf" to guess wrong.
 */
interface FlatTree {
  feature: Int32Array;
  split: Float64Array;
  child: Int32Array;
  leaf: Float64Array;
  /** The depth of the deepest leaf. */
  depth: number;
  /** One more than the highest column the tree splits on. */
  width: number;
}

function flatten(root: IsolationNode): FlatTree {
  const nodes: { node: IsolationNode; depth: number }[] = [];
  const visit = (node: IsolationNode, depth: number): void => {
    nodes.push({ node, depth });
    if (node.feature !== undefined && node.left && node.right) {
      visit(node.left, depth + 1);
      visit(node.right, depth + 1);
    }
  };
  visit(root, 0);
  const index = new Map(nodes.map((entry, i) => [entry.node, i]));
  const flat: FlatTree = { feature: new Int32Array(nodes.length), split: new Float64Array(nodes.length), child: new Int32Array(nodes.length * 2), leaf: new Float64Array(nodes.length), depth: 0, width: 0 };
  nodes.forEach(({ node, depth }, i) => {
    flat.depth = Math.max(flat.depth, depth);
    if (node.feature !== undefined && node.left && node.right) {
      flat.feature[i] = node.feature;
      flat.split[i] = node.split as number;
      flat.child[2 * i] = index.get(node.left) as number;
      flat.child[2 * i + 1] = index.get(node.right) as number;
      flat.width = Math.max(flat.width, node.feature + 1);
    } else {
      flat.child[2 * i] = i;
      flat.child[2 * i + 1] = i;
      flat.leaf[i] = depth + averagePath(node.size);
    }
  });
  return flat;
}

const FLAT = new WeakMap<IsolationForest, FlatTree[]>();

/** Rows scored together: their numbers (a block of rows, side by side) stay in the processor's cache while each tree is walked down for every one of them. */
const SCORE_BLOCK = 32768;

/** 2^(−average path / c(sample size)): near 1 is an anomaly, well under 0.5 is normal. */
export function isolationScores(forest: IsolationForest, points: readonly Point[]): number[] {
  const c = averagePath(forest.sampleSize);
  let trees = FLAT.get(forest);
  if (!trees) {
    trees = forest.trees.map(flatten);
    FLAT.set(forest, trees);
  }
  // Only the columns the trees split on are read. A row short of one reads as a missing number (NaN), which the old walk compared as `undefined`: never less, so to the right.
  const width = Math.max(1, ...trees.map((tree) => tree.width));
  const out = new Array<number>(points.length);
  const block = new Float64Array(SCORE_BLOCK * width);
  const sums = new Float64Array(SCORE_BLOCK);
  for (let from = 0; from < points.length; from += SCORE_BLOCK) {
    const rows = Math.min(SCORE_BLOCK, points.length - from);
    for (let r = 0, o = 0; r < rows; r++, o += width) {
      const point = points[from + r];
      for (let j = 0; j < width; j++) block[o + j] = point[j];
    }
    sums.fill(0, 0, rows);
    // The sum over the trees in their order, as before: the same numbers. The step to the left or the right is arithmetic, not a branch (the rows' paths are
    // unpredictable, and a wrong guess costs more than the step; `true | 0` is 1, and the cast is only for TypeScript), and four rows are walked at once so that their waits for memory overlap.
    for (const { feature, split, child, leaf, depth } of trees) {
      let r = 0;
      let o = 0;
      for (; r + 4 <= rows; r += 4, o += 4 * width) {
        let a = 0;
        let b = 0;
        let c2 = 0;
        let d2 = 0;
        for (let d = 0; d < depth; d++) {
          a = child[(a << 1) + 1 - (((block[o + feature[a]] < split[a]) as unknown as number) | 0)];
          b = child[(b << 1) + 1 - (((block[o + width + feature[b]] < split[b]) as unknown as number) | 0)];
          c2 = child[(c2 << 1) + 1 - (((block[o + 2 * width + feature[c2]] < split[c2]) as unknown as number) | 0)];
          d2 = child[(d2 << 1) + 1 - (((block[o + 3 * width + feature[d2]] < split[d2]) as unknown as number) | 0)];
        }
        sums[r] += leaf[a];
        sums[r + 1] += leaf[b];
        sums[r + 2] += leaf[c2];
        sums[r + 3] += leaf[d2];
      }
      for (; r < rows; r++, o += width) {
        let at = 0;
        for (let d = 0; d < depth; d++) at = child[(at << 1) + 1 - (((block[o + feature[at]] < split[at]) as unknown as number) | 0)];
        sums[r] += leaf[at];
      }
    }
    for (let r = 0; r < rows; r++) out[from + r] = 2 ** (-(sums[r] / trees.length) / (c || 1));
  }
  return out;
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
