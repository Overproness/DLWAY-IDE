// Clustering: k-means (k-means++ starts, several restarts), hierarchical (Ward, single, complete, average linkage, with the merge table a dendrogram is drawn from), DBSCAN, and a Gaussian mixture fitted by EM — and the scores that
// say how good a clustering is: silhouette, Davies–Bouldin, Calinski–Harabasz. Pure functions over rows of numbers, seeded so the same data and seed give the same clusters. The references the tests use are scikit-learn's KMeans,
// AgglomerativeClustering, DBSCAN and GaussianMixture, SciPy's linkage, and sklearn.metrics.

import { makeRandom } from "./explain/random";

export type Point = readonly number[];

const dist2 = (a: Point, b: Point): number => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return d;
};

// ---- k-means ---------------------------------------------------------------------------------------------------------------------------

export interface KMeansResult {
  labels: number[];
  centroids: number[][];
  /** Sum of squared distances of the points to their centroid (the "elbow" number). */
  inertia: number;
  iterations: number;
}

export interface KMeansOptions {
  seed?: number;
  /** Starts from different random centroids; the run with the smallest inertia wins. Default 20. */
  restarts?: number;
  maxIterations?: number;
}

function kmeansOnce(points: readonly Point[], k: number, random: () => number, maxIterations: number): KMeansResult {
  const n = points.length;
  const dims = points[0].length;
  // Greedy k-means++ (as scikit-learn does): the first centroid at random; for each next one, a few candidate points are drawn with probability proportional to their squared distance from the nearest centroid so far,
  // and the one that lowers the total squared distance the most is kept.
  const centroids: number[][] = [[...points[Math.floor(random() * n)]]];
  const nearest = points.map((p) => dist2(p, centroids[0]));
  const trials = 2 + Math.floor(Math.log(k));
  while (centroids.length < k) {
    const total = nearest.reduce((s, d) => s + d, 0);
    let bestPick = -1;
    let bestPotential = Infinity;
    let bestNearest: number[] = nearest;
    for (let t = 0; t < trials; t++) {
      let pick = n - 1;
      if (total > 0) {
        let r = random() * total;
        for (let i = 0; i < n; i++) {
          r -= nearest[i];
          if (r <= 0) {
            pick = i;
            break;
          }
        }
      } else pick = Math.floor(random() * n);
      const candidate = nearest.map((d, i) => Math.min(d, dist2(points[i], points[pick])));
      const potential = candidate.reduce((s, d) => s + d, 0);
      if (potential < bestPotential) {
        bestPotential = potential;
        bestPick = pick;
        bestNearest = candidate;
      }
    }
    centroids.push([...points[bestPick]]);
    for (let i = 0; i < n; i++) nearest[i] = bestNearest[i];
  }
  const labels = new Array<number>(n).fill(-1);
  let iterations = 0;
  for (; iterations < maxIterations; iterations++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = dist2(points[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (labels[i] !== best) {
        labels[i] = best;
        changed = true;
      }
    }
    if (!changed) break;
    const sums = Array.from({ length: k }, () => new Array<number>(dims).fill(0));
    const counts = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      counts[labels[i]]++;
      for (let j = 0; j < dims; j++) sums[labels[i]][j] += points[i][j];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) {
        // An empty cluster takes the point furthest from its centroid.
        let far = 0;
        let farD = -1;
        for (let i = 0; i < n; i++) {
          const d = dist2(points[i], centroids[labels[i]]);
          if (d > farD) {
            farD = d;
            far = i;
          }
        }
        centroids[c] = [...points[far]];
      } else for (let j = 0; j < dims; j++) centroids[c][j] = sums[c][j] / counts[c];
    }
  }
  const inertia = points.reduce((s, p, i) => s + dist2(p, centroids[labels[i]]), 0);
  return { labels, centroids, inertia, iterations };
}

