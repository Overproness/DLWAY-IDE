// The Add Data wizard's "Link it" action (design artboard 5b: duplicate-by-hash detection ->
// "Link it" vs "Keep copy"). Given a File already proven byte-identical to an existing blob (via
// findDatasetsByContentHash), creates a NEW Dataset that references the EXISTING blob hash
// directly — zero bytes re-uploaded, zero re-hash needed (the caller already computed it for the
// duplicate check) — as opposed to "Keep copy", which is just the normal addFile() ingest path
// (naturally deduped at the storage layer via putBlob's own refCount bump, but producing a
// separate Dataset entry, which is the whole point of "keep copy").
//
// Mirrors ingestFolderDataset.ts's own DatasetAsset-construction shape for a single-file dataset —
// not a new pattern.

import { retainBlob } from "./storage/opfs";
import { detectFileFormat } from "./formats/detectFile";
import { useDatasetStore } from "./store/datasetStore";
import { findDatasetsByContentHash } from "./store/findDuplicateDatasets";
import { openStudioDb } from "@/lib/idb/schema";
import { getAllByIndex } from "@/lib/idb/db";
import type { ContentHash, DatasetVersion } from "./model/types";

export interface LinkExistingBlobResult {
  datasetId: string;
}

export async function linkExistingBlobAsDataset(
  projectId: string,
  file: File,
  hash: ContentHash,
  datasetName: string,
): Promise<LinkExistingBlobResult> {
  await retainBlob(projectId, hash);
  const detection = await detectFileFormat(file);
  const now = Date.now();
  const store = useDatasetStore.getState();
  const matches = await findDatasetsByContentHash(projectId, hash);
  let original;
  let originalVersion;
  for (const match of matches) {
    // Only current versions stay in memory after reload. A duplicate may refer
    // to an older import; resolve that exact saved version, not today's content.
    const version = Object.values(store.versions).find(v => v.datasetId === match.datasetId && v.versionNumber === match.versionNumber)
      ?? (await getAllByIndex<DatasetVersion>(await openStudioDb(), "versions", "by_dataset", [match.datasetId, match.versionNumber]))[0];
    if (!version?.primaryAssetPath || version.projectId !== projectId) continue;
    const asset = await store.getAsset(version.treeId, version.primaryAssetPath);
    if (asset?.blob?.hash !== hash) continue;
    original = asset;
    originalVersion = version;
    break;
  }
  if (original?.parsedTable) await retainBlob(projectId, original.parsedTable.hash);
  if (original?.rowIndex) await retainBlob(projectId, original.rowIndex.hash);
  if (original?.parquet) await retainBlob(projectId, original.parquet.hash);
  const dataset = await useDatasetStore.getState().addDataset({ name: datasetName, kind: "tabular", origin: "data_hub", initialVersion: {
    createdBy: "manual",
    assets: [
      {
        treeId: "",
        path: file.name,
        parentPath: "",
        name: file.name,
        nameLower: file.name.toLowerCase(),
        kind: "file",
        role: "primary",
        formatId: detection.formatId,
        blob: { hash, size: file.size, contentType: file.type || undefined },
        parsedTable: original?.parsedTable,
        rowIndex: original?.rowIndex,
        parquet: original?.parquet,
        headers: original?.headers,
        schema: original?.schema,
        rowCount: original?.rowCount,
        addedAt: now,
      },
    ],
    primaryAssetPath: file.name,
    schema: originalVersion?.schema,
    stats: { fileCount: 1, totalBytes: file.size, rowCount: originalVersion?.stats.rowCount ?? null, columnCount: originalVersion?.stats.columnCount ?? null },
  } });
  return { datasetId: dataset.id };
}
