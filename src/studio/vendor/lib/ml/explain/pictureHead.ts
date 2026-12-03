// Explaining a head on a picture encoder that the project kept: find the model, cover each part of one picture in turn, read every version through the encoder, ask the
// head, and hand the answers to ./regions.ts. Nothing is saved: the explanation is of one picture the person chose, and it is quick to make again.

import type { ProjectAsset } from "@/lib/project-store";
import { predictRows } from "@/lib/pipelines/ml/predictRows";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { encoderLoadFailure } from "../encodedRows";
import { EncoderCancelled, loadEncoder, type EncoderProgress, type RuntimeFactory } from "../encoders";
import type { ModelEncoderRef } from "../modelArtifact";
import { describeEncoderHead, encoderOfKind, loadEncoderHead, type EncoderHeadInfo } from "./encoderHead";
import { occludeReadings } from "./occlude";
import { DEFAULT_GRID, explainRegions, type Reading, type RegionExplanation } from "./regions";

/** The encoder a project model reads pictures through, or null for any other model (a table model, a text head, a classical model). */
export function pictureEncoderOf(asset: Pick<ProjectAsset, "metadata">): ModelEncoderRef | null {
  return encoderOfKind(asset, "image");
}

export type PictureHeadInfo = EncoderHeadInfo;

/** What the screen needs to offer an explanation of a picture head, from the model's record alone (no file is read). */
export function describePictureHead(projectId: string, modelAssetId: string): PictureHeadInfo {
  return describeEncoderHead(projectId, modelAssetId, "image");
}

export interface PictureExplainJob {
  projectId: string;
  modelAssetId: string;
  /** The picture's file. */
  picture: Blob;
  /** Cells on a side (lib/ml/explain/regions.ts's GRID_SIZES). */
  grid?: number;
  /** The class to explain; the one the head gave the picture when omitted. */
  positiveClass?: string;
  signal?: AbortSignal;
  /** Said while the encoder loads (the first time it is downloaded), while the readings are read, and while the head waits for the TF.js worker. */
  onStatus?: (message: string) => void;
  /** Test seams: a stand-in TF.js worker, a stand-in encoder runtime, and what covers the cells (a canvas, in a browser). */
  workerFactory?: () => TfjsWorkerLike;
  runtimeFactory?: RuntimeFactory;
  occlude?: (picture: Blob, grid: number, readings: readonly Reading[], signal?: AbortSignal) => Promise<Blob[]>;
}

/** Which regions of a picture moved a head's answer, by covering each in turn. */
export async function explainPictureOfModel(job: PictureExplainJob): Promise<RegionExplanation> {
  const { artifact, encoder, classNames, headIndex, regression } = await loadEncoderHead(job, "image");
  const grid = job.grid ?? DEFAULT_GRID;
  const say = (message: string) => job.onStatus?.(message);
  return explainRegions({
    classNames,
    grid,
    positiveClass: regression ? undefined : job.positiveClass,
    ...(regression ? { output: "number" as const } : {}),
    signal: job.signal,
    score: async (readings) => {
      say("Covering parts of the picture…");
      const versions = await (job.occlude ?? occludeReadings)(job.picture, grid, readings, job.signal);
      const loaded = await loadEncoder(encoder, {
        onProgress: (info: EncoderProgress) => say(info.status === "progress" && typeof info.progress === "number" ? `Downloading the encoder… ${Math.round(info.progress)}%` : `Loading ${encoder.modelId}…`),
        factory: job.runtimeFactory,
      }).catch((cause) => {
        throw cause instanceof EncoderCancelled ? cause : encoderLoadFailure(encoder.modelId, cause);
      });
      if (loaded.ref.dimension !== encoder.dimension) {
        throw new Error(`The encoder ${encoder.modelId} now answers with ${loaded.ref.dimension} numbers, and this model was trained on ${encoder.dimension}. It cannot be used until the model is tuned again.`);
      }
      // The versions are new objects with no name, so the encoder remembers none of them: they are of one picture, and this is the only time they are read.
      const flat = await loaded.embed(versions, { signal: job.signal, onProgress: (p) => say(`Read ${p.done} of ${p.total} versions of the picture through the encoder`) });
      const { dimension } = loaded.ref;
      const features = versions.map((_, index) => Array.from(flat.subarray(index * dimension, (index + 1) * dimension)));
      say("Asking the head…");
      return predictRows({ artifact, headIndex, features, signal: job.signal, workerFactory: job.workerFactory, label: "Explain", onWaiting: say });
    },
  });
}
