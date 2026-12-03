// Content-addressed storage for AssetSnapshot — the immutable, hashed config a PipelineRevision
// pins a recipe/model-graph/etc. binding to at publish time (plan §8.2). Keyed [projectId,
// contentHash] in the `assetSnapshots` IDB store, the same shape as lib/dataHub/storage/opfs.ts's
// `blobs` store, for the same reason: content addressing makes a snapshot naturally idempotent to
// re-write and self-sufficient even if the original asset later changes or disappears.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { getRecipe } from "@/lib/dataHub/transform/recipeStore";
import type { AssetSnapshot } from "../types";

export interface SnapshotConfigInput {
  projectId: string;
  originalAssetId: string;
  originalAssetVersion: number;
  serialized: unknown;
  schemaVersion: number;
  adapterVersion: number;
}

/** Computes contentHash from `serialized` — does NOT persist. Callers decide whether/when to
 *  putAssetSnapshot(); snapshotConfig() alone lets a caller check "would this be a new hash?"
 *  before writing. */
export async function snapshotConfig(input: SnapshotConfigInput): Promise<AssetSnapshot> {
  const json = JSON.stringify(input.serialized);
  const contentHash = await hashBlob(new Blob([json], { type: "application/json" }));
  return {
    projectId: input.projectId,
    contentHash,
    originalAssetId: input.originalAssetId,
    originalAssetVersion: input.originalAssetVersion,
    serialized: input.serialized,
    schemaVersion: input.schemaVersion,
    adapterVersion: input.adapterVersion,
  };
}

export async function putAssetSnapshot(snapshot: AssetSnapshot): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "assetSnapshots", snapshot);
}

export async function getAssetSnapshot(projectId: string, contentHash: string): Promise<AssetSnapshot | undefined> {
  const db = await openStudioDb();
  return idbGet<AssetSnapshot>(db, "assetSnapshots", [projectId, contentHash]);
}

export type ResolveRecipeSnapshotPolicy = { policy: "pinned"; configSnapshotHash: string } | { policy: "latestAtAdmission" };

export type ResolveRecipeSnapshotResult =
  | { ok: true; snapshot: AssetSnapshot }
  | { ok: false; reason: "recipe-not-found" | "snapshot-not-found" | "snapshot-hash-mismatch"; message: string };

/** Resolves a transformRecipe binding to an AssetSnapshot. "pinned" looks up the already-stored
 *  snapshot by hash first — self-sufficient even if the source recipe asset later changes or is
 *  deleted — falling back to verifying the live recipe's own content hash matches only if no
 *  stored snapshot exists yet (e.g. replaying a revision imported from elsewhere). "latestAtAdmission"
 *  always builds+persists a fresh snapshot from the recipe's current saved pipeline. */
export async function resolveRecipeSnapshot(
  projectId: string,
  recipeAssetId: string,
  policy: ResolveRecipeSnapshotPolicy,
): Promise<ResolveRecipeSnapshotResult> {
  if (policy.policy === "pinned") {
    const existing = await getAssetSnapshot(projectId, policy.configSnapshotHash);
    if (existing) return { ok: true, snapshot: existing };

    const recipe = await getRecipe(recipeAssetId);
    if (!recipe) {
      return { ok: false, reason: "recipe-not-found", message: `Recipe asset "${recipeAssetId}" not found and no stored snapshot for hash "${policy.configSnapshotHash}".` };
    }
    if (recipe.hash !== policy.configSnapshotHash) {
      return {
        ok: false,
        reason: "snapshot-hash-mismatch",
        message: `Recipe asset "${recipeAssetId}"'s current content hash "${recipe.hash}" does not match the pinned snapshot hash "${policy.configSnapshotHash}".`,
      };
    }
    const snapshot = await snapshotConfig({
      projectId,
      originalAssetId: recipeAssetId,
      originalAssetVersion: 1,
      serialized: recipe.pipeline,
      schemaVersion: 1,
      adapterVersion: 1,
    });
    await putAssetSnapshot(snapshot);
    return { ok: true, snapshot };
  }

  const recipe = await getRecipe(recipeAssetId);
  if (!recipe) {
    return { ok: false, reason: "recipe-not-found", message: `Recipe asset "${recipeAssetId}" not found.` };
  }
  const snapshot = await snapshotConfig({
    projectId,
    originalAssetId: recipeAssetId,
    originalAssetVersion: 1,
    serialized: recipe.pipeline,
    schemaVersion: 1,
    adapterVersion: 1,
  });
  await putAssetSnapshot(snapshot);
  return { ok: true, snapshot };
}
