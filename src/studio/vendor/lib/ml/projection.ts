// Projections of rows into a few dimensions: linear discriminant analysis (supervised, exact for new rows), classical and metric multidimensional scaling, t-SNE and UMAP (non-linear; a row the
// method did not see is placed from its nearest training rows). All on columns already standardized by the caller, as a list of rows.
import { symmetricEigen } from "../stats/eigen";
import { nelderMead, seededRandom } from "../stats/optimize";
import { normalInv } from "../stats/special";

export type Rows = number[][];

const sq = (a: readonly number[], b: readonly number[]): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return s;
};

const gaussian = (rand: () => number): number => normalInv(Math.min(Math.max(rand(), 1e-12), 1 - 1e-12));

/** The first principal axes of rows (centred already), as unit vectors. */
function principalAxes(x: Rows, count: number): number[][] {
  const m = x[0]?.length ?? 0;
  const cov = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => x.reduce((s, r) => s + r[i] * r[j], 0) / Math.max(1, x.length - 1)));
  return symmetricEigen(cov).vectors.slice(0, count);
}

/** The principal-component scores of the rows, each component scaled to the given standard deviation (a start for the iterative methods). */
function pcaStart(x: Rows, dims: number, scale: number): Rows {
  const m = x[0]?.length ?? 0;
  const means = Array.from({ length: m }, (_, j) => x.reduce((s, r) => s + r[j], 0) / x.length);
  const centred = x.map((r) => r.map((v, j) => v - means[j]));
  const axes = principalAxes(centred, dims);
  const scores = centred.map((r) => axes.map((a) => a.reduce((s, v, j) => s + v * r[j], 0)));
  for (let d = 0; d < dims; d++) {
    const sd = Math.sqrt(scores.reduce((s, r) => s + (r[d] ?? 0) ** 2, 0) / Math.max(1, scores.length)) || 1;
    for (const r of scores) r[d] = ((r[d] ?? 0) / sd) * scale;
  }
  // A table with fewer columns than dimensions: the missing dimensions start at 0.
  return scores.map((r) => Array.from({ length: dims }, (_, d) => r[d] ?? 0));
}

// ---- LDA --------------------------------------------------------------------------------------------------------------------------------

export interface LdaModel {
  /** One projection vector per component, each of the length of a row. */
  axes: number[][];
  /** The share of the between-class variance each component holds. */
  ratios: number[];
  classes: string[];
}

/** Linear discriminant analysis: the directions along which the classes are most separated relative to their spread within. */
export function ldaFit(x: Rows, labels: readonly string[], components: number): LdaModel {
  const m = x[0]?.length ?? 0;
  const classes = [...new Set(labels)];
  if (classes.length < 2) throw new Error("LDA needs a target with at least two classes.");
  const overall = Array.from({ length: m }, (_, j) => x.reduce((s, r) => s + r[j], 0) / x.length);
  const within = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const between = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  for (const c of classes) {
    const rows = x.filter((_, i) => labels[i] === c);
    const mean = Array.from({ length: m }, (_, j) => rows.reduce((s, r) => s + r[j], 0) / rows.length);
    for (const r of rows) for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) within[a][b] += (r[a] - mean[a]) * (r[b] - mean[b]);
    for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) between[a][b] += rows.length * (mean[a] - overall[a]) * (mean[b] - overall[b]);
  }
  // A small ridge keeps the within-class scatter invertible when columns move together.
  const trace = within.reduce((s, r, i) => s + r[i], 0) / Math.max(1, m);
  for (let i = 0; i < m; i++) within[i][i] += 1e-8 * (trace || 1);
  // Whiten with the within-class scatter, then take the eigenvectors of the whitened between-class scatter.
  const eig = symmetricEigen(within);
  const inv = eig.values.map((v) => 1 / Math.sqrt(Math.max(v, 1e-12)));
  // W = V D^(-1/2) (columns), with V the eigenvectors as columns: W[a][k] = vectors[k][a] * inv[k].
  const W = Array.from({ length: m }, (_, a) => eig.vectors.map((vec, k) => vec[a] * inv[k]));
  const Sb = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => {
    let s = 0;
    for (let p = 0; p < m; p++) for (let q = 0; q < m; q++) s += W[p][a] * between[p][q] * W[q][b];
    return s;
  }));
  const top = symmetricEigen(Sb);
  const keep = Math.max(1, Math.min(components, classes.length - 1, m));
  const total = top.values.reduce((s, v) => s + v, 0) || 1;
  const axes = top.vectors.slice(0, keep).map((u) => Array.from({ length: m }, (_, a) => u.reduce((s, v, k) => s + W[a][k] * v, 0)));
  return { axes, ratios: top.values.slice(0, keep).map((v) => v / total), classes };
}

