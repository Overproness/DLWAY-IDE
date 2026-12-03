// Ingests a whole folder as ONE Dataset with a real multi-file tree (chunk 2's by_parent-indexed
// `trees` store; DatasetVersion.primaryAssetPath: null for "no single primary file") — the
// prerequisite the Structure Manager's Roles/Splits/Links/Manifest tabs (design artboards 4a-4h)
// all assume already exists. Investigated before building anything: today's DataHub.tsx ingest
// (handleOpenFolder/handleDroppedFiles) deliberately scatters a folder drop into N separate
// single-file Datasets — or merges media into one manifest table — for the "I'm just uploading a
// pile of unrelated files" case. This is a genuinely different, new, opt-in entry point for "this
// folder IS one structured ML dataset" (a COCO/YOLO/ImageFolder tree, say) — it does not replace
// or change either existing path, both of which stay byte-for-byte as they were.
//
// The model layer needed zero changes: datasetStore.addVersion already accepts a full
// DatasetAsset[] and computes one shared treeId from it (see computeTreeId in model/types.ts) —
// nothing before this pass ever called it with more than one asset, but the multi-asset shape was
// built into the model from chunk 2 onward.

import { putBlob } from "./storage/opfs";
import { detectFileFormat } from "./formats/detectFile";
import { useDatasetStore } from "./store/datasetStore";
import type { DatasetAsset } from "./model/types";

export interface FolderIngestFile {
  file: File;
  /** POSIX, relative to the folder root, no leading slash — e.g. "images/train/0001.jpg". */
  relativePath: string;
}

export interface FolderIngestProgress {
  done: number;
  total: number;
  currentPath: string;
  /** Cumulative bytes stored across every file so far, including the one in flight. */
  bytesDone: number;
  bytesTotal: number;
}

export interface FolderIngestResult {
  datasetId: string;
  fileCount: number;
  totalBytes: number;
}

function splitParent(relativePath: string): { parentPath: string; name: string } {
  const idx = relativePath.lastIndexOf("/");
  return idx === -1
    ? { parentPath: "", name: relativePath }
    : { parentPath: relativePath.slice(0, idx), name: relativePath.slice(idx + 1) };
}

/** Uploads every file in `files` as one DatasetAsset row under one new Dataset, storing each
 *  through chunk 3's real per-project content-addressed blobs (dedup for free — two identical
 *  files anywhere in the tree share one blob). Sequential, not parallel, by design: putBlob
 *  already streams each file, and a tree of thousands of files shouldn't open thousands of
 *  concurrent OPFS writes at once — the same sequential shape every existing ingest path
 *  (addFile's own folder walk included) already uses. `role` is stamped "primary" for every file
 *  here — a storage-level "this is a real, first-class file" marker, not a semantic tag; nothing
 *  reads AssetRole today for behavior, and the Structure Manager's own Roles tab (image/
 *  annotation/label/etc., a distinct concept — see that pass's own notes) is what actually assigns
 *  meaning to each file, not ingest. */
export async function ingestFolderAsDataset(
  projectId: string,
  datasetName: string,
  files: FolderIngestFile[],
  onProgress?: (progress: FolderIngestProgress) => void,
  signal?: AbortSignal,
): Promise<FolderIngestResult> {
  const assets: DatasetAsset[] = [];
  let totalBytes = 0;
  const now = Date.now();
  const bytesTotal = files.reduce((sum, f) => sum + f.file.size, 0);
  let lastByteEmit = 0;

  for (let i = 0; i < files.length; i++) {
    // Checked once per file (in addition to putBlob's own mid-file abort below) — the natural
    // granularity for a tree of many small files, most of which finish well before their own
    // stream has a meaningful chance to observe the signal mid-write. A blob already written for
    // an earlier file in this loop is left as-is: no Dataset/DatasetVersion ever gets created to
    // reference it (that only happens once, after the full loop, below), so it's simply an
    // unreferenced blob gcProject's existing zero-ref sweep already knows how to reclaim — no
    // special cancellation cleanup needed here.
    signal?.throwIfAborted();
    const { file, relativePath } = files[i];
    // Mid-file byte updates only once a file has been writing for a moment — small files just
    // report on completion, so a tree of thumbnails doesn't flood the job store.
    lastByteEmit = Date.now();
    const stored = await putBlob(projectId, file, {
      signal,
      onProgress: (bytes) => {
        const t = Date.now();
        if (t - lastByteEmit < 250) return;
        lastByteEmit = t;
        onProgress?.({ done: i, total: files.length, currentPath: relativePath, bytesDone: totalBytes + bytes, bytesTotal });
      },
    });
    const detection = await detectFileFormat(file);
    const { parentPath, name } = splitParent(relativePath);
    assets.push({
      treeId: "", // datasetStore computes this from the full asset list, once
      path: relativePath,
      parentPath,
      name,
      nameLower: name.toLowerCase(),
      kind: "file",
      role: "primary",
      formatId: detection.formatId,
      blob: { hash: stored.hash, size: stored.size, contentType: file.type || undefined },
      addedAt: now,
    });
    totalBytes += stored.size;
    onProgress?.({ done: i + 1, total: files.length, currentPath: relativePath, bytesDone: totalBytes, bytesTotal });
  }

  const dataset = await useDatasetStore.getState().addDataset({
    name: datasetName,
    // "manifest" is the kind whose canonical view is already "one row per asset" (see
    // DatasetKind's own doc comment and artboard 4d/4h's identical framing for the Manifest tab)
    // — the right default for a tree with no role mapping applied yet.
    kind: "manifest",
    origin: "data_hub",
    initialVersion: {
      createdBy: "import",
      assets,
      primaryAssetPath: null, // no single primary file — a directory dataset
      stats: { fileCount: files.length, totalBytes, rowCount: files.length, columnCount: null },
    },
  });

  return { datasetId: dataset.id, fileCount: files.length, totalBytes };
}
