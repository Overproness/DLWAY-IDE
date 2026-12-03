// Simple baselines (M9, §4.7): a fixed battery trained on the same split as the experiment, so a reproduction has something to be better than. They are never part of the paper
// comparison. A majority-class score near 100% says the classes or the data are wrong before any network does.
//
// Everything is seeded. Logistic regression, the small network and the small CNN are TensorFlow.js; linear regression is solved exactly; the random forest is written here.

import type * as TF from "@tensorflow/tfjs";

export type BaselineModel = "majority" | "mean" | "logistic" | "linear" | "random_forest" | "mlp" | "logistic_pixels" | "cnn";

export const BASELINE_LABEL: Record<BaselineModel, string> = {
  majority: "Most common class",
  mean: "Training mean",
  logistic: "Logistic regression",
  linear: "Linear regression",
  random_forest: "Random forest (50 trees)",
  mlp: "Two-layer network",
  logistic_pixels: "Logistic regression on 8 × 8 pixels",
  cnn: "Two-layer CNN (5 epochs)",
};

export function baselinePlan(task: string): BaselineModel[] {
  if (task === "image_classification") return ["majority", "logistic_pixels", "cnn"];
  if (task === "tabular_regression") return ["mean", "linear", "random_forest"];
  return ["majority", "logistic", "random_forest", "mlp"];
}

export interface BaselineData {
  /** Normalised the way the experiment normalises (as the runtime prepares them). */
  x: number[][];
  /** As read: pixels on 0 to 1 for pictures. */
  values: number[][];
  y: number[];
  classes: string[];
  splits: { train: number[]; validation: number[]; test: number[] };
  /** Pictures: height, width, channels. */
  shape: number[];
}

export interface BaselineResult {
  model: BaselineModel;
  metrics: { name: string; value: number }[];
  trainRows: number;
  rows: number;
  note: string | null;
}

/** Rows used at most by the forest per tree and by the CNN on the CPU; more is subsampled, and said. */
export const BASELINE_CAP = 20_000;

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(values: readonly number[], random: () => number): number[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function classificationMetrics(actual: number[], predicted: number[], classes: number): { name: string; value: number }[] {
  const correct = actual.filter((a, i) => a === predicted[i]).length;
  let f1 = 0;
  for (let k = 0; k < classes; k++) {
    const tp = actual.filter((a, i) => a === k && predicted[i] === k).length;
    const support = actual.filter((a) => a === k).length, said = predicted.filter((p) => p === k).length;
    f1 += support + said ? (2 * tp) / (support + said) : 0;
  }
  return [{ name: "accuracy", value: correct / actual.length }, { name: "macro_f1", value: f1 / classes }];
}

export function regressionMetrics(actual: number[], predicted: number[]): { name: string; value: number }[] {
  const n = actual.length;
  return [
    { name: "mse", value: actual.reduce((sum, a, i) => sum + (a - predicted[i]) ** 2, 0) / n },
    { name: "mae", value: actual.reduce((sum, a, i) => sum + Math.abs(a - predicted[i]), 0) / n },
  ];
}

const argmax = (values: ArrayLike<number>) => {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
};

// ── Linear regression, solved exactly ──

export function linearFit(rows: number[][], y: number[]): (row: number[]) => number {
  const d = rows[0].length + 1;
  const a = Array.from({ length: d }, () => new Float64Array(d + 1));
  rows.forEach((row, n) => {
    for (let i = 0; i < d; i++) {
      const xi = i < d - 1 ? row[i] : 1;
      for (let j = i; j < d; j++) a[i][j] += xi * (j < d - 1 ? row[j] : 1);
      a[i][d] += xi * y[n];
    }
  });
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < i; j++) a[i][j] = a[j][i];
    a[i][i] += 1e-8 * (a[i][i] || 1); // a column that repeats another does not make the system unsolvable
  }
  for (let col = 0; col < d; col++) {
    let pivot = col;
    for (let r = col + 1; r < d; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    if (Math.abs(a[col][col]) < 1e-12) continue;
    for (let r = 0; r < d; r++) {
      if (r === col) continue;
      const factor = a[r][col] / a[col][col];
      if (factor) for (let j = col; j <= d; j++) a[r][j] -= factor * a[col][j];
    }
  }
  const weights = Array.from({ length: d }, (_, i) => (Math.abs(a[i][i]) < 1e-12 ? 0 : a[i][d] / a[i][i]));
  return (row) => row.reduce((sum, v, i) => sum + v * weights[i], weights[d - 1]);
}