export const ldaProject = (model: LdaModel, x: Rows, means: readonly number[]): Rows => x.map((r) => model.axes.map((a) => a.reduce((s, v, j) => s + v * (r[j] - means[j]), 0)));

// ---- MDS --------------------------------------------------------------------------------------------------------------------------------

export type DistanceKind = "euclidean" | "manhattan" | "cosine" | "correlation";

export function distance(a: readonly number[], b: readonly number[], kind: DistanceKind): number {
  if (kind === "euclidean") return Math.sqrt(sq(a, b));
  if (kind === "manhattan") return a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0);
  const centre = (r: readonly number[]): number[] => (kind === "correlation" ? r.map((v) => v - r.reduce((s, w) => s + w, 0) / r.length) : [...r]);
  const ca = centre(a);
  const cb = centre(b);
  const dot = ca.reduce((s, v, i) => s + v * cb[i], 0);
  const na = Math.sqrt(ca.reduce((s, v) => s + v * v, 0));
  const nb = Math.sqrt(cb.reduce((s, v) => s + v * v, 0));
  return na === 0 || nb === 0 ? 1 : 1 - dot / (na * nb);
}

export interface MdsResult {
  embedding: Rows;
  /** Kruskal's stress-1: 0 is a perfect fit of the distances, below 0.1 is good. */
  stress: number;
  iterations: number;
}

/** Metric MDS by SMACOF: place the rows so that their distances in the plane match their distances in the data, starting from the principal components. */
export function mds(x: Rows, dims: number, kind: DistanceKind = "euclidean", options: { iterations?: number; tolerance?: number } = {}): MdsResult {
  const n = x.length;
  const d: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) d[i][j] = d[j][i] = distance(x[i], x[j], kind);
  let z = pcaStart(x, dims, 1);
  // Start from the scale of the distances.
  const meanD = d.reduce((s, r) => s + r.reduce((a, b) => a + b, 0), 0) / Math.max(1, n * (n - 1));
  z = z.map((r) => r.map((v) => v * meanD));
  const stressOf = (pts: Rows): number => {
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      num += (Math.sqrt(sq(pts[i], pts[j])) - d[i][j]) ** 2;
      den += d[i][j] ** 2;
    }
    return den === 0 ? 0 : Math.sqrt(num / den);
  };
  let stress = stressOf(z);
  let iterations = 0;
  for (; iterations < (options.iterations ?? 300); iterations++) {
    // The Guttman transform: Z ← (1/n) B(Z) Z.
    const next = Array.from({ length: n }, () => new Array<number>(dims).fill(0));
    for (let i = 0; i < n; i++) {
      let bii = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const dist = Math.sqrt(sq(z[i], z[j]));
        const bij = dist > 1e-12 ? -d[i][j] / dist : 0;
        bii -= bij;
        for (let k = 0; k < dims; k++) next[i][k] += bij * z[j][k];
      }
      for (let k = 0; k < dims; k++) next[i][k] = (next[i][k] + bii * z[i][k]) / n;
    }
    z = next;
    const s = stressOf(z);
    const improved = stress - s;
    stress = s;
    if (improved >= 0 && improved < (options.tolerance ?? 1e-7)) {
      iterations++;
      break;
    }
  }
  return { embedding: z, stress, iterations };
}

// ---- t-SNE ------------------------------------------------------------------------------------------------------------------------------

export interface TsneResult {
  embedding: Rows;
  /** The Kullback–Leibler divergence the last iteration reached (smaller is better). */
  divergence: number;
  iterations: number;
}

