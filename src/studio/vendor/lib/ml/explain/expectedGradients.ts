// Expected gradients: SHAP values for a neural network from its own gradients (Erion et al., "Improving performance of deep learning models with
// axiomatic attribution priors"; the method behind the shap library's GradientExplainer). For a row x and a background row b, walk the straight line from
// b to x. The gradient of the network's answer along that line, times how far each feature moves, adds up to f(x) - f(b), and averaging over many b and many
// points on the line gives each feature its share of f(x) minus the average answer. It is an estimate, close to the Shapley values when features act
// independently, and it costs a gradient per sample where Kernel SHAP costs a prediction per coalition: for a network with many inputs it is far faster.
//
// The walk runs in the TF.js worker next to the network (tf.grad), one chunk of rows at a time; only the finished attributions come back.

import type { ModelArtifactFile } from "../modelArtifact";
import { runInTfjsWorker } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import type { ShapPreset } from "./types";

/** Points on the line per row, by the Detail setting. The line is cut into this many equal parts and one point is drawn from each, which makes the
 *  estimate steadier than the same number of random points. */
export const GRADIENT_SAMPLES: Record<ShapPreset, number> = { quick: 100, standard: 200, thorough: 400 };

/** (row, point) pairs whose gradients are taken in one go: bounds the worker's memory however many rows are explained. */
const PAIRS_PER_CHUNK = 20_000;

// Plain JavaScript run by the worker. The generator is the same mulberry32 as ./random.ts, so a seed gives the same walk every time.
export const EXPECTED_GRADIENTS_SCRIPT = `
const p = dlway.payload;
const rows = p.rows;
const background = p.background;
const S = p.samples;
const F = rows[0].length;
const B = background.length;
const classIndex = p.classIndex;
const headIndex = p.headIndex || 0;
const model = await dlway.loadModelArtifact(p.artifact);

let state = (Math.trunc(p.seed) >>> 0) || 1;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const shuffle = (items) => {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const t = items[i];
    items[i] = items[j];
    items[j] = t;
  }
  return items;
};

// The number being explained: the chance of one class (a single sigmoid unit is the chance of the second class), or a predicted number.
const explained = (z) => {
  const out = model.predict(z);
  const outs = Array.isArray(out) ? out : [out];
  const head = outs[headIndex];
  if (!head) throw new Error("The model has no output number " + headIndex + ".");
  if (head.shape[1] === 1) return classIndex === 0 ? tf.sub(1, head) : head;
  return head.slice([0, classIndex < 0 ? 0 : classIndex], [-1, 1]);
};
const valuesOf = async (xs) => {
  const all = [];
  for (let i = 0; i < xs.length; i += 5000) {
    const t = tf.tidy(() => explained(tf.tensor2d(xs.slice(i, i + 5000))).reshape([-1]));
    const data = await t.data();
    t.dispose();
    for (let k = 0; k < data.length; k++) all.push(data[k]);
  }
  return all;
};

const predictions = await valuesOf(rows);
const backgroundValues = await valuesOf(background);
dlway.reportMetrics({ kind: "values", predictions, backgroundValues });

const grad = tf.grad((z) => explained(z).sum());
const perChunk = Math.max(1, Math.floor(p.pairsPerChunk / S));
for (let start = 0; start < rows.length; start += perChunk) {
  const end = Math.min(rows.length, start + perChunk);
  const n = (end - start) * S;
  const z = new Float32Array(n * F);
  const d = new Float32Array(n * F);
  let at = 0;
  for (let r = start; r < end; r++) {
    const x = rows[r];
    // Every background row is used about equally often, in a fresh random order each pass; every part of the line is used once.
    let order = shuffle(Array.from({ length: B }, (_, i) => i));
    let used = 0;
    const parts = shuffle(Array.from({ length: S }, (_, i) => i));
    for (let k = 0; k < S; k++) {
      if (used === order.length) {
        order = shuffle(order);
        used = 0;
      }
      const b = background[order[used++]];
      const alpha = (parts[k] + random()) / S;
      for (let j = 0; j < F; j++) {
        const diff = x[j] - b[j];
        d[at * F + j] = diff;
        z[at * F + j] = b[j] + alpha * diff;
      }
      at++;
    }
  }
  const attributions = tf.tidy(() => tf.mul(grad(tf.tensor2d(z, [n, F])), tf.tensor2d(d, [n, F])).reshape([end - start, S, F]).mean(1));
  const array = await attributions.array();
  attributions.dispose();
  dlway.reportMetrics({ kind: "attributions", offset: start, attributions: array });
}
model.dispose();
`;

