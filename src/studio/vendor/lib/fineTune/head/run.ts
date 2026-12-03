// Running a head tune: the one place a head is trained on an encoder's vectors. It has three phases the screen shows, not one:
//
//   loading   the encoder is downloaded (the first time) and started, on the main thread
//   reading   every row's text is turned into a vector by it, a few at a time with the UI given a turn between
//   training  the head is trained on those vectors in a TF.js worker, as any other fine-tune is
//
// The outcome has the shape of lib/fineTune/run.ts's, so the run screen, its panels and its records treat both alike; it adds the
// encoder (with the size of its vectors) and how fast this device embedded, which the next plan uses for its time estimate.

import { isValidModelArtifactFile, type ModelEncoderRef } from "@/lib/ml/modelArtifact";
import { EncoderCancelled, loadEncoder, type EmbedProgress, type EncoderDevice, type EncoderInput, type EncoderProgress, type EncoderSpec, type RuntimeFactory } from "@/lib/ml/encoders";
import { isTransientTfjsFailure, runInTfjsWorker, TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { isEpoch, isResult, type EpochPoint, type EvalNumbers, type FineTuneOutcome, type FineTuneResult } from "../run";
import { HEAD_MIN_DIMENSION, type HeadSettings } from "./defaults";
import type { HeadRow } from "./plan";
import { buildHeadScript } from "./script";

export type HeadPhase =
  | ({ phase: "loading" } & EncoderProgress)
  | ({ phase: "reading"; device?: EncoderDevice } & EmbedProgress)
  | { phase: "training" };

export interface HeadOutcome extends FineTuneOutcome {
  /** The encoder as the head was trained on it, with the size of its vectors; null when it never loaded. */
  encoder: ModelEncoderRef | null;
  /** Where the encoder ran: the graphics card or the processor; null when it never loaded. */
  encoderDevice?: EncoderDevice | null;
  /** Rows embedded per second on this device, not counting any that were already known; null when none were embedded. */
  rowsPerSecond: number | null;
  /** Pictures whose files could not be read, so their rows were left out. Always 0 for text. */
  unreadable: number;
  /** The rows the head was trained and validated on: the planned rows, less any picture that could not be read. */
  rowCounts: { train: number; val: number };
}

export interface RunHeadInput {
  spec: EncoderSpec;
  rows: { train: HeadRow[]; val: HeadRow[] };
  /** In output order. */
  classNames: string[];
  settings: HeadSettings;
  outputName: string;
  signal?: AbortSignal;
  label?: string;
  /** Test seams: a stand-in worker, a stand-in encoder runtime, and what turns a picture's `media_ref` into its file. */
  workerFactory?: () => TfjsWorkerLike;
  runtimeFactory?: RuntimeFactory;
  resolvePicture?: (ref: string) => Promise<Blob | null>;
  onPhase?: (phase: HeadPhase) => void;
  onEpoch?: (point: EpochPoint) => void;
  onBase?: (base: EvalNumbers) => void;
  onOutput?: (text: string, level?: string) => void;
  onWaiting?: (message: string) => void;
}

/** Said when the encoder could not be loaded: the likely causes are the network, and a model the browser cannot run. */
function loadFailure(spec: EncoderSpec, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`The encoder “${spec.modelId}” could not be loaded: ${detail} Check the connection, or choose another encoder.`);
}

