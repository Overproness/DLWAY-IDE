// The version-aware resolver the rest of the plan calls a prerequisite "everywhere" (plan §7.2,
// §8.2). Today, `loadDatasetSource.ts` and the app's other read paths hardcode
// `store.versions[dataset.currentVersionId]` — a pinned `DatasetVersion` simply cannot be resolved
// once a newer version exists. This resolver bypasses that: it reads the `datasets`/`versions`
// IndexedDB stores directly (lib/idb/schema.ts), not `useDatasetStore`'s in-memory cache, because
// that cache only hydrates each dataset's *current* version unless `loadVersionHistory` was
// separately called — a pinned older version may simply not be in memory yet.
//
// No "primary vs. secondary" distinction: the same function resolves a recipe adapter's primary
// input and any join/union secondary input identically (see adapters/recipeAdapter.ts).

import { openStudioDb } from "@/lib/idb/schema";
import { get as idbGet } from "@/lib/idb/db";
import type { Dataset, DatasetVersion } from "@/lib/dataHub/model/types";

export type DatasetVersionPolicy = { policy: "pinned"; versionId: string } | { policy: "latestReady" };

export type ResolveDatasetVersionResult =
  | { ok: true; version: DatasetVersion }
  | {
      ok: false;
      reason: "dataset-not-found" | "version-not-found" | "version-not-ready" | "version-dataset-mismatch" | "project-mismatch";
      message: string;
    };

/** All persistent lookups must verify project ownership (plan §8.1) — a pipeline in one project
 *  must never resolve a dataset that belongs to another. */
export async function resolveDatasetVersion(
  projectId: string,
  datasetId: string,
  policy: DatasetVersionPolicy,
): Promise<ResolveDatasetVersionResult> {
  const db = await openStudioDb();

  const dataset = await idbGet<Dataset>(db, "datasets", datasetId);
  if (!dataset || dataset.deletedAt || dataset.archive) {
    return { ok: false, reason: "dataset-not-found", message: `No dataset "${datasetId}".` };
  }
  if (dataset.projectId !== projectId) {
    return {
      ok: false,
      reason: "project-mismatch",
      message: `Dataset "${datasetId}" belongs to project "${dataset.projectId}", not "${projectId}".`,
    };
  }

  const versionId = policy.policy === "pinned" ? policy.versionId : dataset.currentVersionId;
  const version = await idbGet<DatasetVersion>(db, "versions", versionId);
  if (!version) {
    return { ok: false, reason: "version-not-found", message: `No dataset version "${versionId}".` };
  }
  if (version.datasetId !== datasetId) {
    return {
      ok: false,
      reason: "version-dataset-mismatch",
      message: `Version "${versionId}" belongs to dataset "${version.datasetId}", not "${datasetId}".`,
    };
  }
  if (version.status !== "ready") {
    return { ok: false, reason: "version-not-ready", message: `Dataset "${datasetId}"'s current version is "${version.status}", not ready.` };
  }

  return { ok: true, version };
}
