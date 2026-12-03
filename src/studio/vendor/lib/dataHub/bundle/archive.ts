"use client";

// Archive to disk: an archived dataset's bytes move out of browser storage (OPFS) into a .dlway
// bundle inside the project folder, and come back on Restore. Its metadata — dataset, versions,
// trees, schema, profiles — stays in IndexedDB, so it's still listed, searchable and sized.
//
// Offload order is what keeps this safe: write the bundle, re-open it and re-hash every file, and
// only then release browser copies. Files another dataset still uses are never released, so the
// storage freed can be less than the bundle's size.

import { useDatasetStore } from "../store/datasetStore";
import { clearBlobReferences, gcProject } from "../storage/opfs";
import { hashBlob } from "../storage/hash";
import { getAllByIndex, getAll as idbGetAll } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { ContentHash, Dataset, DatasetAsset, DatasetVersion } from "../model/types";
import { exportToTarget, planExport } from "./exportBundle";
import { importBundle, readBundle } from "./importBundle";
import { assetBlobRefs, blobPath, isVerifiableHash } from "./format";
import { entryBlob } from "./zip";
import { ensureSubdirectory, findFile } from "./projectFolder";

export const ARCHIVE_DIR = [".dlway", "archive"];

export function archivePathFor(datasetId: string): string {
  return `${ARCHIVE_DIR.join("/")}/${datasetId}.dlway`;
}

export class ArchiveFileMissingError extends Error {
  constructor(readonly bundlePath: string) {
    super(`The archive file isn't at ${bundlePath} in the project folder. Locate it, or remove the dataset.`);
    this.name = "ArchiveFileMissingError";
  }
}

async function treeHashes(treeIds: Iterable<string>): Promise<Set<ContentHash>> {
  const db = await openStudioDb();
  const hashes = new Set<ContentHash>();
  for (const treeId of treeIds) {
    const rows = await idbGetAll<DatasetAsset>(db, "trees", IDBKeyRange.bound([treeId, ""], [treeId, "￿"]));
    for (const row of rows) for (const ref of assetBlobRefs(row)) hashes.add(ref.hash);
  }
  return hashes;
}

/** Blob hashes used by any version of any *other* dataset in the project. */
export async function hashesUsedElsewhere(projectId: string, datasetId: string): Promise<Set<ContentHash>> {
  const db = await openStudioDb();
  const versions = await getAllByIndex<DatasetVersion>(db, "versions", "by_project", projectId);
  const ownTrees = new Set(versions.filter((v) => v.datasetId === datasetId).map((v) => v.treeId));
  // A tree shared with another dataset (identical content) counts as used elsewhere too.
  const otherTrees = new Set(versions.filter((v) => v.datasetId !== datasetId).map((v) => v.treeId));
  const shared = await treeHashes(otherTrees);
  for (const treeId of ownTrees) if (otherTrees.has(treeId)) for (const h of await treeHashes([treeId])) shared.add(h);
  return shared;
}

export interface OffloadResult {
  archive: NonNullable<Dataset["archive"]>;
}

export async function offloadDataset(
  projectId: string,
  datasetId: string,
  folder: FileSystemDirectoryHandle,
  opts: { signal?: AbortSignal; onProgress?: (stage: "writing" | "verifying", done: number, total: number) => void } = {},
): Promise<OffloadResult> {
  const store = useDatasetStore.getState();
  const dataset = store.datasets[datasetId];
  if (!dataset) throw new Error("That dataset no longer exists.");
  if (dataset.archive) throw new Error(`${dataset.name} is already archived to disk.`);

  const history = await store.loadVersionHistory(datasetId);
  const plan = await planExport([{ datasetId, versionIds: history.map((v) => v.id) }]);
  const dir = await ensureSubdirectory(folder, ARCHIVE_DIR);
  const name = `${datasetId}.dlway`;
  const bytes = await exportToTarget(projectId, plan, { kind: "directory", dir, name }, { signal: opts.signal, onProgress: (d, t) => opts.onProgress?.("writing", d, t) });

  // Verify what's actually on disk before letting go of anything.
  const written = await (await dir.getFileHandle(name)).getFile();
  const { manifest, byName } = await readBundle(written);
  let checked = 0;
  for (const blob of manifest.blobs) {
    opts.signal?.throwIfAborted();
    const data = await entryBlob(written, byName.get(blobPath(blob.hash))!);
    if (data.size !== blob.size || (isVerifiableHash(blob.hash) && (await hashBlob(data)) !== blob.hash)) {
      throw new Error("The archive written to disk doesn't match the data in the browser, so nothing was removed. Check free disk space and try again.");
    }
    checked += blob.size;
    opts.onProgress?.("verifying", checked, manifest.totalBytes);
  }

  const shared = await hashesUsedElsewhere(projectId, datasetId);
  let freedBytes = 0;
  for (const blob of manifest.blobs) {
    if (shared.has(blob.hash)) continue;
    await clearBlobReferences(projectId, blob.hash);
    freedBytes += blob.size;
  }
  await gcProject(projectId);

  const archive = { location: "disk" as const, bundlePath: archivePathFor(datasetId), bytes, freedBytes, verifiedAt: Date.now() };
  await store.setArchiveState(datasetId, { archivedAt: dataset.archivedAt ?? Date.now(), archive });
  return { archive };
}

export async function restoreDataset(
  projectId: string,
  datasetId: string,
  folder: FileSystemDirectoryHandle,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void; file?: File } = {},
): Promise<void> {
  const store = useDatasetStore.getState();
  const current = store.datasets[datasetId];
  if (!current?.archive) throw new Error("That dataset isn't archived to disk.");
  const handle = opts.file ? null : await findFile(folder, current.archive.bundlePath);
  if (!opts.file && !handle) throw new ArchiveFileMissingError(current.archive.bundlePath);
  const file = opts.file ?? (await handle!.getFile());

  const { manifest } = await readBundle(file);
  if (!manifest.datasets.some((d) => d.id === datasetId)) throw new Error("That file is an archive of a different dataset.");
  await importBundle(projectId, file, { mode: "restore", signal: opts.signal, onProgress: opts.onProgress });

  // The bundle holds the dataset as it was when archived; keep any rename, tags or schema edits
  // made since, and clear the archive state.
  await store.putDatasetRecord({ ...current, archivedAt: undefined, archive: undefined });

  if (handle) {
    try {
      const dir = await ensureSubdirectory(folder, ARCHIVE_DIR);
      await dir.removeEntry(handle.name);
    } catch {
      // Leaving the old archive file behind is harmless.
    }
  }
}
