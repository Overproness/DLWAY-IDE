// The data a head drawn as a graph trains on. The Model Builder's generated code reads a table; for a head on an encoder that table is the
// vectors the encoder made of the person's texts (or pictures), one row each, with the class beside them: columns e0 … e383 and the label (and the
// data's own split column, when it has one, so a train / val partition still means what it said). The code that trains on it is the
// ordinary tabular code, which is why a head graph needs no generator of its own.
//
// Like the Fine-Tune head tuner it reads each input once, on the main thread, one at a time for a quantized encoder (see lib/ml/encoders.ts), and
// remembers the vectors for the session, so training again after a change to the layers does not embed anything. A picture is read from the
// file the Data Hub's image import kept, found by the name the table gives it (`media_ref`); a few at a time, so a table of thousands of
// pictures is never all in memory at once. A picture whose file is gone has no vector, so its row is left out, and counted.

import { headVectorColumns } from "@/components/studio/builder/hubGraph";
import { EncoderCancelled, loadEncoder, type EmbedProgress, type EncoderDtype, type EncoderProgress, type EncoderSpec, type RuntimeFactory } from "@/lib/ml/encoders";
import type { ModelEncoderRef } from "@/lib/ml/modelArtifact";
import { isBlank } from "../rows";

/** The same limit the graph's problems state (hubGraph.ts's HEAD_GRAPH_MAX_ROWS), held here so the check is made where the rows are read. */
export const GRAPH_MAX_ROWS = 5_000;

/** How many pictures are taken out of storage before they are read through the encoder, and let go of. */
const PICTURE_CHUNK = 64;

/** The encoder a head drawn as a graph reads through, as Fine-Tune's head tuner chooses it: a text is the mean of its tokens' vectors, a picture
 *  its first (CLS) token's. The two screens have to agree, since a model records these and Deployment reads through exactly them. */
export function graphEncoderSpec(kind: "text" | "image", modelId: string, dtype: EncoderDtype): EncoderSpec {
  return { kind, modelId, dtype, pooling: kind === "text" ? "mean" : "cls", normalize: true };
}

export interface GraphDataset {
  name: string;
  headers: string[];
  records: Record<string, unknown>[];
  /** The same rows as arrays; not read here (a dataset the builder holds has both). */
  rows?: unknown[][];
}

export interface EmbeddedGraphData {
  /** The table the generated code reads as hubData: the real dataset's name (so the model is linked to it), the vectors' columns, the label. */
  dataset: { name: string; headers: string[]; records: Record<string, string | number>[] };
  encoder: ModelEncoderRef;
  /** Rows kept. */
  rows: number;
  /** Rows left out for having no text (or picture) or no label. */
  dropped: number;
  /** Pictures left out because their files could not be read. Always 0 for text. */
  unreadable: number;
  rowsPerSecond: number | null;
}

export type GraphPhase = ({ phase: "loading" } & EncoderProgress) | ({ phase: "reading" } & EmbedProgress);

export interface EmbedGraphInput {
  spec: EncoderSpec;
  dataset: GraphDataset;
  /** The column that holds each text, or names each picture's file. */
  inputColumn: string;
  labelColumn: string;
  signal?: AbortSignal;
  onPhase?: (phase: GraphPhase) => void;
  runtimeFactory?: RuntimeFactory;
  /** A test seam: what turns a picture's `media_ref` into its file. */
  resolvePicture?: (ref: string) => Promise<Blob | null>;
}

export async function embedGraphRows(input: EmbedGraphInput): Promise<EmbeddedGraphData> {
  const { dataset, inputColumn, labelColumn } = input;
  const pictures = input.spec.kind === "image";
  if (dataset.records.length > GRAPH_MAX_ROWS) throw new Error(`${dataset.name} has ${dataset.records.length.toLocaleString()} rows; a head drawn as a graph reads up to ${GRAPH_MAX_ROWS.toLocaleString()}.`);
  const splitColumn = dataset.headers.find((header) => header.trim().toLowerCase() === "split") ?? null;
  const usable = dataset.records.filter((record) => !isBlank(record[inputColumn]) && String(record[inputColumn]).trim() !== "" && !isBlank(record[labelColumn]) && String(record[labelColumn]).trim() !== "");
  const dropped = dataset.records.length - usable.length;
  if (usable.length === 0) throw new Error(`No row of ${dataset.name} has both a ${pictures ? "picture" : "text"} in “${inputColumn}” and a class in “${labelColumn}”.`);

  const loaded = await loadEncoder(input.spec, { onProgress: (info) => input.onPhase?.({ phase: "loading", ...info }), factory: input.runtimeFactory }).catch((cause) => {
    throw cause instanceof EncoderCancelled ? cause : new Error(`The encoder “${input.spec.modelId}” could not be loaded: ${cause instanceof Error ? cause.message : String(cause)} Check the connection, or choose another encoder.`);
  });
  const { dimension } = loaded.ref;
  let rowsPerSecond: number | null = null;
  const note = (done: number, progress: EmbedProgress) => {
    if (progress.rowsPerSecond > 0) rowsPerSecond = progress.rowsPerSecond;
    input.onPhase?.({ phase: "reading", ...progress, done, total: usable.length });
  };

  let kept = usable;
  let vectors: Float32Array;
  let unreadable = 0;
  if (!pictures) {
    vectors = await loaded.embed(
      usable.map((record) => String(record[inputColumn]).trim()),
      { signal: input.signal, onProgress: (progress) => note(progress.done, progress) },
    );
  } else {
    const resolve = input.resolvePicture ?? (await import("@/lib/dataHub/mediaStore")).resolveMediaRef;
    vectors = new Float32Array(usable.length * dimension);
    kept = [];
    for (let at = 0; at < usable.length; at += PICTURE_CHUNK) {
      const files: Blob[] = [];
      const names: string[] = [];
      const rows: typeof usable = [];
      for (const record of usable.slice(at, at + PICTURE_CHUNK)) {
        if (input.signal?.aborted) throw new EncoderCancelled();
        const name = String(record[inputColumn]).trim();
        const file = await resolve(name).catch(() => null);
        if (file) {
          files.push(file);
          names.push(name);
          rows.push(record);
        } else {
          unreadable++;
        }
      }
      if (files.length === 0) continue;
      // The name of a picture's file stands for its vector in the encoder's memory of the session: the file read from storage is a new object each time.
      const base = kept.length;
      const read = await loaded.embed(files, { keys: names, signal: input.signal, onProgress: (progress) => note(base + progress.done, progress) });
      vectors.set(read, base * dimension);
      kept.push(...rows);
    }
    if (kept.length === 0) throw new Error(`None of the ${usable.length.toLocaleString()} pictures of ${dataset.name} could be read: their files are not in this browser's storage. Add the folder to the Data Hub again.`);
  }

  const columns = headVectorColumns(dimension, labelColumn);
  const headers = [...columns, labelColumn, ...(splitColumn ? [splitColumn] : [])];
  const records = kept.map((record, row) => {
    const out: Record<string, string | number> = {};
    // Five decimals are more than a head can tell apart, and a table that goes into the code as text is as long as its digits.
    for (let d = 0; d < dimension; d++) out[columns[d]] = Math.round(vectors[row * dimension + d] * 1e5) / 1e5;
    out[labelColumn] = String(record[labelColumn]).trim();
    if (splitColumn) out[splitColumn] = String(record[splitColumn] ?? "");
    return out;
  });
  return { dataset: { name: dataset.name, headers, records }, encoder: loaded.ref, rows: records.length, dropped, unreadable, rowsPerSecond };
}