// ── Random forest ──

type Node = { value: number } | { feature: number; at: number; left: Node; right: Node };

function buildTree(rows: number[][], y: number[], index: number[], classes: number, depth: number, features: number, random: () => number): Node {
  const classification = classes > 0;
  const leaf = (): Node => {
    if (!classification) return { value: index.reduce((sum, i) => sum + y[i], 0) / index.length };
    const counts = new Array(classes).fill(0);
    for (const i of index) counts[y[i]]++;
    return { value: argmax(counts) };
  };
  if (depth >= 12 || index.length < 2 || index.every((i) => y[i] === y[index[0]])) return leaf();
  const all = Array.from({ length: rows[0].length }, (_, i) => i);
  const picked = shuffled(all, random).slice(0, features);
  let best: { score: number; feature: number; at: number } | null = null;
  for (const feature of picked) {
    const sorted = [...index].sort((a, b) => rows[a][feature] - rows[b][feature]);
    const n = sorted.length;
    if (classification) {
      const right = new Array(classes).fill(0), left = new Array(classes).fill(0);
      for (const i of sorted) right[y[i]]++;
      let leftSquares = 0, rightSquares = right.reduce((sum, c) => sum + c * c, 0);
      for (let k = 0; k < n - 1; k++) {
        const label = y[sorted[k]];
        leftSquares += 2 * left[label] + 1;
        rightSquares -= 2 * right[label] - 1;
        left[label]++;
        right[label]--;
        if (rows[sorted[k]][feature] === rows[sorted[k + 1]][feature]) continue;
        const score = -(leftSquares / (k + 1) + rightSquares / (n - k - 1)); // weighted Gini, up to a constant
        if (!best || score < best.score) best = { score, feature, at: (rows[sorted[k]][feature] + rows[sorted[k + 1]][feature]) / 2 };
      }
    } else {
      let leftSum = 0;
      const total = sorted.reduce((sum, i) => sum + y[i], 0);
      for (let k = 0; k < n - 1; k++) {
        leftSum += y[sorted[k]];
        if (rows[sorted[k]][feature] === rows[sorted[k + 1]][feature]) continue;
        const score = -(leftSum ** 2 / (k + 1) + (total - leftSum) ** 2 / (n - k - 1)); // squared error, up to a constant
        if (!best || score < best.score) best = { score, feature, at: (rows[sorted[k]][feature] + rows[sorted[k + 1]][feature]) / 2 };
      }
    }
  }
  if (!best) return leaf();
  const { feature, at } = best;
  const left = index.filter((i) => rows[i][feature] <= at), right = index.filter((i) => rows[i][feature] > at);
  if (!left.length || !right.length) return leaf();
  return { feature, at, left: buildTree(rows, y, left, classes, depth + 1, features, random), right: buildTree(rows, y, right, classes, depth + 1, features, random) };
}

const walk = (node: Node, row: number[]): number => ("value" in node ? node.value : walk(row[node.feature] <= node.at ? node.left : node.right, row));

