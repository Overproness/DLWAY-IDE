// Content-hash duplicate detection for the Add Data wizard's "already exists in <dataset> —
// Link it / Keep copy" step (design artboard 5b: "annotations.json already exists in
// street-scenes v2 (same hash)"). A pure, one-shot IDB query — not a Zustand store method, since
// nothing needs to reactively subscribe to it — built entirely from indexes that already existed
// (lib/idb/schema.ts's `blobs` store keyed [projectId, hash], `trees`'s `by_hash` index, and
// `versions`'/`datasets`' `by_project` indexes), not a new index or store.
//
// Correctness note: `trees.by_hash` is a GLOBAL index (every project's tree rows share one
// object store), so a hash match there isn't itself proof the content exists in THIS project —
// only the `blobs` existence check (keyed by [projectId, hash]) is project-scoped on its own.
// This function checks both: the blobs row proves the hash is known to this project at all, and
// cross-referencing tree rows against this project's own versions (via `versions`'s `by_project`
// index) finds which dataset(s) actually reference it.

import { openStudioDb } from "@/lib/idb/schema";
import { get as idbGet, getAllByIndex } from "@/lib/idb/db";
import type { ContentHash, Dataset, DatasetAsset, DatasetVersion } from "../model/types";

export interface DuplicateDatasetMatch {
  datasetId: string;
  datasetName: string;
  versionNumber: number;
}

/** Empty when the hash isn't known to this project, or (a real but unlikely case, e.g. a blob row
 *  surviving a version's own deletion pending gcProject's sweep) when no live, non-trashed dataset
 *  actually references it. Returns at most one match per dataset — a caller only needs to know
 *  "does this content already exist here," not every version that happens to share it. */
export async function findDatasetsByContentHash(projectId: string, hash: ContentHash): Promise<DuplicateDatasetMatch[]> {
  const db = await openStudioDb();

  const blobRow = await idbGet(db, "blobs", [projectId, hash]);
  if (!blobRow) return [];

  const treeRows = await getAllByIndex<DatasetAsset>(db, "trees", "by_hash", hash);
  if (treeRows.length === 0) return [];
  const treeIds = new Set(treeRows.map((r) => r.treeId));

  const projectVersions = await getAllByIndex<DatasetVersion>(db, "versions", "by_project", projectId);
  const matchingVersions = projectVersions.filter((v) => treeIds.has(v.treeId));
  if (matchingVersions.length === 0) return [];

  const projectDatasets = await getAllByIndex<Dataset>(db, "datasets", "by_project", projectId);
  const datasetById = new Map(projectDatasets.map((d) => [d.id, d]));

  const results: DuplicateDatasetMatch[] = [];
  const seenDatasetIds = new Set<string>();
  for (const v of matchingVersions) {
    if (seenDatasetIds.has(v.datasetId)) continue;
    const ds = datasetById.get(v.datasetId);
    if (!ds || ds.deletedAt) continue; // a trashed dataset isn't a meaningful "already exists" to surface
    seenDatasetIds.add(v.datasetId);
    results.push({ datasetId: ds.id, datasetName: ds.name, versionNumber: v.versionNumber });
  }
  return results;
}
