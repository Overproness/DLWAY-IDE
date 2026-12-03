// Runs a model over pages of rows handed to it one at a time, in ONE TF.js worker that stays up for the whole table. The caller supplies the pages (`nextPage`) and takes the
// answers (`onPredictions`); nothing here knows where the rows come from or where the answers go, so a step can score a table of any size while holding one page of it.
//
// The worker asks for work with dlway.pull and hands back each page's predictions with its next ask (TfjsClient's onPull). A cancel terminates the worker, so nothing is half-done.
// This is what batch prediction on a table past the in-memory limit (predictInChunks.ts) and evaluation on one (evaluateModelAdapter.ts) both run through.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { DEFAULT_PREDICT_BATCH_SIZE } from "./predictRows";
import { runInTfjsWorker } from "./tfjsRun";

const SCRIPT = `
const artifact = dlway.payload.artifact;
const headIndex = dlway.payload.headIndex || 0;
const batchSize = dlway.payload.batchSize;
const model = await dlway.loadModelArtifact(artifact);
let reply = await dlway.pull({ kind: "next" });
while (reply && reply.rows > 0) {
  const width = reply.width;
  const parts = [];
  let outputWidth = 0;
  for (let i = 0; i < reply.rows; i += batchSize) {
    const n = Math.min(batchSize, reply.rows - i);
    const xs = tf.tensor2d(reply.features.subarray(i * width, (i + n) * width), [n, width]);
    const output = model.predict(xs);
    const outputs = Array.isArray(output) ? output : [output];
    if (!outputs[headIndex]) throw new Error("The model has no output number " + headIndex + ".");
    const data = await outputs[headIndex].data();
    outputWidth = data.length / n;
    parts.push(data);
    xs.dispose();
    outputs.forEach((o) => o.dispose());
  }
  const flat = new Float32Array(reply.rows * outputWidth);
  let at = 0;
  for (const part of parts) { flat.set(part, at); at += part.length; }
  reply = await dlway.pull({ kind: "result", width: outputWidth, predictions: flat });
}
model.dispose();
`;

/** A page of rows for the model: `rows` vectors of `width` numbers, row after row. */
export interface PredictionPage<Meta = unknown> {
  rows: number;
  width: number;
  features: Float32Array;
  /** Whatever the caller wants back with the answer (which rows these were, say); the worker never sees it. */
  meta?: Meta;
}

export interface StreamPredictionsInput<Meta = unknown> {
  artifact: ModelArtifactFile;
  headIndex: number;
  batchSize?: number;
  /** The next page to score, or null when there is no more. A page with no rows is skipped. */
  nextPage: () => Promise<PredictionPage<Meta> | null>;
  /** What the model said about a page: `width` numbers per row, row after row. */
  onPredictions: (page: PredictionPage<Meta>, predictions: Float32Array, width: number) => Promise<void>;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  label?: string;
  onWaiting?: (message: string) => void;
  onOutput?: (text: string, level?: string) => void;
}

/** Resolves when every page has been scored. Rejects with the script's error, the caller's own error, or TfjsRunCancelled. */
export async function streamPredictions<Meta = unknown>(input: StreamPredictionsInput<Meta>): Promise<void> {
  let current: PredictionPage<Meta> | null = null;
  let callerError: unknown = null;

  const advance = async (): Promise<PredictionPage<Meta> | null> => {
    for (;;) {
      const page = await input.nextPage();
      if (!page) return null;
      if (page.rows > 0) return page;
    }
  };

  try {
    await runInTfjsWorker({
      code: SCRIPT,
      payload: { artifact: input.artifact, headIndex: input.headIndex, batchSize: input.batchSize ?? DEFAULT_PREDICT_BATCH_SIZE },
      signal: input.signal,
      workerFactory: input.workerFactory,
      onOutput: input.onOutput,
      onWaiting: input.onWaiting,
      label: input.label,
      onPull: async (request) => {
        const ask = request as { kind?: string; width?: number; predictions?: Float32Array };
        try {
          if (ask.kind === "result") {
            if (!current || !(ask.predictions instanceof Float32Array)) throw new Error("The model's answer did not match the rows sent.");
            const width = Number(ask.width ?? 0);
            if (ask.predictions.length !== current.rows * width) throw new Error(`The model returned ${ask.predictions.length / Math.max(width, 1)} prediction(s) for ${current.rows} row(s).`);
            const answered = current;
            current = null;
            await input.onPredictions(answered, ask.predictions, width);
          }
          current = await advance();
        } catch (err) {
          callerError = err;
          throw err;
        }
        if (!current) return { value: { rows: 0 } };
        return { value: { rows: current.rows, width: current.width, features: current.features }, transfer: [current.features.buffer] };
      },
    });
  } catch (err) {
    // the page-asking side failed: that error, not the worker's echo of it
    if (callerError) throw callerError;
    throw err;
  }
  if (callerError) throw callerError;
}
