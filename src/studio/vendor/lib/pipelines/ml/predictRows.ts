// Runs a trained model over rows in a dedicated TF.js worker, in bounded batches, and hands back the raw output rows in input
// order. The Evaluate and Batch-predict steps both go through it: `predictRows` for a model that reads numeric feature columns,
// `predictImages` for a model that reads images (each row names its file by `media_ref`, which the worker turns into a tensor).
//
// Each batch is sent back as it finishes (`offset` says where it belongs), so peak memory in the worker is one batch, progress can
// be reported, and a cancelled run never leaves a half-filled result: cancelling terminates the worker and this rejects.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { runInTfjsWorker } from "./tfjsRun";

export const DEFAULT_PREDICT_BATCH_SIZE = 2000;
/** Images are decoded batch by batch, so a batch is far smaller than a batch of numbers. */
export const DEFAULT_IMAGE_BATCH_SIZE = 32;

const READ_OUTPUT = `
  // A model with several outputs returns one tensor per output; the step reads the one it was asked about.
  const output = model.predict(xs);
  const outputs = Array.isArray(output) ? output : [output];
  if (!outputs[headIndex]) throw new Error("The model has no output number " + headIndex + ".");
  const rows = await outputs[headIndex].array();
  xs.dispose();
  outputs.forEach((o) => o.dispose());
`;

const PREDICT_SCRIPT = `
const artifact = dlway.payload.artifact;
const features = dlway.payload.features;
const batchSize = dlway.payload.batchSize;
const headIndex = dlway.payload.headIndex || 0;
const model = await dlway.loadModelArtifact(artifact);
for (let i = 0; i < features.length; i += batchSize) {
  const xs = tf.tensor2d(features.slice(i, i + batchSize));${READ_OUTPUT}  dlway.reportMetrics({ kind: "predictions", offset: i, predictions: rows });
}
model.dispose();
`;

// The worker finds an image's file through the project it is told about, exactly as it does when a model is trained on images.
const PREDICT_IMAGES_SCRIPT = `
const artifact = dlway.payload.artifact;
const refs = dlway.payload.refs;
const batchSize = dlway.payload.batchSize;
const headIndex = dlway.payload.headIndex || 0;
globalThis.__dlwayProjectId = dlway.payload.projectId;
const [height, width, channels] = artifact.inputShape;
const model = await dlway.loadModelArtifact(artifact);
for (let i = 0; i < refs.length; i += batchSize) {
  const tensors = await Promise.all(refs.slice(i, i + batchSize).map((ref) => dlway.loadImageTensor(ref, height, width, channels || 3)));
  const xs = tf.stack(tensors);
  tensors.forEach((t) => t.dispose());${READ_OUTPUT}  dlway.reportMetrics({ kind: "predictions", offset: i, predictions: rows });
}
model.dispose();
`;

// A blank picture (every value 0) of the size the model reads: enough to see that the model runs and answers in the right shape.
const PREDICT_BLANK_IMAGE_SCRIPT = `
const artifact = dlway.payload.artifact;
const headIndex = dlway.payload.headIndex || 0;
const model = await dlway.loadModelArtifact(artifact);
const xs = tf.zeros([1, ...artifact.inputShape]);${READ_OUTPUT}  dlway.reportMetrics({ kind: "predictions", offset: 0, predictions: rows });
model.dispose();
`;

// What the model has learned inside: the output of the layer before its answer (the last layer that is not an output, a dropout or an activation), one vector per row.
// A layer that gives more than one number per position is flattened. Error analysis groups the rows by these (lib/ml/errors/embeddings.ts).
const EMBED_SCRIPT = `
const artifact = dlway.payload.artifact;
const features = dlway.payload.features;
const batchSize = dlway.payload.batchSize;
const model = await dlway.loadModelArtifact(artifact);
const outputs = new Set(model.outputs.map((o) => o.sourceLayer && o.sourceLayer.name));
let k = model.layers.length - 1;
while (k >= 0 && (outputs.has(model.layers[k].name) || /^(Dropout|SpatialDropout1D|SpatialDropout2D|GaussianDropout|AlphaDropout|Activation|Softmax|InputLayer)$/.test(model.layers[k].getClassName()))) k--;
if (k < 0) throw new Error("The model has no layer before its answer to read.");
const layer = model.layers[k];
const inside = tf.model({ inputs: model.inputs, outputs: layer.output });
dlway.reportMetrics({ kind: "embedding-layer", name: layer.name, className: layer.getClassName() });
for (let i = 0; i < features.length; i += batchSize) {
  const xs = tf.tensor2d(features.slice(i, i + batchSize));
  const out = inside.predict(xs);
  const flat = out.rank > 2 ? out.reshape([out.shape[0], -1]) : out;
  const rows = await flat.array();
  xs.dispose();
  if (flat !== out) flat.dispose();
  out.dispose();
  dlway.reportMetrics({ kind: "predictions", offset: i, predictions: rows });
}
model.dispose();
`;

