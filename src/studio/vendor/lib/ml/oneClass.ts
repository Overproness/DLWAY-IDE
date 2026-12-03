// Anomaly detection by learning what normal looks like: a one-class SVM (Schölkopf's ν-formulation with an RBF kernel, solved by SMO) and an autoencoder (a small network that is taught to reproduce its input
// through a narrow middle layer, so it reproduces ordinary rows well and unusual ones badly). Both give a score where higher is more unusual.
import { seededRandom } from "../stats/optimize";
import { normalInv } from "../stats/special";

type Points = readonly (readonly number[])[];

const sqDist = (a: readonly number[], b: readonly number[]): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return s;
};

// ---- one-class SVM ----------------------------------------------------------------------------------------------------------------------

export interface OneClassSvm {
  gamma: number;
  nu: number;
  /** The support vectors and their weights α (each between 0 and 1; they add up to ν × the rows fitted). */
  vectors: number[][];
  alphas: number[];
  rho: number;
  iterations: number;
}

/** ν bounds the share of rows outside the boundary (and is a lower bound on the share of support vectors). γ is the RBF width: "scale" is 1 / (columns × variance), as scikit-learn's default. */
export function fitOneClassSvm(points: Points, options: { nu?: number; gamma?: number; maxIterations?: number; tolerance?: number } = {}): OneClassSvm {
  const n = points.length;
  if (n < 5) throw new Error("A one-class SVM needs at least 5 rows.");
  const nu = Math.min(0.99, Math.max(0.001, options.nu ?? 0.1));
  const dims = points[0].length;
  const mean = Array.from({ length: dims }, (_, j) => points.reduce((s, p) => s + p[j], 0) / n);
  const variance = points.reduce((s, p) => s + p.reduce((t, v, j) => t + (v - mean[j]) ** 2, 0), 0) / (n * dims);
  const gamma = options.gamma && options.gamma > 0 ? options.gamma : 1 / (dims * Math.max(variance, 1e-12));
  // The kernel matrix (n² numbers: the rows are capped by the caller).
  const K: Float64Array[] = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) K[i][j] = K[j][i] = Math.exp(-gamma * sqDist(points[i], points[j]));
  // Minimize ½ αᵀKα with 0 ≤ α ≤ 1 and Σα = νn: start with the first νn at the upper bound.
  const alpha = new Float64Array(n);
  let left = nu * n;
  for (let i = 0; i < n && left > 0; i++) {
    alpha[i] = Math.min(1, left);
    left -= alpha[i];
  }
  const G = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += K[i][j] * alpha[j];
    G[i] = s;
  }
  const tolerance = options.tolerance ?? 1e-4;
  const maxIterations = options.maxIterations ?? 100 * n;
  let iterations = 0;
  for (; iterations < maxIterations; iterations++) {
    // The pair that violates the optimality conditions most: raise the lowest gradient that can still go up, lower the highest that can still go down.
    let i = -1;
    let j = -1;
    let gMin = Infinity;
    let gMax = -Infinity;
    for (let t = 0; t < n; t++) {
      if (alpha[t] < 1 - 1e-12 && G[t] < gMin) {
        gMin = G[t];
        i = t;
      }
      if (alpha[t] > 1e-12 && G[t] > gMax) {
        gMax = G[t];
        j = t;
      }
    }
    if (i < 0 || j < 0 || gMax - gMin < tolerance) break;
    const curvature = Math.max(K[i][i] + K[j][j] - 2 * K[i][j], 1e-12);
    let delta = (G[j] - G[i]) / curvature;
    delta = Math.min(delta, 1 - alpha[i], alpha[j]);
    alpha[i] += delta;
    alpha[j] -= delta;
    for (let t = 0; t < n; t++) G[t] += delta * (K[t][i] - K[t][j]);
  }
  // ρ: the gradient at the free support vectors (0 < α < 1), else the midpoint of the bounds.
  const free: number[] = [];
  for (let t = 0; t < n; t++) if (alpha[t] > 1e-9 && alpha[t] < 1 - 1e-9) free.push(G[t]);
  let rho: number;
  if (free.length > 0) rho = free.reduce((a, b) => a + b, 0) / free.length;
  else {
    let upper = Infinity;
    let lower = -Infinity;
    for (let t = 0; t < n; t++) {
      if (alpha[t] >= 1 - 1e-9) lower = Math.max(lower, G[t]);
      else upper = Math.min(upper, G[t]);
    }
    rho = (upper + lower) / 2;
  }
  const keep = Array.from({ length: n }, (_, t) => t).filter((t) => alpha[t] > 1e-9);
  return { gamma, nu, vectors: keep.map((t) => [...points[t]]), alphas: keep.map((t) => alpha[t]), rho, iterations };
}