/** `classes` 0 for regression. */
export function forestFit(rows: number[][], y: number[], classes: number, seed: number, trees = 50): (row: number[]) => number {
  const random = seededRandom(seed);
  const d = rows[0].length;
  const features = Math.max(1, classes > 0 ? Math.round(Math.sqrt(d)) : Math.round(d / 3));
  const size = Math.min(rows.length, BASELINE_CAP);
  const forest = Array.from({ length: trees }, () => buildTree(rows, y, Array.from({ length: size }, () => Math.floor(random() * rows.length)), classes, 0, features, random));
  return (row) => {
    if (classes === 0) return forest.reduce((sum, tree) => sum + walk(tree, row), 0) / forest.length;
    const votes = new Array(classes).fill(0);
    for (const tree of forest) votes[walk(tree, row)]++;
    return argmax(votes);
  };
}

// ── TensorFlow.js ──

/** Minibatches in a seeded order, one epoch after another, until the steps are done. */
async function train(tf: typeof TF, model: TF.LayersModel, x: TF.Tensor, y: TF.Tensor, epochs: number, batch: number, seed: number, cancelled: () => boolean) {
  const n = x.shape[0] as number;
  const random = seededRandom(seed);
  for (let epoch = 0; epoch < epochs; epoch++) {
    if (cancelled()) throw new Error("CANCELLED");
    const order = tf.tensor1d(shuffled(Array.from({ length: n }, (_, i) => i), random), "int32");
    const bx = tf.gather(x, order), by = tf.gather(y, order);
    try {
      await model.fit(bx, by, { epochs: 1, batchSize: batch, shuffle: false, verbose: 0, yieldEvery: "batch" });
    } finally {
      tf.dispose([order, bx, by]);
    }
  }
}

async function neural(tf: typeof TF, kind: "logistic" | "mlp" | "cnn", inputs: number[][], y: number[], classes: number, shape: number[], train_: number[], test: number[], seed: number, cancelled: () => boolean): Promise<number[]> {
  const init = (offset: number) => tf.initializers.glorotUniform({ seed: seed + offset });
  const model = tf.sequential();
  if (kind === "logistic") model.add(tf.layers.dense({ units: classes, activation: "softmax", kernelInitializer: init(1), inputShape: shape }));
  else if (kind === "mlp") {
    model.add(tf.layers.dense({ units: 64, activation: "relu", kernelInitializer: init(1), inputShape: shape }));
    model.add(tf.layers.dense({ units: 64, activation: "relu", kernelInitializer: init(2) }));
    model.add(tf.layers.dense({ units: classes, activation: "softmax", kernelInitializer: init(3) }));
  } else {
    model.add(tf.layers.conv2d({ filters: 16, kernelSize: 3, padding: "same", activation: "relu", kernelInitializer: init(1), inputShape: shape }));
    model.add(tf.layers.maxPooling2d({ poolSize: 2 }));
    model.add(tf.layers.conv2d({ filters: 32, kernelSize: 3, padding: "same", activation: "relu", kernelInitializer: init(2) }));
    model.add(tf.layers.maxPooling2d({ poolSize: 2 }));
    model.add(tf.layers.flatten());
    model.add(tf.layers.dense({ units: classes, activation: "softmax", kernelInitializer: init(3) }));
  }
  const optimizer = tf.train.adam(kind === "logistic" ? 0.05 : 0.001);
  model.compile({ optimizer, loss: "categoricalCrossentropy" });
  const tensor = (index: number[]) => tf.tensor(index.flatMap((i) => inputs[i]), [index.length, ...shape]);
  const x = tensor(train_), targets = tf.tidy(() => tf.oneHot(tf.tensor1d(train_.map((i) => y[i]), "int32"), classes));
  const testX = tensor(test);
  try {
    // About 2,000 steps for the small models, whatever the size of the data (at most 200 passes); the CNN gets its five epochs.
    const batch = kind === "logistic" ? 128 : kind === "mlp" ? 32 : 64;
    const epochs = kind === "cnn" ? 5 : Math.max(1, Math.min(200, Math.round(2000 / Math.ceil(train_.length / batch))));
    await train(tf, model, x, targets as TF.Tensor, epochs, batch, seed, cancelled);
    const output = model.predict(testX, { batchSize: 256 }) as TF.Tensor;
    const scores = (await output.array()) as number[][];
    output.dispose();
    return scores.map(argmax);
  } finally {
    tf.dispose([x, targets, testX]);
    model.dispose();
    optimizer.dispose();
  }
}