export async function runHeadTune(input: RunHeadInput): Promise<HeadOutcome> {
  const { spec, rows, classNames } = input;
  const epochs: EpochPoint[] = [];
  let result: FineTuneResult | null = null;
  let artifact: HeadOutcome["artifact"] = null;
  let encoder: ModelEncoderRef | null = null;
  let encoderDevice: EncoderDevice | null = null;
  let rowsPerSecond: number | null = null;
  let stopped = false;
  let error: string | null = null;
  let transient = false;
  let code = "";
  let unreadable = 0;
  let rowCounts = { train: rows.train.length, val: rows.val.length };
  const warnings: string[] = [];
  try {
    input.onPhase?.({ phase: "loading", status: "initiate" });
    const loaded = await loadEncoder(spec, { onProgress: (info) => input.onPhase?.({ phase: "loading", ...info }), factory: input.runtimeFactory }).catch((cause) => {
      throw cause instanceof EncoderCancelled ? cause : loadFailure(spec, cause);
    });
    encoder = loaded.ref;
    encoderDevice = loaded.device;
    if (loaded.ref.dimension < HEAD_MIN_DIMENSION) {
      warnings.push(`This encoder makes only ${loaded.ref.dimension} numbers of a ${spec.kind === "text" ? "text" : "picture"}. That looks like a classifier's scores and not an embedding, so a head tuned on it has little to work with. An embedding model (feature extraction) is the better choice.`);
    }
    if (input.signal?.aborted) throw new EncoderCancelled();

    // What the encoder reads: the text itself, or each picture's file, found by the name the dataset gives it. A picture whose file is
    // gone cannot be read, so its row is left out, and counted.
    let { train, val } = rows;
    let inputs: EncoderInput[];
    let keys: string[] | undefined;
    if (spec.kind === "image") {
      const resolve = input.resolvePicture ?? (await import("@/lib/dataHub/mediaStore")).resolveMediaRef;
      const read = async (list: HeadRow[]) => {
        const kept: { row: HeadRow; file: Blob }[] = [];
        for (const row of list) {
          if (input.signal?.aborted) throw new EncoderCancelled();
          const file = await resolve(row.input).catch(() => null);
          if (file) kept.push({ row, file });
          else unreadable++;
        }
        return kept;
      };
      const [trainFiles, valFiles] = [await read(rows.train), await read(rows.val)];
      train = trainFiles.map((entry) => entry.row);
      val = valFiles.map((entry) => entry.row);
      if (train.length === 0) throw new Error(`None of the ${rows.train.length.toLocaleString()} training pictures could be read: their files are not in this browser's storage.`);
      inputs = [...trainFiles, ...valFiles].map((entry) => entry.file);
      keys = [...train, ...val].map((row) => row.input);
    } else {
      inputs = [...train, ...val].map((row) => row.input);
    }
    rowCounts = { train: train.length, val: val.length };
    const vectors = await loaded.embed(inputs, {
        keys,
        signal: input.signal,
        onProgress: (progress) => {
          if (progress.rowsPerSecond > 0) rowsPerSecond = progress.rowsPerSecond;
          input.onPhase?.({ phase: "reading", ...progress, device: loaded.device });
        },
    });
    const { dimension } = loaded.ref;
    const index = new Map(classNames.map((name, i) => [name, i]));
    const part = (from: number, list: HeadRow[]) => ({ x: vectors.slice(from * dimension, (from + list.length) * dimension), y: Int32Array.from(list, (row) => index.get(row.label) ?? 0) });

    code = buildHeadScript({ settings: input.settings, outputName: input.outputName, classNames, encoder });
    input.onPhase?.({ phase: "training" });
    await runInTfjsWorker({
      code,
      payload: { dimension, train: part(0, train), val: val.length > 0 ? part(train.length, val) : null },
      captureModelArtifacts: true,
      signal: input.signal,
      workerFactory: input.workerFactory,
      label: input.label ?? "a head tune",
      onWaiting: input.onWaiting,
      onOutput: input.onOutput,
      onMetrics: (metrics) => {
        if (isEpoch(metrics)) {
          const point: EpochPoint = { epoch: metrics.epoch, totalEpochs: metrics.totalEpochs, loss: metrics.loss, accuracy: metrics.accuracy, valLoss: metrics.valLoss, valAccuracy: metrics.valAccuracy };
          epochs.push(point);
          input.onEpoch?.(point);
        } else if ((metrics as { kind?: unknown } | null)?.kind === "fineTuneBase") {
          const { loss, accuracy } = metrics as EvalNumbers;
          input.onBase?.({ loss, accuracy });
        } else if (isResult(metrics)) {
          result = { bestEpoch: metrics.bestEpoch, base: metrics.base, tuned: metrics.tuned, baseConfusion: metrics.baseConfusion, tunedConfusion: metrics.tunedConfusion };
        }
      },
      // Each save replaces the last: what is kept is the latest, which is the best so far.
      onModelArtifact: (captured) => {
        if (isValidModelArtifactFile(captured.artifact)) artifact = captured.artifact;
      },
    });
  } catch (cause) {
    if (cause instanceof EncoderCancelled || cause instanceof TfjsRunCancelled) stopped = true;
    else {
      error = cause instanceof Error ? cause.message : String(cause);
      transient = isTransientTfjsFailure(cause);
    }
  }
  if (error) artifact = null;
  return { artifact, epochs, result, stopped, error, transient, code, encoder, encoderDevice, rowsPerSecond, unreadable, rowCounts, warnings };
}