/** Exact t-SNE (van der Maaten and Hinton): high-dimensional neighbourhoods as probabilities at the chosen perplexity, matched by a Student-t kernel in the plane by gradient descent with momentum and early exaggeration. */
export function tsne(x: Rows, dims: number, options: { perplexity?: number; iterations?: number; seed?: number } = {}): TsneResult {
  const n = x.length;
  const perplexity = Math.min(options.perplexity ?? 30, Math.max(2, (n - 1) / 3));
  const iterations = options.iterations ?? 500;
  const d2: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) d2[i][j] = d2[j][i] = sq(x[i], x[j]);
  // Each row's own bandwidth, found so that the entropy of its neighbour probabilities matches the perplexity.
  const target = Math.log(perplexity);
  const P: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    let lo = 0;
    let hi = Number.POSITIVE_INFINITY;
    let beta = 1;
    for (let attempt = 0; attempt < 60; attempt++) {
      let sum = 0;
      let weighted = 0;
      const row = P[i];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        row[j] = Math.exp(-d2[i][j] * beta);
        sum += row[j];
        weighted += d2[i][j] * row[j];
      }
      if (sum === 0) {
        hi = beta;
        beta = lo === 0 ? beta / 2 : (lo + hi) / 2;
        continue;
      }
      const entropy = Math.log(sum) + (beta * weighted) / sum;
      if (Math.abs(entropy - target) < 1e-5) break;
      if (entropy > target) {
        lo = beta;
        beta = hi === Number.POSITIVE_INFINITY ? beta * 2 : (beta + hi) / 2;
      } else {
        hi = beta;
        beta = (beta + lo) / 2;
      }
    }
    const total = P[i].reduce((s, v) => s + v, 0) || 1;
    for (let j = 0; j < n; j++) P[i][j] /= total;
  }
  const sym: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Math.max((P[i][j] + P[j][i]) / (2 * n), 1e-12))));
  const rand = seededRandom(options.seed ?? 1);
  let y = pcaStart(x, dims, 1e-2).map((r) => r.map((v) => v + 1e-4 * gaussian(rand)));
  const velocity = y.map((r) => r.map(() => 0));
  const gains = y.map((r) => r.map(() => 1));
  const learningRate = Math.max(50, n / 12);
  const exaggerate = Math.floor(iterations * 0.25);
  let divergence = 0;
  for (let it = 0; it < iterations; it++) {
    const factor = it < exaggerate ? 12 : 1;
    const momentum = it < exaggerate ? 0.5 : 0.8;
    const num: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    let z = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const q = 1 / (1 + sq(y[i], y[j]));
      num[i][j] = num[j][i] = q;
      z += 2 * q;
    }
    const grad = y.map((r) => r.map(() => 0));
    divergence = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const q = Math.max(num[i][j] / z, 1e-12);
        const mult = (factor * sym[i][j] - q) * num[i][j];
        for (let k = 0; k < dims; k++) grad[i][k] += 4 * mult * (y[i][k] - y[j][k]);
        divergence += sym[i][j] * Math.log(sym[i][j] / q);
      }
    }
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < dims; k++) {
        gains[i][k] = Math.sign(grad[i][k]) !== Math.sign(velocity[i][k]) ? gains[i][k] + 0.2 : gains[i][k] * 0.8;
        gains[i][k] = Math.max(gains[i][k], 0.01);
        velocity[i][k] = momentum * velocity[i][k] - learningRate * gains[i][k] * grad[i][k];
        y[i][k] += velocity[i][k];
      }
    }
    // Keep the map centred.
    const centre = Array.from({ length: dims }, (_, k) => y.reduce((s, r) => s + r[k], 0) / n);
    y = y.map((r) => r.map((v, k) => v - centre[k]));
  }
  return { embedding: y, divergence, iterations };
}

// ---- UMAP -------------------------------------------------------------------------------------------------------------------------------

export interface UmapResult {
  embedding: Rows;
  epochs: number;
}

/** The curve 1 / (1 + a·d^(2b)) that comes closest to the target shape set by min_dist (1 up to it, then falling away exponentially). */
export function umapCurve(minDist: number, spread = 1): { a: number; b: number } {
  const xs = Array.from({ length: 300 }, (_, i) => (i + 1) * (spread * 3 / 300));
  const target = xs.map((v) => (v <= minDist ? 1 : Math.exp(-(v - minDist) / spread)));
  const loss = ([a, b]: number[]): number => (a <= 0 || b <= 0 ? 1e9 : xs.reduce((s, v, i) => s + (1 / (1 + a * v ** (2 * b)) - target[i]) ** 2, 0));
  const r = nelderMead(loss, [1.5, 0.9], { maxIterations: 600, tolerance: 1e-12, step: 0.3 });
  return { a: r.x[0], b: r.x[1] };
}

