// The next version of a dataset that follows files kept somewhere else (a cloud bucket, a drive): files that have not changed keep the bytes already stored, changed ones get the new
// bytes, removed ones go, and new ones are added.

import type { DatasetAsset, DatasetVersion } from "./model/types";
import { useDatasetStore } from "./store/datasetStore";

export interface SyncedBlob {
  hash: string;
  size: number;
  formatId: string;
}

export interface SyncedVersionInput {
  datasetId: string;
  version: DatasetVersion;
  /** Asset paths that are gone. */
  removedPaths: Set<string>;
  /** Asset path → the new bytes of it. */
  replaced: Map<string, SyncedBlob>;
  added: (SyncedBlob & { path: string })[];
  label: string;
}

/** Makes the new version, marked `sync`, and returns it. */
export async function addSyncedVersion({ datasetId, version, removedPaths, replaced, added, label }: SyncedVersionInput): Promise<DatasetVersion> {
  const store = useDatasetStore.getState();
  const singleFile = version.primaryAssetPath !== null;
  const current = await store.listAllAssets(version.treeId);
  const now = Date.now();
  const assets: DatasetAsset[] = [];
  for (const asset of current) {
    if (asset.kind !== "file" || removedPaths.has(asset.path)) continue;
    const blob = replaced.get(asset.path);
    if (!blob) {
      assets.push(asset);
      continue;
    }
    // the new bytes: what was worked out from the old ones (a parsed table, a row index, a schema) does not hold for them, and is worked out again when the file is read
    assets.push({ treeId: "", path: asset.path, parentPath: asset.parentPath, name: asset.name, nameLower: asset.nameLower, kind: "file", role: asset.role, formatId: blob.formatId, blob: { hash: blob.hash, size: blob.size, contentType: asset.blob?.contentType }, addedAt: now });
  }
  for (const file of added) {
    const slash = file.path.lastIndexOf("/");
    const name = file.path.slice(slash + 1);
    assets.push({ treeId: "", path: file.path, parentPath: slash < 0 ? "" : file.path.slice(0, slash), name, nameLower: name.toLowerCase(), kind: "file", role: "primary", formatId: file.formatId, blob: { hash: file.hash, size: file.size }, addedAt: now });
  }
  const totalBytes = assets.reduce((sum, a) => sum + (a.blob?.size ?? 0), 0);
  return store.addVersion(datasetId, {
    createdBy: "sync",
    assets,
    primaryAssetPath: version.primaryAssetPath,
    ...(singleFile ? {} : { schema: version.schema }),
    stats: { fileCount: assets.length, totalBytes, rowCount: singleFile ? null : assets.length, columnCount: singleFile ? null : version.stats.columnCount },
    label,
  });
}