export interface ExpectedGradientsOptions {
  artifact: ModelArtifactFile;
  /** Which output of a model with several heads (the first by default). */
  headIndex?: number;
  /** The class explained, by its position among the classes; -1 for a model that predicts a number. */
  classIndex: number;
  rows: readonly (readonly number[])[];
  background: readonly (readonly number[])[];
  /** Points on each line. */
  samples: number;
  seed: number;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  onProgress?: (done: number, total: number) => void;
  /** Said while waiting for another TF.js run to finish. */
  onWaiting?: (message: string) => void;
}

export interface ExpectedGradientsResult {
  /** The average answer over the background rows. */
  base: number;
  /** One attribution per feature, per row. Add up to the answer minus `base` exactly (see `makeAdditive`). */
  values: number[][];
  predictions: number[];
  /** How far, on average, the raw attributions were from adding up, before `makeAdditive` closed the gap. Falls as `samples` grows. */
  gap: number;
}

const mean = (items: readonly number[]) => (items.length ? items.reduce((a, b) => a + b, 0) / items.length : 0);

/** The estimate adds up to the answer only approximately. Closes what is left: each row's difference between its answer and base + sum of values is
 *  shared among its features in proportion to the size of their values, so a feature that got nothing keeps nothing. Returns the mean absolute gap
 *  that was closed, so the person can see how good the estimate was. */
export function makeAdditive(values: readonly (readonly number[])[], base: number, predictions: readonly number[]): { values: number[][]; gap: number } {
  const gaps: number[] = [];
  const out = values.map((row, i) => {
    const residual = predictions[i] - base - row.reduce((a, b) => a + b, 0);
    gaps.push(Math.abs(residual));
    const weight = row.reduce((a, b) => a + Math.abs(b), 0);
    if (!Number.isFinite(residual) || residual === 0) return [...row];
    return row.map((v) => v + (weight > 0 ? (residual * Math.abs(v)) / weight : residual / row.length));
  });
  return { values: out, gap: mean(gaps) };
}

/** Attributions for `rows` by expected gradients. Rejects with the script's error when the network cannot be differentiated, or TfjsRunCancelled. */
export async function expectedGradients(options: ExpectedGradientsOptions): Promise<ExpectedGradientsResult> {
  const { rows, background } = options;
  if (rows.length === 0) throw new Error("There are no rows to explain.");
  if (background.length === 0) throw new Error("There are no background rows (train rows) to compare against.");
  const features = rows[0].length;
  if (features === 0) throw new Error("The model reads no columns.");

  const attributions: (number[] | undefined)[] = new Array(rows.length);
  let predictions: number[] | undefined;
  let backgroundValues: number[] | undefined;
  let done = 0;
  await runInTfjsWorker({
    code: EXPECTED_GRADIENTS_SCRIPT,
    payload: { artifact: options.artifact, headIndex: options.headIndex ?? 0, classIndex: options.classIndex, rows, background, samples: Math.max(1, Math.floor(options.samples)), seed: options.seed, pairsPerChunk: PAIRS_PER_CHUNK },
    signal: options.signal,
    workerFactory: options.workerFactory,
    onWaiting: options.onWaiting,
    label: "Explaining a model",
    onMetrics: (metrics) => {
      const m = metrics as { kind?: string; offset?: number; attributions?: number[][]; predictions?: number[]; backgroundValues?: number[] };
      if (m?.kind === "values" && Array.isArray(m.predictions) && Array.isArray(m.backgroundValues)) {
        predictions = m.predictions;
        backgroundValues = m.backgroundValues;
      } else if (m?.kind === "attributions" && Array.isArray(m.attributions)) {
        const offset = typeof m.offset === "number" ? m.offset : 0;
        m.attributions.forEach((row, i) => {
          if (offset + i < attributions.length && attributions[offset + i] === undefined) {
            attributions[offset + i] = row;
            done++;
          }
        });
        options.onProgress?.(done, rows.length);
      }
    },
  });
  if (!predictions || !backgroundValues || done !== rows.length) throw new Error(`The gradients came back for ${done} of ${rows.length} row(s).`);
  const raw = attributions as number[][];
  if (raw.some((row) => row.length !== features || row.some((v) => !Number.isFinite(v)))) throw new Error("A gradient through the network was not a number.");
  const base = mean(backgroundValues);
  const { values, gap } = makeAdditive(raw, base, predictions);
  return { base, values, predictions, gap };
}
