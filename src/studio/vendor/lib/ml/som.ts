// Self-organizing map (Kohonen): a grid of nodes, each holding a point in the data's space. Rows are shown to the map one at a time; the closest node (the best-matching unit) and its neighbours on the
// grid move toward the row, by less and in a smaller neighbourhood as training goes on. Rows that are alike end up on nodes that are near each other on the grid, so the grid is a map of the data.
import { seededRandom } from "../stats/optimize";

export interface SomModel {
  width: number;
  height: number;
  /** One weight vector per node, row by row (node = y × width + x). */
  weights: number[][];
}

export interface SomResult extends SomModel {
  /** The mean distance from a row to its best-matching node. */
  quantizationError: number;
  /** The share of rows whose two closest nodes are not next to each other on the grid (0 is a well-folded map). */
  topographicError: number;
  /** The best-matching node of each row. */
  labels: number[];
  epochs: number;
}

const sq = (a: readonly number[], b: readonly number[]): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return s;
};

export function bestMatchingUnit(model: Pick<SomModel, "weights">, point: readonly number[]): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < model.weights.length; i++) {
    const d = sq(model.weights[i], point);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** The two closest nodes of a row, closest first. */
function twoClosest(model: Pick<SomModel, "weights">, point: readonly number[]): [number, number] {
  let first = 0;
  let second = 1;
  let d1 = Infinity;
  let d2 = Infinity;
  for (let i = 0; i < model.weights.length; i++) {
    const d = sq(model.weights[i], point);
    if (d < d1) {
      second = first;
      d2 = d1;
      first = i;
      d1 = d;
    } else if (d < d2) {
      second = i;
      d2 = d;
    }
  }
  return [first, second];
}

export function trainSom(points: readonly number[][], options: { width?: number; height?: number; epochs?: number; learningRate?: number; seed?: number } = {}): SomResult {
  const width = Math.max(1, Math.trunc(options.width ?? 4));
  const height = Math.max(1, Math.trunc(options.height ?? 4));
  if (points.length < 2) throw new Error("A map needs at least 2 rows.");
  const nodes = width * height;
  if (nodes < 2) throw new Error("A map needs at least 2 nodes.");
  const rand = seededRandom(options.seed ?? 1);
  const epochs = Math.max(1, Math.trunc(options.epochs ?? 50));
  const lr0 = options.learningRate ?? 0.5;
  // Start from rows picked at random.
  const weights = Array.from({ length: nodes }, () => [...points[Math.floor(rand() * points.length)]]);
  const model: SomModel = { width, height, weights };
  const order = points.map((_, i) => i);
  const total = epochs * points.length;
  const sigma0 = Math.max(width, height) / 2;
  let step = 0;
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const r of order) {
      const progress = step / total;
      const lr = lr0 * (1 - progress) + 0.01;
      const sigma = 0.5 + (sigma0 - 0.5) * (1 - progress);
      const p = points[r];
      const bmu = bestMatchingUnit(model, p);
      const bx = bmu % width;
      const by = Math.floor(bmu / width);
      for (let n = 0; n < nodes; n++) {
        const dx = (n % width) - bx;
        const dy = Math.floor(n / width) - by;
        const h = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        if (h < 1e-3) continue;
        const w = weights[n];
        for (let k = 0; k < w.length; k++) w[k] += lr * h * (p[k] - w[k]);
      }
      step++;
    }
  }
  const labels = points.map((p) => bestMatchingUnit(model, p));
  const quantizationError = points.reduce((s, p, i) => s + Math.sqrt(sq(p, weights[labels[i]])), 0) / points.length;
  let misfolded = 0;
  for (const p of points) {
    const [a, b] = twoClosest(model, p);
    const adjacent = Math.abs((a % width) - (b % width)) <= 1 && Math.abs(Math.floor(a / width) - Math.floor(b / width)) <= 1;
    if (!adjacent) misfolded++;
  }
  return { ...model, quantizationError, topographicError: misfolded / points.length, labels, epochs };
}

/** For each node, the mean distance between its weights and its neighbours' on the grid: high values are borders between groups of alike rows. */
export function uMatrix(model: Pick<SomModel, "width" | "height" | "weights">): number[] {
  return model.weights.map((w, n) => {
    const x = n % model.width;
    const y = Math.floor(n / model.width);
    const near: number[] = [];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && nx < model.width && ny >= 0 && ny < model.height) near.push(Math.sqrt(sq(w, model.weights[ny * model.width + nx])));
    }
    return near.length ? near.reduce((a, b) => a + b, 0) / near.length : 0;
  });
}
