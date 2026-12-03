// Batches of picture explanations kept with the model (M22, §3.5 "stored maps"): the maps of a run over many pictures, in the project's blob store, listed on the model's record, so
// they can be looked at again without computing them again. The last few batches are kept; older ones are let go.

import { getBlobByHash, putBlob, releaseBlob, canUseOpfs } from "@/lib/dataHub/storage/opfs";
import { getAsset, upsertAsset } from "@/lib/project-store";
import type { ExplainedImage, ImageMethod, SanityResult } from "./run";

const KEPT = 3;

export interface ExplanationBatch {
  at: number;
  part: string;
  methods: ImageMethod[];
  steps: number;
  /** The class explained for every picture, or null for the one each answered. */
  classIndex: number | null;
  images: ExplainedImage[];
  sanity: SanityResult[];
  /** The true label of each picture, by its reference, when the data had one. */
  labels: Record<string, string>;
}

export interface BatchRef {
  hash: string;
  at: number;
  pictures: number;
  methods: ImageMethod[];
  part: string;
  /** Whether each method's maps depended on the model (the randomisation check), for the model card. */
  sanity?: { method: ImageMethod; passed: boolean }[];
}

export function batchesOf(projectId: string, modelAssetId: string): BatchRef[] {
  const kept = getAsset(modelAssetId, projectId)?.metadata?.imageExplanations;
  return Array.isArray(kept) ? (kept as BatchRef[]).filter((entry) => typeof entry?.hash === "string") : [];
}

/** Keeps a batch with its model; false when the browser has no private storage. */
export async function keepBatch(projectId: string, modelAssetId: string, batch: ExplanationBatch): Promise<boolean> {
  if (!canUseOpfs() || batch.images.length === 0) return false;
  const asset = getAsset(modelAssetId, projectId);
  if (!asset) return false;
  const stored = await putBlob(projectId, new Blob([JSON.stringify(batch)], { type: "application/json" }));
  const entry: BatchRef = { hash: stored.hash, at: batch.at, pictures: batch.images.length, methods: batch.methods, part: batch.part, sanity: batch.sanity.map(({ method, passed }) => ({ method, passed })) };
  const all = [entry, ...batchesOf(projectId, modelAssetId).filter((other) => other.hash !== stored.hash)];
  for (const dropped of all.slice(KEPT)) await releaseBlob(projectId, dropped.hash).catch(() => {});
  upsertAsset({ ...asset, metadata: { imageExplanations: all.slice(0, KEPT) } }, projectId);
  return true;
}

export async function loadBatch(projectId: string, ref: BatchRef): Promise<ExplanationBatch | null> {
  const blob = await getBlobByHash(projectId, ref.hash);
  if (!blob) return null;
  try {
    const parsed = JSON.parse(await blob.text()) as ExplanationBatch;
    return Array.isArray(parsed.images) ? parsed : null;
  } catch {
    return null;
  }
}

/** How many model passes explaining `pictures` takes: one answer each, one for saliency and Grad-CAM, one per step for integrated gradients (twice that when it has to double). */
export function passesFor(pictures: number, methods: readonly ImageMethod[], steps: number): number {
  return pictures * (1 + (methods.includes("saliency") ? 1 : 0) + (methods.includes("gradcam") ? 1 : 0) + (methods.includes("integrated") ? steps : 0));
}
