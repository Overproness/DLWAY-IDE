// The generalized, project-scoped asset resolver plan §6.1 calls for ("Project-scoped lookup,
// exact versions, readiness, source/code snapshots, schema and completeness"), dispatching by
// AssetBinding.expectedType to the resolver that already exists for that asset kind. Does not
// replace resolveDatasetVersion.ts (P0, unmodified) — generalizes on top of it.

import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { resolveDatasetVersion } from "./resolveDatasetVersion";
import { resolveRecipeSnapshot } from "./snapshotStore";
import type { AssetBinding, AssetSnapshot } from "../types";

export type ResolveAssetBindingResult =
  | { ok: true; kind: "dataset"; version: DatasetVersion }
  | { ok: true; kind: "recipeSnapshot"; snapshot: AssetSnapshot }
  | { ok: false; reason: string; message: string };

export async function resolveAssetBinding(binding: AssetBinding): Promise<ResolveAssetBindingResult> {
  if (binding.expectedType === "dataSource") {
    if (binding.policy === "pinned" && !binding.versionId) {
      return { ok: false, reason: "missing-version-id", message: `Binding for asset "${binding.assetId}" is pinned but has no versionId.` };
    }
    const result = await resolveDatasetVersion(
      binding.projectId,
      binding.assetId,
      binding.policy === "pinned" ? { policy: "pinned", versionId: binding.versionId! } : { policy: "latestReady" },
    );
    if (!result.ok) return { ok: false, reason: result.reason, message: result.message };
    return { ok: true, kind: "dataset", version: result.version };
  }

  if (binding.expectedType === "transformRecipe") {
    if (binding.policy === "pinned" && !binding.configSnapshotHash) {
      return { ok: false, reason: "missing-snapshot-hash", message: `Binding for asset "${binding.assetId}" is pinned but has no configSnapshotHash.` };
    }
    const result = await resolveRecipeSnapshot(
      binding.projectId,
      binding.assetId,
      binding.policy === "pinned" ? { policy: "pinned", configSnapshotHash: binding.configSnapshotHash! } : { policy: "latestAtAdmission" },
    );
    if (!result.ok) return { ok: false, reason: result.reason, message: result.message };
    return { ok: true, kind: "recipeSnapshot", snapshot: result.snapshot };
  }

  return {
    ok: false,
    reason: "unsupported-asset-type",
    message: `No resolver for asset type "${binding.expectedType}" yet.`,
  };
}
