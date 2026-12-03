// Finding the head a person wants explained, for a head on a pretrained encoder (a text encoder: ./textHead.ts; a picture encoder: ./pictureHead.ts). Both read one
// input rather than the columns of a table, so they share what it takes to get from a project's model to the thing that scores it: the model's record, its stored
// file, the encoder it names, and the output of its network that holds the chances of the classes.

import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { browserModelPath, isBrowserModelAsset, readBrowserModelArtifact } from "../browserModels";
import type { ModelArtifactFile, ModelEncoderRef } from "../modelArtifact";
import { resolveModelHead } from "../modelHeads";

export type EncoderKind = ModelEncoderRef["kind"];

/** The encoder a project model reads through, when it reads `kind` (text, or pictures); null for any other model: a table model, a classical model, or a head on the other kind. */
export function encoderOfKind(asset: Pick<ProjectAsset, "metadata">, kind: EncoderKind): ModelEncoderRef | null {
  const encoder = asset.metadata?.encoder as Partial<ModelEncoderRef> | undefined;
  return encoder && typeof encoder === "object" && encoder.kind === kind && typeof encoder.modelId === "string" ? (encoder as ModelEncoderRef) : null;
}

export interface EncoderHeadInfo {
  name: string;
  classNames: string[];
  encoder: ModelEncoderRef;
  /** The column of the data the head was tuned on (the text, or the file's name), when it recorded one. */
  inputColumn: string | null;
  /** The column of classes it was tuned to predict, when it recorded one: where the true answer for a sample from the data comes from. */
  targetColumn: string | null;
}

const ofKind = (kind: EncoderKind) => (kind === "text" ? "a head on a text encoder" : "a head on a picture encoder");

/** What a screen needs to offer an explanation of such a head, from the model's record alone (no file is read). */
export function describeEncoderHead(projectId: string, modelAssetId: string, kind: EncoderKind): EncoderHeadInfo {
  const asset = getAsset(modelAssetId, projectId);
  if (!asset) throw new Error("The model is gone from this project.");
  const encoder = isBrowserModelAsset(asset) ? encoderOfKind(asset, kind) : null;
  if (!encoder) throw new Error(`That is not ${ofKind(kind)}.`);
  const classNames = Array.isArray(asset.metadata.classNames) ? (asset.metadata.classNames as unknown[]).map(String) : [];
  const named = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return { name: asset.name, classNames, encoder, inputColumn: named(asset.metadata.inputColumn), targetColumn: named(asset.metadata.targetColumn) };
}

export interface LoadedHead {
  artifact: ModelArtifactFile;
  encoder: ModelEncoderRef;
  classNames: string[];
  headIndex: number;
  modelName: string;
  /** The head predicts a number rather than a class. */
  regression: boolean;
}

/** The stored head, with the encoder it reads through and where in its output the chances of the classes (or the number) are. */
export async function loadEncoderHead(job: { projectId: string; modelAssetId: string }, kind: EncoderKind): Promise<LoadedHead> {
  const asset = getAsset(job.modelAssetId, job.projectId);
  if (!asset) throw new Error("The model is gone from this project.");
  if (!isBrowserModelAsset(asset)) throw new Error("That model is not a head kept in this browser.");
  const artifact = await readBrowserModelArtifact(job.projectId, browserModelPath(asset.id));
  if (!artifact) throw new Error("The model's stored copy is gone, so it cannot be explained. Tune the head again.");
  const encoder = artifact.encoder;
  if (!encoder || encoder.kind !== kind) throw new Error(`That is not ${ofKind(kind)}.`);
  const resolved = resolveModelHead({ artifact, metadata: asset.metadata ?? {}, modelName: asset.name, allowEncoder: true });
  if (!resolved.ok) throw new Error(resolved.message);
  const regression = resolved.head.taskType === "regression";
  return { artifact, encoder, classNames: regression ? [] : resolved.head.classNames, headIndex: resolved.head.index, modelName: asset.name, regression };
}
