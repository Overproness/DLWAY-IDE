// Durable, folder-handle-independent browser storage for a trained model artifact — answers the
// plan's gap-table entry directly: "Model persistence in the TF.js editor path depends on
// project-folder handles; without them save calls can be skipped." Reuses the ALREADY-EXISTING
// generic, content-hash-keyed OPFS blob store (lib/dataHub/storage/opfs.ts, backed by
// lib/idb/schema.ts's `blobs` object store, already present at DB_VERSION 1) rather than inventing
// new storage — putBlob/getBlobByHash simply aren't wired into dlway.saveModel/saveCheckpoint yet.
//
// Not wired into the live worker/save flow in P0 — public/tfjs-worker.js and CodeEditor.tsx stay
// untouched; this is additive infrastructure a later ticket (PIPE-005) connects up.

import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { isValidModelArtifactFile, type ModelArtifactFile } from "./modelArtifact";

export interface SavedModelArtifactRef {
  hash: ContentHash;
  size: number;
}

/** Serializes `artifact` (already a plain JSON-serializable object — see modelArtifact.ts) and
 *  stores it as a project blob keyed by content hash. The returned ref is the save
 *  "acknowledgement" the plan's exit evidence calls for: a verifiable identity for what was
 *  actually written, not just a fire-and-forget path string. */
export async function saveModelArtifact(projectId: string, artifact: ModelArtifactFile): Promise<SavedModelArtifactRef> {
  const json = JSON.stringify(artifact);
  const stored = await putBlob(projectId, new Blob([json], { type: "application/json" }));
  return { hash: stored.hash, size: stored.size };
}

/** Returns null (never throws) for a missing hash or corrupt/non-artifact content — the same
 *  "fall back gracefully" contract this codebase's other storage readers use (e.g.
 *  loadDatasetSource.ts). */
export async function loadModelArtifact(projectId: string, hash: ContentHash): Promise<ModelArtifactFile | null> {
  const file = await getBlobByHash(projectId, hash);
  if (!file) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return null;
  }
  return isValidModelArtifactFile(parsed) ? parsed : null;
}