export function kmeans(points: readonly Point[], k: number, options: KMeansOptions = {}): KMeansResult {
  if (points.length === 0) throw new Error("There are no rows to cluster.");
  if (!(k >= 1) || !Number.isInteger(k)) throw new Error("The number of clusters must be a whole number from 1.");
  const kEff = Math.min(k, points.length);
  const random = makeRandom(options.seed ?? 42);
  let best: KMeansResult | null = null;
  for (let r = 0; r < Math.max(1, options.restarts ?? 20); r++) {
    const run = kmeansOnce(points, kEff, random, options.maxIterations ?? 300);
    if (!best || run.inertia < best.inertia - 1e-12) best = run;
  }
  return best as KMeansResult;
}

/** The index of the nearest centroid, for rows that were not in the fit. */
export function nearestCentroid(point: Point, centroids: readonly Point[]): number {
  let best = 0;
  let bestD = Infinity;
  for (let c = 0; c < centroids.length; c++) {
    const d = dist2(point, centroids[c]);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

// ---- hierarchical ----------------------------------------------------------------------------------------------------------------------

export type Linkage = "ward" | "single" | "complete" | "average";

export interface Merge {
  /** The two clusters joined: a number below n is a point, n + i is the cluster made by merge i (as in SciPy's linkage matrix). */
  a: number;
  b: number;
  /** The distance at which they were joined (for Ward, √(2·Δ) with Δ the increase in within-cluster variance, which is what SciPy reports). */
  distance: number;
  /** Points in the new cluster. */
  size: number;
}

/** Agglomerative clustering by the Lance–Williams update. O(n²) memory: for up to a few thousand rows. */
export function hierarchical(points: readonly Point[], linkage: Linkage = "ward"): Merge[] {
  const n = points.length;
  if (n < 2) return [];
  if (n > 6000) throw new Error("Hierarchical clustering compares every pair of rows: use up to 6,000 rows, or cluster a sample.");
  // Ward works on squared distances and reports the square root at the end (SciPy's convention); the others work on distances.
  const d: Float64Array[] = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const sq = dist2(points[i], points[j]);
      d[i][j] = d[j][i] = linkage === "ward" ? sq : Math.sqrt(sq);
    }
  const active = new Array<boolean>(n).fill(true);
  const label = Array.from({ length: n }, (_, i) => i);
  const size = new Array<number>(n).fill(1);
  const merges: Merge[] = [];
  // For each row, its nearest active neighbour and the distance to it.
  const nn = new Int32Array(n);
  const nnd = new Float64Array(n);
  const refresh = (i: number): void => {
    let best = -1;
    let bestD = Infinity;
    for (let j = 0; j < n; j++) {
      if (j !== i && active[j] && d[i][j] < bestD) {
        bestD = d[i][j];
        best = j;
      }
    }
    nn[i] = best;
    nnd[i] = bestD;
  };
  for (let i = 0; i < n; i++) refresh(i);
  for (let step = 0; step < n - 1; step++) {
    let a = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) if (active[i] && nnd[i] < bestD) {
      bestD = nnd[i];
      a = i;
    }
    const b = nn[a];
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const dab = d[lo][hi];
    for (let k = 0; k < n; k++) {
      if (!active[k] || k === lo || k === hi) continue;
      let updated: number;
      switch (linkage) {
        case "single":
          updated = Math.min(d[lo][k], d[hi][k]);
          break;
        case "complete":
          updated = Math.max(d[lo][k], d[hi][k]);
          break;
        case "average":
          updated = (size[lo] * d[lo][k] + size[hi] * d[hi][k]) / (size[lo] + size[hi]);
          break;
        default:
          updated = ((size[lo] + size[k]) * d[lo][k] + (size[hi] + size[k]) * d[hi][k] - size[k] * dab) / (size[lo] + size[hi] + size[k]);
      }
      d[lo][k] = d[k][lo] = updated;
    }
    merges.push({ a: Math.min(label[lo], label[hi]), b: Math.max(label[lo], label[hi]), distance: linkage === "ward" ? Math.sqrt(dab) : dab, size: size[lo] + size[hi] });
    active[hi] = false;
    size[lo] += size[hi];
    label[lo] = n + step;
    refresh(lo);
    for (let k = 0; k < n; k++) if (active[k] && (nn[k] === lo || nn[k] === hi)) refresh(k);
    for (let k = 0; k < n; k++) if (active[k] && k !== lo && d[k][lo] < nnd[k]) {
      nnd[k] = d[k][lo];
      nn[k] = lo;
    }
  }
  return merges;
}

