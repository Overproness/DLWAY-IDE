// Kernel SHAP: SHAP values for ANY model that can be asked for a number per row, by asking it about rows with some features hidden. A hidden feature
// takes the value it has in a background row, and the answers are averaged over the background rows. Weighted least squares over many such
// coalitions of features, with the Shapley kernel as the weights, gives each feature a value (Lundberg and Lee, "A unified approach to interpreting
// model predictions"). With few features every coalition is tried and the result is exact for that background; with many, coalitions are sampled and
// the result is an estimate that improves with more samples.
//
// The model is just a function of rows, so a neural network (predicted in a worker), a k-nearest-neighbours model and a kernel SVM all go through here.

import type { EncodedCell } from "../classical/types";
import { makeRandom, shuffleInPlace } from "./random";

export type RowFunction = (rows: EncodedCell[][]) => number[] | Promise<number[]>;

export interface KernelShapOptions {
  /** Coalitions to try. All of them when there are fewer than this. */
  samples?: number;
  seed: number;
  signal?: AbortSignal;
  /** Called after each block of explained rows. */
  onProgress?: (done: number, total: number) => void;
  /** Rows asked of the model in one call; a model that is slow to start (a neural network in a worker) wants this large. */
  batch?: number;
}

/** Predictions are asked for in batches about this big, so memory stays bounded however many coalitions there are. */
const BATCH = 4000;

function binomial(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

/** The default number of coalitions: enough for a stable estimate, and every coalition when there are few features. */
export function defaultSamples(featureCount: number): number {
  return Math.min(2 ** featureCount - 2, 2 * featureCount + 2048);
}

export interface Coalition {
  mask: boolean[];
  weight: number;
}

/** The coalitions to try, each with its weight: all of them (exact kernel weights) when they are few enough, else a sample, in complementary pairs. */
export function coalitionsFor(featureCount: number, samples: number, seed: number): Coalition[] {
  const M = featureCount;
  const total = 2 ** M - 2;
  const out: Coalition[] = [];
  if (total <= samples) {
    for (let bits = 1; bits <= total; bits++) {
      const mask = Array.from({ length: M }, (_, j) => ((bits >> j) & 1) === 1);
      const size = mask.filter(Boolean).length;
      out.push({ mask, weight: (M - 1) / (binomial(M, size) * size * (M - size)) });
    }
    return out;
  }
  // Sampled: a coalition of size s is drawn with the probability the Shapley kernel gives that size, so each one counts the same. Drawn with its
  // complement, which halves the variance.
  const random = makeRandom(seed);
  const sizes = Array.from({ length: Math.floor(M / 2) }, (_, i) => i + 1);
  const sizeWeight = (s: number): number => ((M - 1) / (s * (M - s))) * (s === M - s ? 1 : 2);
  const totalWeight = sizes.reduce((a, s) => a + sizeWeight(s), 0);
  const pick = (): number => {
    let r = random() * totalWeight;
    for (const s of sizes) {
      r -= sizeWeight(s);
      if (r <= 0) return s;
    }
    return sizes[sizes.length - 1];
  };
  while (out.length < samples) {
    const size = pick();
    const chosen = new Set(shuffleInPlace(Array.from({ length: M }, (_, j) => j), random).slice(0, size));
    const mask = Array.from({ length: M }, (_, j) => chosen.has(j));
    out.push({ mask, weight: 1 });
    if (size !== M - size && out.length < samples) out.push({ mask: mask.map((b) => !b), weight: 1 });
  }
  return out;
}

/** Solves A x = b by Gaussian elimination with partial pivoting. A tiny ridge keeps a near-singular system (a feature that never matters) solvable. */
export function solveSymmetric(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row.map((v, j) => (i === j ? v + 1e-10 : v)), b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const d = M[col][col];
    if (Math.abs(d) < 1e-300) continue;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / d;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = Math.abs(M[r][r]) < 1e-300 ? 0 : s / M[r][r];
  }
  return x;
}

/** The average of f over each consecutive group of `groupSize` rows, asked for in bounded batches. */
async function meanOver(f: RowFunction, rows: EncodedCell[][], groupSize: number, batch: number, signal?: AbortSignal): Promise<number[]> {
  const sums: number[] = new Array(Math.ceil(rows.length / groupSize)).fill(0);
  const step = Math.max(groupSize, batch - (batch % groupSize));
  for (let start = 0; start < rows.length; start += step) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const out = await f(rows.slice(start, start + step));
    for (let i = 0; i < out.length; i++) sums[Math.floor((start + i) / groupSize)] += out[i];
  }
  return sums.map((s) => s / groupSize);
}

export interface KernelShapRows {
  base: number;
  values: number[][];
  predictions: number[];
}

/** SHAP values of every row in `rows` for the function `f`, against `background` rows. Returns the base value (the average of f over the background),
 *  one value per feature per row, and f's own answer for each row. */
export async function kernelShap(f: RowFunction, rows: readonly EncodedCell[][], background: readonly EncodedCell[][], options: KernelShapOptions): Promise<KernelShapRows> {
  const M = rows[0]?.length ?? background[0]?.length ?? 0;
  const B = background.length;
  if (M === 0 || B === 0) throw new Error("Kernel SHAP needs at least one feature and one background row.");
  const batch = options.batch ?? BATCH;
  const base = (await meanOver(f, background as EncodedCell[][], 1, batch, options.signal)).reduce((a, b) => a + b, 0) / B;
  const predictions = await meanOver(f, rows as EncodedCell[][], 1, batch, options.signal);
  const coalitions = M > 1 ? coalitionsFor(M, options.samples ?? defaultSamples(M), options.seed) : [];

  const values: number[][] = [];
  if (M === 1) {
    rows.forEach((_, r) => values.push([predictions[r] - base]));
    options.onProgress?.(rows.length, rows.length);
    return { base, values, predictions };
  }
  // Several rows go to the model in one call when they fit, because for a neural network every call starts a worker.
  const perBlock = Math.max(1, Math.floor(batch / (coalitions.length * B)));
  for (let first = 0; first < rows.length; first += perBlock) {
    const block = rows.slice(first, first + perBlock);
    // The average answer with only a coalition's features known: every background row, with the coalition's features taken from x.
    const masked: EncodedCell[][] = [];
    for (const x of block) for (const c of coalitions) for (const b of background) masked.push(x.map((v, j) => (c.mask[j] ? v : b[j])));
    const answers = await meanOver(f, masked, B, batch, options.signal);

    block.forEach((_, i) => {
      const fx = predictions[first + i];
      const y = answers.slice(i * coalitions.length, (i + 1) * coalitions.length);
      // Weighted least squares with the sum fixed: phi[M-1] = (fx - base) - sum of the others, so M-1 unknowns remain.
      const n = M - 1;
      const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
      const rhs = new Array<number>(n).fill(0);
      coalitions.forEach((c, k) => {
        const last = c.mask[M - 1] ? 1 : 0;
        const target = y[k] - base - last * (fx - base);
        const u = c.mask.slice(0, n).map((on) => (on ? 1 : 0) - last);
        for (let a = 0; a < n; a++) {
          rhs[a] += c.weight * u[a] * target;
          for (let b = 0; b < n; b++) A[a][b] += c.weight * u[a] * u[b];
        }
      });
      const phi = solveSymmetric(A, rhs);
      phi.push(fx - base - phi.reduce((a, b) => a + b, 0));
      values.push(phi);
    });
    options.onProgress?.(Math.min(rows.length, first + block.length), rows.length);
  }
  return { base, values, predictions };
}
