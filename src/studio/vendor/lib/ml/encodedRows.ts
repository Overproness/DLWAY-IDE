// The vectors a head on a pretrained encoder reads, for the rows of a dataset. The Evaluate and Batch-predict steps feed a model rows of a
// table; a head on an encoder does not read columns but what the encoder makes of one: a text, or a picture named by `media_ref`. This runs the
// encoder the model was trained on, with the settings it was trained with, over that column, and hands back one vector per row in order, which
// the same worker path scores as it does any model whose input is a row of numbers.
//
// Like training, it reads one input at a time for a quantized encoder (lib/ml/encoders.ts), and the encoder remembers vectors for the session,
// so scoring rows a head was just tuned on reads nothing again. A picture whose file is no longer in browser storage has no vector (null),
// and the caller decides what that row becomes.

import { EncoderCancelled, loadEncoder, type EmbedProgress, type EncoderInput, type EncoderProgress, type RuntimeFactory } from "./encoders";
import type { ModelEncoderRef } from "./modelArtifact";

export interface EncodeRowsInput {
  encoder: ModelEncoderRef;
  /** Per row: the text, or the picture's `media_ref`. */
  values: readonly string[];
  signal?: AbortSignal;
  onLoading?: (info: EncoderProgress) => void;
  onProgress?: (progress: EmbedProgress) => void;
  /** Test seams: a stand-in encoder runtime, and what turns a picture's `media_ref` into its file. */
  runtimeFactory?: RuntimeFactory;
  resolvePicture?: (ref: string) => Promise<Blob | null>;
}

export interface EncodedRows {
  /** One vector per row, in order; null where the picture's file could not be read. */
  vectors: (number[] | null)[];
  /** How many numbers each vector has. */
  dimension: number;
  /** How many rows have no vector. */
  unreadable: number;
}

/** What a person is told when the encoder cannot be loaded: the same words wherever a head is run. */
export function encoderLoadFailure(modelId: string, cause: unknown): Error {
  return new Error(`The encoder “${modelId}” could not be loaded: ${cause instanceof Error ? cause.message : String(cause)} Check the connection: the model's own file is in this browser, but the encoder it reads through is fetched from the Hugging Face Hub the first time.`);
}

export async function encodeRowsForHead(input: EncodeRowsInput): Promise<EncodedRows> {
  const { encoder, values } = input;
  const loaded = await loadEncoder(encoder, { onProgress: input.onLoading, factory: input.runtimeFactory }).catch((cause) => {
    throw cause instanceof EncoderCancelled ? cause : encoderLoadFailure(encoder.modelId, cause);
  });
  if (loaded.ref.dimension !== encoder.dimension) {
    throw new Error(`The encoder ${encoder.modelId} now answers with ${loaded.ref.dimension} numbers, and this model was trained on ${encoder.dimension}. It cannot be used until the model is tuned again.`);
  }
  if (input.signal?.aborted) throw new EncoderCancelled();

  let inputs: EncoderInput[];
  let keys: string[] | undefined;
  const missing = new Set<number>();
  if (encoder.kind === "image") {
    const resolve = input.resolvePicture ?? (await import("@/lib/dataHub/mediaStore")).resolveMediaRef;
    inputs = [];
    keys = [];
    for (let row = 0; row < values.length; row++) {
      if (input.signal?.aborted) throw new EncoderCancelled();
      const file = await resolve(values[row]).catch(() => null);
      if (file) {
        inputs.push(file);
        keys.push(values[row]);
      } else {
        missing.add(row);
      }
    }
  } else {
    inputs = values.map((value) => value.trim());
  }

  const flat = inputs.length === 0 ? new Float32Array(0) : await loaded.embed(inputs, { keys, signal: input.signal, onProgress: input.onProgress });
  const { dimension } = loaded.ref;
  const vectors: (number[] | null)[] = [];
  let next = 0;
  for (let row = 0; row < values.length; row++) {
    if (missing.has(row)) {
      vectors.push(null);
      continue;
    }
    vectors.push(Array.from(flat.subarray(next * dimension, (next + 1) * dimension)));
    next++;
  }
  return { vectors, dimension, unreadable: missing.size };
}