/** Mean-pooled to at most 8 × 8, then standardised by the training rows. */
export function downsample(values: number[][], shape: number[], train_: number[]): { x: number[][]; width: number } {
  const [h, w, c] = shape, oh = Math.min(8, h), ow = Math.min(8, w);
  const small = values.map((row) => {
    const out = new Array(oh * ow * c).fill(0), seen = new Array(oh * ow).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const at = Math.floor((y * oh) / h) * ow + Math.floor((x * ow) / w);
      seen[at]++;
      for (let k = 0; k < c; k++) out[at * c + k] += row[(y * w + x) * c + k];
    }
    return out.map((v, i) => v / seen[Math.floor(i / c)]);
  });
  const width = oh * ow * c;
  const mean = new Array(width).fill(0), scale = new Array(width).fill(0);
  for (const i of train_) for (let j = 0; j < width; j++) mean[j] += small[i][j] / train_.length;
  for (const i of train_) for (let j = 0; j < width; j++) scale[j] += (small[i][j] - mean[j]) ** 2 / train_.length;
  return { x: small.map((row) => row.map((v, j) => (v - mean[j]) / (Math.sqrt(scale[j]) || 1))), width };
}

export async function runBaseline(tf: typeof TF, model: BaselineModel, data: BaselineData, evaluationSplit: "test" | "validation", seed: number, cancelled: () => boolean = () => false): Promise<BaselineResult> {
  const test = data.splits[evaluationSplit];
  let train_ = data.splits.train;
  let note: string | null = null;
  const actual = test.map((i) => data.y[i]);
  const classes = data.classes.length;
  const take = (cap: number, why: string) => {
    if (train_.length <= cap) return;
    train_ = shuffled(train_, seededRandom(seed + 11)).slice(0, cap);
    note = `Trained on a seeded sample of ${cap.toLocaleString("en-US")} training rows: ${why}.`;
  };
  let predicted: number[];
  if (model === "majority") {
    const counts = new Array(classes).fill(0);
    for (const i of train_) counts[data.y[i]]++;
    predicted = test.map(() => argmax(counts));
  } else if (model === "mean") {
    const mean = train_.reduce((sum, i) => sum + data.y[i], 0) / train_.length;
    predicted = test.map(() => mean);
  } else if (model === "linear") {
    if (data.x[0].length > 1000) throw new Error("Linear regression is not run on more than 1,000 columns here.");
    const predict = linearFit(train_.map((i) => data.x[i]), train_.map((i) => data.y[i]));
    predicted = test.map((i) => predict(data.x[i]));
  } else if (model === "random_forest") {
    if (train_.length > BASELINE_CAP) note = `Each tree is drawn from ${BASELINE_CAP.toLocaleString("en-US")} of the training rows.`;
    const predict = forestFit(train_.map((i) => data.x[i]), train_.map((i) => data.y[i]), classes, seed);
    predicted = test.map((i) => predict(data.x[i]));
  } else if (model === "logistic_pixels") {
    const small = downsample(data.values, data.shape, train_);
    predicted = await neural(tf, "logistic", small.x, data.y, classes, [small.width], train_, test, seed, cancelled);
  } else if (model === "cnn") {
    if (tf.getBackend() === "cpu") take(BASELINE_CAP, "the CNN on the CPU is slow; choose the GPU device for all of them");
    predicted = await neural(tf, "cnn", data.x, data.y, classes, data.shape, train_, test, seed, cancelled);
  } else {
    predicted = await neural(tf, model, data.x, data.y, classes, [data.x[0].length], train_, test, seed, cancelled);
  }
  return { model, metrics: classes > 0 ? classificationMetrics(actual, predicted, classes) : regressionMetrics(actual, predicted), trainRows: train_.length, rows: test.length, note };
}