interface PredictCommon {
  artifact: ModelArtifactFile;
  batchSize?: number;
  /** For a model with several outputs, which one to read (its position among the outputs); the first by default. */
  headIndex?: number;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  /** Called as batches arrive with how many rows are predicted so far. */
  onProgress?: (done: number, total: number) => void;
  onOutput?: (text: string, level?: string) => void;
  /** Said while waiting for another TF.js run to finish. */
  onWaiting?: (message: string) => void;
  /** Names this step for whoever it makes wait. */
  label?: string;
}

export interface PredictRowsInput extends PredictCommon {
  /** One numeric feature vector per row, in the artifact's `featureNames` order. */
  features: number[][];
}

export interface PredictImagesInput extends PredictCommon {
  /** One image per row, by the manifest's `media_ref`. */
  refs: string[];
  /** The project the image files are in. */
  projectId: string;
}

async function run(script: string, payload: Record<string, unknown>, total: number, input: PredictCommon, onOther?: (metrics: Record<string, unknown>) => void): Promise<number[][]> {
  const result: (number[] | undefined)[] = new Array(total);
  let done = 0;
  await runInTfjsWorker({
    code: script,
    payload,
    signal: input.signal,
    workerFactory: input.workerFactory,
    onOutput: input.onOutput,
    onWaiting: input.onWaiting,
    label: input.label,
    onMetrics: (metrics) => {
      const p = metrics as { kind?: string; offset?: number; predictions?: number[][] };
      if (p?.kind !== "predictions" || !Array.isArray(p.predictions)) {
        if (p && typeof p === "object") onOther?.(p as Record<string, unknown>);
        return;
      }
      const offset = typeof p.offset === "number" ? p.offset : 0;
      p.predictions.forEach((row, i) => {
        if (offset + i < result.length && result[offset + i] === undefined) {
          result[offset + i] = row;
          done++;
        }
      });
      input.onProgress?.(done, total);
    },
  });
  if (done !== total) throw new Error(`The model returned ${done} prediction(s) for ${total} row(s).`);
  return result as number[][];
}

/** Resolves to one output row per input row. Rejects with the script's error, or TfjsRunCancelled. */
export function predictRows(input: PredictRowsInput): Promise<number[][]> {
  return run(PREDICT_SCRIPT, { artifact: input.artifact, features: input.features, batchSize: input.batchSize ?? DEFAULT_PREDICT_BATCH_SIZE, headIndex: input.headIndex ?? 0 }, input.features.length, input);
}

/** What the model has learned inside, per row: the layer before its answer, and its name. A model that reads numeric feature columns only. */
export async function embedRows(input: PredictRowsInput): Promise<{ rows: number[][]; layer: string }> {
  let layer = "";
  const rows = await run(EMBED_SCRIPT, { artifact: input.artifact, features: input.features, batchSize: input.batchSize ?? DEFAULT_PREDICT_BATCH_SIZE }, input.features.length, input, (m) => {
    if (m.kind === "embedding-layer" && typeof m.name === "string") layer = m.name;
  });
  return { rows, layer };
}

/** One output row for a blank picture of the size the model reads — what a smoke check feeds an image model. */
export function predictBlankImage(input: PredictCommon): Promise<number[][]> {
  return run(PREDICT_BLANK_IMAGE_SCRIPT, { artifact: input.artifact, headIndex: input.headIndex ?? 0 }, 1, input);
}

/** The same for a model that reads images: one output row per image, in order. */
export function predictImages(input: PredictImagesInput): Promise<number[][]> {
  return run(PREDICT_IMAGES_SCRIPT, { artifact: input.artifact, refs: input.refs, projectId: input.projectId, batchSize: input.batchSize ?? DEFAULT_IMAGE_BATCH_SIZE, headIndex: input.headIndex ?? 0 }, input.refs.length, input);
}
