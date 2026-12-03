// Durable browser storage for a saved classical model, in the same content-addressed blob store trained neural networks use
// (lib/ml/modelArtifactStore.ts). Kept apart from that module because a classical model is not a TF.js file and must not be read as one.

import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { isClassicalModelFile } from "./file";
import type { ClassicalModelFile } from "./types";

export interface SavedClassicalModelRef {
  hash: ContentHash;
  size: number;
}

export async function saveClassicalModel(projectId: string, file: ClassicalModelFile): Promise<SavedClassicalModelRef> {
  const stored = await putBlob(projectId, new Blob([JSON.stringify(file)], { type: "application/json" }));
  return { hash: stored.hash, size: stored.size };
}

/** Null (never throws) for a missing hash, or content that is not a classical model. */
export async function loadClassicalModel(projectId: string, hash: ContentHash): Promise<ClassicalModelFile | null> {
  const blob = await getBlobByHash(projectId, hash);
  if (!blob) return null;
  try {
    const parsed: unknown = JSON.parse(await blob.text());
    return isClassicalModelFile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