/** Cuts the merge table into `k` clusters: the points' cluster numbers, 0 to k − 1 in order of first appearance. */
export function cutTree(merges: readonly Merge[], n: number, k: number): number[] {
  const parent = Array.from({ length: n + merges.length }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const doMerges = Math.max(0, Math.min(merges.length, n - Math.max(1, k)));
  for (let i = 0; i < doMerges; i++) {
    parent[find(merges[i].a)] = n + i;
    parent[find(merges[i].b)] = n + i;
  }
  const ids = new Map<number, number>();
  return Array.from({ length: n }, (_, i) => {
    const root = find(i);
    if (!ids.has(root)) ids.set(root, ids.size);
    return ids.get(root) as number;
  });
}

// ---- DBSCAN ----------------------------------------------------------------------------------------------------------------------------

export interface DbscanResult {
  /** Cluster numbers from 0; -1 is noise. */
  labels: number[];
  /** Points with at least minPoints neighbours (themselves included) within eps. */
  core: boolean[];
  clusters: number;
}

export function dbscan(points: readonly Point[], eps: number, minPoints: number): DbscanResult {
  const n = points.length;
  if (n > 30000) throw new Error("DBSCAN compares every pair of rows: use up to 30,000 rows, or cluster a sample.");
  const eps2 = eps * eps;
  const neighbours = (i: number): number[] => {
    const out: number[] = [];
    for (let j = 0; j < n; j++) if (dist2(points[i], points[j]) <= eps2) out.push(j);
    return out;
  };
  const labels = new Array<number>(n).fill(-2); // -2 not seen, -1 noise
  const core = new Array<boolean>(n).fill(false);
  let cluster = 0;
  for (let i = 0; i < n; i++) {
    if (labels[i] !== -2) continue;
    const around = neighbours(i);
    if (around.length < minPoints) {
      labels[i] = -1;
      continue;
    }
    core[i] = true;
    labels[i] = cluster;
    const queue = [...around];
    for (let q = 0; q < queue.length; q++) {
      const j = queue[q];
      if (labels[j] === -1) labels[j] = cluster;
      if (labels[j] !== -2) continue;
      labels[j] = cluster;
      const next = neighbours(j);
      if (next.length >= minPoints) {
        core[j] = true;
        for (const m of next) queue.push(m);
      }
    }
    cluster++;
  }
  return { labels: labels.map((l) => (l < 0 ? -1 : l)), core, clusters: cluster };
}

// ---- Gaussian mixture -------------------------------------------------------------------------------------------------------------------

export interface GaussianMixtureResult {
  labels: number[];
  weights: number[];
  means: number[][];
  /** Variance of each column in each component (diagonal covariance). */
  variances: number[][];
  logLikelihood: number;
  /** Bayesian information criterion: lower is better, so it can choose the number of components. */
  bic: number;
  aic: number;
  iterations: number;
  converged: boolean;
}

/** A mixture of Gaussians with diagonal covariance, fitted by expectation–maximization from k-means starting points. */
export function gaussianMixture(points: readonly Point[], k: number, options: { seed?: number; maxIterations?: number; tolerance?: number } = {}): GaussianMixtureResult {
  const n = points.length;
  const dims = points[0].length;
  const start = kmeans(points, k, { seed: options.seed, restarts: 3 });
  const means = start.centroids.map((c) => [...c]);
  const floor = 1e-6;
  const overall = Array.from({ length: dims }, (_, j) => {
    const m = points.reduce((s, p) => s + p[j], 0) / n;
    return Math.max(floor, points.reduce((s, p) => s + (p[j] - m) ** 2, 0) / n);
  });
  const variances = Array.from({ length: k }, () => [...overall]);
  const weights = new Array<number>(k).fill(1 / k);
  for (let c = 0; c < k; c++) {
    const members = points.filter((_, i) => start.labels[i] === c);
    if (members.length > 1) {
      weights[c] = members.length / n;
      for (let j = 0; j < dims; j++) variances[c][j] = Math.max(floor, members.reduce((s, p) => s + (p[j] - means[c][j]) ** 2, 0) / members.length);
    }
  }
  const resp = Array.from({ length: n }, () => new Array<number>(k).fill(0));
  let previous = -Infinity;
  let logLikelihood = -Infinity;
  let iterations = 0;
  let converged = false;
  const tolerance = options.tolerance ?? 1e-6;
  for (; iterations < (options.maxIterations ?? 300); iterations++) {
    logLikelihood = 0;
    for (let i = 0; i < n; i++) {
      const logp = new Array<number>(k);
      let max = -Infinity;
      for (let c = 0; c < k; c++) {
        let lp = Math.log(Math.max(weights[c], 1e-300));
        for (let j = 0; j < dims; j++) lp += -0.5 * (Math.log(2 * Math.PI * variances[c][j]) + (points[i][j] - means[c][j]) ** 2 / variances[c][j]);
        logp[c] = lp;
        if (lp > max) max = lp;
      }
      let total = 0;
      for (let c = 0; c < k; c++) total += Math.exp(logp[c] - max);
      logLikelihood += max + Math.log(total);
      for (let c = 0; c < k; c++) resp[i][c] = Math.exp(logp[c] - max) / total;
    }
    if (Math.abs(logLikelihood - previous) < tolerance * Math.max(1, Math.abs(logLikelihood))) {
      converged = true;
      break;
    }
    previous = logLikelihood;
    for (let c = 0; c < k; c++) {
      const nc = resp.reduce((s, r) => s + r[c], 0);
      weights[c] = nc / n;
      if (nc < 1e-9) continue;
      for (let j = 0; j < dims; j++) {
        const m = points.reduce((s, p, i) => s + resp[i][c] * p[j], 0) / nc;
        means[c][j] = m;
        variances[c][j] = Math.max(floor, points.reduce((s, p, i) => s + resp[i][c] * (p[j] - m) ** 2, 0) / nc);
      }
    }
  }
  const parameters = k * 2 * dims + (k - 1);
  return {
    labels: resp.map((r) => r.indexOf(Math.max(...r))),
    weights,
    means,
    variances,
    logLikelihood,
    bic: parameters * Math.log(n) - 2 * logLikelihood,
    aic: 2 * parameters - 2 * logLikelihood,
    iterations,
    converged,
  };
}

/** The component a new row belongs to under a fitted mixture. */
export function mixtureLabel(point: Point, model: Pick<GaussianMixtureResult, "weights" | "means" | "variances">): number {
  let best = 0;
  let bestLp = -Infinity;
  for (let c = 0; c < model.weights.length; c++) {
    let lp = Math.log(Math.max(model.weights[c], 1e-300));
    for (let j = 0; j < point.length; j++) lp += -0.5 * (Math.log(2 * Math.PI * model.variances[c][j]) + (point[j] - model.means[c][j]) ** 2 / model.variances[c][j]);
    if (lp > bestLp) {
      bestLp = lp;
      best = c;
    }
  }
  return best;
}

// ---- how good a clustering is -----------------------------------------------------------------------------------------------------------

/** Mean silhouette coefficient (−1 to 1: higher is better separated), as scikit-learn's silhouette_score. Noise points (label −1) are left out. O(n²). */
export function silhouette(points: readonly Point[], labels: readonly number[]): number | null {
  const idx = labels.map((l, i) => (l >= 0 ? i : -1)).filter((i) => i >= 0);
  const groups = new Map<number, number[]>();
  for (const i of idx) groups.set(labels[i], [...(groups.get(labels[i]) ?? []), i]);
  if (groups.size < 2 || groups.size >= idx.length) return null;
  let total = 0;
  for (const i of idx) {
    const own = groups.get(labels[i]) as number[];
    let a = 0;
    if (own.length > 1) {
      for (const j of own) if (j !== i) a += Math.sqrt(dist2(points[i], points[j]));
      a /= own.length - 1;
    }
    let b = Infinity;
    for (const [label, members] of groups) {
      if (label === labels[i]) continue;
      let sum = 0;
      for (const j of members) sum += Math.sqrt(dist2(points[i], points[j]));
      b = Math.min(b, sum / members.length);
    }
    total += own.length > 1 ? (b - a) / Math.max(a, b) : 0;
  }
  return total / idx.length;
}

function centroidsOf(points: readonly Point[], labels: readonly number[]): { ids: number[]; centroids: number[][]; counts: number[] } {
  const ids = [...new Set(labels.filter((l) => l >= 0))].sort((a, b) => a - b);
  const dims = points[0].length;
  const centroids = ids.map(() => new Array<number>(dims).fill(0));
  const counts = ids.map(() => 0);
  points.forEach((p, i) => {
    const at = ids.indexOf(labels[i]);
    if (at < 0) return;
    counts[at]++;
    for (let j = 0; j < dims; j++) centroids[at][j] += p[j];
  });
  centroids.forEach((c, at) => c.forEach((_, j) => (c[j] /= counts[at])));
  return { ids, centroids, counts };
}

/** Davies–Bouldin index (lower is better; 0 is the best), as scikit-learn's davies_bouldin_score. */
export function daviesBouldin(points: readonly Point[], labels: readonly number[]): number | null {
  const { ids, centroids, counts } = centroidsOf(points, labels);
  if (ids.length < 2) return null;
  const spread = ids.map((id, at) => {
    let s = 0;
    points.forEach((p, i) => {
      if (labels[i] === id) s += Math.sqrt(dist2(p, centroids[at]));
    });
    return s / counts[at];
  });
  let total = 0;
  for (let i = 0; i < ids.length; i++) {
    let worst = 0;
    for (let j = 0; j < ids.length; j++) {
      if (i === j) continue;
      const between = Math.sqrt(dist2(centroids[i], centroids[j]));
      worst = Math.max(worst, between === 0 ? Infinity : (spread[i] + spread[j]) / between);
    }
    total += worst;
  }
  return total / ids.length;
}

/** Calinski–Harabasz index (higher is better), as scikit-learn's calinski_harabasz_score. */
export function calinskiHarabasz(points: readonly Point[], labels: readonly number[]): number | null {
  const { ids, centroids, counts } = centroidsOf(points, labels);
  const n = labels.filter((l) => l >= 0).length;
  if (ids.length < 2 || n <= ids.length) return null;
  const dims = points[0].length;
  const grand = new Array<number>(dims).fill(0);
  points.forEach((p, i) => {
    if (labels[i] >= 0) for (let j = 0; j < dims; j++) grand[j] += p[j] / n;
  });
  let between = 0;
  ids.forEach((_, at) => (between += counts[at] * dist2(centroids[at], grand)));
  let within = 0;
  points.forEach((p, i) => {
    const at = ids.indexOf(labels[i]);
    if (at >= 0) within += dist2(p, centroids[at]);
  });
  return within === 0 ? null : (between * (n - ids.length)) / (within * (ids.length - 1));
}