/** How far outside the boundary a row is: ρ − Σ α k(x, vector). Above 0 is an outlier; the more it is, the more unusual. */
export function oneClassScores(model: OneClassSvm, points: Points): number[] {
  return points.map((p) => {
    let s = 0;
    for (let v = 0; v < model.vectors.length; v++) s += model.alphas[v] * Math.exp(-model.gamma * sqDist(p, model.vectors[v]));
    return model.rho - s;
  });
}

// ---- autoencoder ------------------------------------------------------------------------------------------------------------------------

export interface Autoencoder {
  inputs: number;
  hidden: number;
  /** hidden × inputs, then hidden biases; inputs × hidden, then output biases. */
  w1: number[][];
  b1: number[];
  w2: number[][];
  b2: number[];
  /** The training error (mean squared reconstruction error) after the last epoch. */
  loss: number;
  epochs: number;
}

/** A one-hidden-layer autoencoder (tanh in the middle, linear out), trained by full-batch Adam on rows already standardized. */
export function fitAutoencoder(points: Points, options: { hidden?: number; epochs?: number; learningRate?: number; seed?: number } = {}): Autoencoder {
  const n = points.length;
  const d = points[0]?.length ?? 0;
  if (n < 5 || d < 2) throw new Error("An autoencoder needs at least 5 rows and 2 columns.");
  const hidden = Math.max(1, Math.min(options.hidden ?? Math.max(1, Math.ceil(d / 2)), d - 1 || 1));
  const epochs = Math.max(1, Math.trunc(options.epochs ?? 300));
  const lr = options.learningRate ?? 0.01;
  const rand = seededRandom(options.seed ?? 1);
  const gauss = (): number => normalInv(Math.min(Math.max(rand(), 1e-12), 1 - 1e-12));
  const init = (rows: number, cols: number, scale: number): number[][] => Array.from({ length: rows }, () => Array.from({ length: cols }, () => gauss() * scale));
  const w1 = init(hidden, d, Math.sqrt(1 / d));
  const b1 = new Array<number>(hidden).fill(0);
  const w2 = init(d, hidden, Math.sqrt(1 / hidden));
  const b2 = new Array<number>(d).fill(0);
  // Adam state for each parameter array, flattened.
  const params: number[][] = [...w1, b1, ...w2, b2];
  const m = params.map((p) => new Array<number>(p.length).fill(0));
  const v = params.map((p) => new Array<number>(p.length).fill(0));
  let loss = 0;
  for (let epoch = 1; epoch <= epochs; epoch++) {
    const grads = params.map((p) => new Array<number>(p.length).fill(0));
    loss = 0;
    for (const x of points) {
      const h = w1.map((row, k) => Math.tanh(row.reduce((s, wv, j) => s + wv * x[j], b1[k])));
      const out = w2.map((row, j) => row.reduce((s, wv, k) => s + wv * h[k], b2[j]));
      const err = out.map((o, j) => o - x[j]);
      loss += err.reduce((s, e) => s + e * e, 0) / d;
      const dOut = err.map((e) => (2 * e) / (d * n));
      const dH = new Array<number>(hidden).fill(0);
      for (let j = 0; j < d; j++) {
        for (let k = 0; k < hidden; k++) {
          grads[hidden + 1 + j][k] += dOut[j] * h[k];
          dH[k] += dOut[j] * w2[j][k];
        }
        grads[hidden + 1 + d][j] += dOut[j];
      }
      for (let k = 0; k < hidden; k++) {
        const dz = dH[k] * (1 - h[k] * h[k]);
        for (let j = 0; j < d; j++) grads[k][j] += dz * x[j];
        grads[hidden][k] += dz;
      }
    }
    loss /= n;
    for (let a = 0; a < params.length; a++) {
      for (let i = 0; i < params[a].length; i++) {
        m[a][i] = 0.9 * m[a][i] + 0.1 * grads[a][i];
        v[a][i] = 0.999 * v[a][i] + 0.001 * grads[a][i] ** 2;
        params[a][i] -= (lr * (m[a][i] / (1 - 0.9 ** epoch))) / (Math.sqrt(v[a][i] / (1 - 0.999 ** epoch)) + 1e-8);
      }
    }
  }
  return { inputs: d, hidden, w1, b1, w2, b2, loss, epochs };
}

/** The mean squared error of rebuilding each row: higher is more unusual. */
export function reconstructionErrors(model: Autoencoder, points: Points): number[] {
  return points.map((x) => {
    const h = model.w1.map((row, k) => Math.tanh(row.reduce((s, w, j) => s + w * x[j], model.b1[k])));
    const out = model.w2.map((row, j) => row.reduce((s, w, k) => s + w * h[k], model.b2[j]));
    return out.reduce((s, o, j) => s + (o - x[j]) ** 2, 0) / model.inputs;
  });
}