/** UMAP (McInnes, Healy and Melville): a fuzzy graph of each row's nearest neighbours, laid out in the plane by stochastic gradient descent so that neighbours attract and random pairs repel. */
export function umap(x: Rows, dims: number, options: { neighbours?: number; minDist?: number; epochs?: number; seed?: number } = {}): UmapResult {
  const n = x.length;
  const k = Math.max(2, Math.min(options.neighbours ?? 15, n - 1));
  const rand = seededRandom(options.seed ?? 1);
  // k nearest neighbours of every row, brute force.
  const neighbours: { index: number; dist: number }[][] = [];
  for (let i = 0; i < n; i++) {
    const all: { index: number; dist: number }[] = [];
    for (let j = 0; j < n; j++) if (j !== i) all.push({ index: j, dist: Math.sqrt(sq(x[i], x[j])) });
    all.sort((a, b) => a.dist - b.dist);
    neighbours.push(all.slice(0, k));
  }
  // Each row's membership strength to its neighbours: exp(−(d − ρ)/σ), σ chosen so the strengths add up to log2(k).
  const weights = new Map<number, number>();
  const key = (i: number, j: number): number => (i < j ? i * n + j : j * n + i);
  const directed: { i: number; j: number; w: number }[] = [];
  for (let i = 0; i < n; i++) {
    const rho = neighbours[i].find((q) => q.dist > 0)?.dist ?? 0;
    let lo = 0;
    let hi = Number.POSITIVE_INFINITY;
    let sigma = 1;
    const goal = Math.log2(k);
    for (let attempt = 0; attempt < 64; attempt++) {
      const s = neighbours[i].reduce((acc, q) => acc + Math.exp(-Math.max(0, q.dist - rho) / sigma), 0);
      if (Math.abs(s - goal) < 1e-5) break;
      if (s > goal) {
        hi = sigma;
        sigma = (lo + hi) / 2;
      } else {
        lo = sigma;
        sigma = hi === Number.POSITIVE_INFINITY ? sigma * 2 : (sigma + hi) / 2;
      }
    }
    for (const q of neighbours[i]) directed.push({ i, j: q.index, w: Math.exp(-Math.max(0, q.dist - rho) / sigma) });
  }
  // Symmetrize with the fuzzy union a + b − ab.
  const forward = new Map<number, number>();
  for (const e of directed) forward.set(e.i * n + e.j, e.w);
  for (const e of directed) {
    const back = forward.get(e.j * n + e.i) ?? 0;
    const w = e.w + back - e.w * back;
    weights.set(key(e.i, e.j), w);
  }
  const edges = [...weights].map(([code, w]) => ({ i: Math.floor(code / n), j: code % n, w })).filter((e) => e.w > 0.01);
  const { a, b } = umapCurve(options.minDist ?? 0.1);
  const epochs = options.epochs ?? (n <= 2000 ? 500 : 200);
  const y = pcaStart(x, dims, 5).map((r) => r.map((v) => v + 1e-3 * gaussian(rand)));
  const maxW = Math.max(...edges.map((e) => e.w), 1e-12);
  const clip = (v: number): number => Math.max(-4, Math.min(4, v));
  const nextAt = edges.map((e) => maxW / e.w);
  const every = edges.map((e) => maxW / e.w);
  for (let epoch = 0; epoch < epochs; epoch++) {
    const alpha = 1 - epoch / epochs;
    edges.forEach((e, idx) => {
      if (nextAt[idx] > epoch + 1) return;
      nextAt[idx] += every[idx];
      const yi = y[e.i];
      const yj = y[e.j];
      const d2 = sq(yi, yj);
      if (d2 > 0) {
        const coeff = (-2 * a * b * d2 ** (b - 1)) / (1 + a * d2 ** b);
        for (let c = 0; c < dims; c++) {
          const g = clip(coeff * (yi[c] - yj[c])) * alpha;
          yi[c] += g;
          yj[c] -= g;
        }
      }
      // Repel a few random rows.
      for (let r = 0; r < 5; r++) {
        const other = Math.floor(rand() * n);
        if (other === e.i) continue;
        const yo = y[other];
        const dd = sq(yi, yo);
        const coeff = dd > 0 ? (2 * b) / ((0.001 + dd) * (1 + a * dd ** b)) : 0;
        for (let c = 0; c < dims; c++) yi[c] += (dd > 0 ? clip(coeff * (yi[c] - yo[c])) : 4) * alpha;
      }
    });
  }
  return { embedding: y, epochs };
}

// ---- rows the method did not see --------------------------------------------------------------------------------------------------------

/** Where a row goes: the average of the embeddings of its nearest training rows, weighted by 1/distance (exactly the embedding of a training row it coincides with). */
export function placeRows(trainX: Rows, trainEmbedding: Rows, rows: Rows, neighbours = 5): Rows {
  const dims = trainEmbedding[0]?.length ?? 0;
  return rows.map((r) => {
    const nearest: { i: number; d: number }[] = [];
    for (let i = 0; i < trainX.length; i++) {
      const d = Math.sqrt(sq(r, trainX[i]));
      if (nearest.length < neighbours || d < nearest[nearest.length - 1].d) {
        nearest.push({ i, d });
        nearest.sort((a, b) => a.d - b.d);
        if (nearest.length > neighbours) nearest.pop();
      }
    }
    if (nearest.length === 0) return new Array<number>(dims).fill(0);
    if (nearest[0].d < 1e-12) return [...trainEmbedding[nearest[0].i]];
    const w = nearest.map((q) => 1 / q.d);
    const total = w.reduce((s, v) => s + v, 0);
    return Array.from({ length: dims }, (_, c) => nearest.reduce((s, q, t) => s + w[t] * trainEmbedding[q.i][c], 0) / total);
  });
}

