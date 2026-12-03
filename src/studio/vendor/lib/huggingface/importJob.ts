"use client";

// The "hfImport" branch of DataHub's import job. Two modes:
//
//  - import: each Parquet file streams from the Hub straight into OPFS (never buffered in memory),
//    then goes through the normal ingest path — one file becomes a tabular dataset, several splits
//    become one multi-file dataset laid out the Hub's way (data/train-00000.parquet), which the
//    Structure Manager's template detection recognises.
//  - live: no bytes are copied. The dataset gets one Parquet asset whose `remote` points at the
//    Hub's files; profile, schema and Transform read it over HTTP.
//
// The token is read from lib/huggingface/token.ts at run time — it's never part of the job input,
// which is persisted to IndexedDB.

import type { JobContext } from "@/lib/jobs/types";
import { createByteReporter } from "@/lib/jobs/throughput";
import { canResumeDownloads, downloadId, fetchResumable, forgetDownload, sweepStaleDownloads, WAITING_FOR_CONNECTION } from "@/lib/net/downloads/fetchFile";
import { chunkBytesForLimit, downloadControls, getDownloadLimit } from "@/lib/net/importPace";
import { getBlobByHash, putBlob, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetAsset, DatasetVersion, RemoteParquetRef } from "@/lib/dataHub/model/types";
import type { FolderIngestFile, FolderIngestProgress, FolderIngestResult } from "@/lib/dataHub/ingestFolderDataset";
import { HfError, hfFetch, type HfParquetFile } from "./hubClient";
import { getHfToken } from "./token";

export interface HfImportJobInput {
  hfImport: true;
  mode: "import" | "live";
  repo: string;
  /** Repo commit sha when known; "main" otherwise. */
  revision: string;
  config: string;
  datasetName: string;
  files: HfParquetFile[];
  /** Row count per split when the Hub reported one. */
  rowsBySplit?: Record<string, number>;
  licenseName: string | null;
  gated: boolean;
  private: boolean;
}

export interface HfImportDeps {
  projectId: string;
  addFile: (file: File, signal: AbortSignal) => Promise<{ id: string | null }>;
  ingestFolder: (
    projectId: string,
    datasetName: string,
    files: FolderIngestFile[],
    onProgress: (p: FolderIngestProgress) => void,
    signal: AbortSignal,
  ) => Promise<FolderIngestResult>;
}

/** Hub-style relative path for a file in a multi-split import: data/<split>-<nnnnn>.parquet. */
export function hubStylePath(split: string, index: number): string {
  return `data/${split}-${String(index).padStart(5, "0")}.parquet`;
}

export function remoteKey(input: Pick<HfImportJobInput, "repo" | "revision" | "config" | "files">): string {
  const splits = [...new Set(input.files.map((f) => f.split))].sort().join("+");
  return `hf:${input.repo}@${input.revision}/${input.config}/${splits}`;
}

function hfRefFor(input: HfImportJobInput, files: NonNullable<DatasetVersion["hfRef"]>["files"]): NonNullable<DatasetVersion["hfRef"]> {
  return {
    repo: input.repo,
    revision: input.revision,
    config: input.config,
    splits: [...new Set(input.files.map((f) => f.split))],
    mode: input.mode,
    files,
    licenseName: input.licenseName,
    gated: input.gated,
    private: input.private,
    importedAt: Date.now(),
  };
}

async function createLiveDataset(ctx: JobContext, input: HfImportJobInput): Promise<string> {
  ctx.report({ unit: "steps", done: 0, total: 1, stage: "Linking to Hugging Face…" });
  const store = useDatasetStore.getState();
  const remote: RemoteParquetRef = {
    provider: "huggingface",
    key: remoteKey(input),
    files: input.files.map((f) => ({ url: f.url, size: f.size, split: f.split })),
    requiresToken: input.private || input.gated,
  };
  const totalBytes = input.files.reduce((s, f) => s + f.size, 0);
  const rows = input.rowsBySplit ? Object.values(input.rowsBySplit).reduce((s, n) => s + n, 0) : null;
  const path = `${input.config}.parquet`;
  const asset: DatasetAsset = {
    treeId: "",
    path,
    parentPath: "",
    name: path,
    nameLower: path.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: "parquet",
    blob: null,
    remote,
    rowCount: rows ?? undefined,
    addedAt: Date.now(),
  };
  const dataset = await store.addDataset({ name: input.datasetName, kind: "tabular", origin: "huggingface", initialVersion: {
    createdBy: "import",
    assets: [asset],
    primaryAssetPath: path,
    stats: { fileCount: input.files.length, totalBytes, rowCount: rows, columnCount: null },
    label: "linked to Hugging Face",
  } });
  await store.setDatasetHuggingFaceOrigin(
    dataset.id,
    hfRefFor(
      input,
      input.files.map((f) => ({ path: f.filename, split: f.split, size: f.size })),
    ),
  );
  ctx.report({ unit: "steps", done: 1, total: 1, stage: "Linked" });
  return dataset.id;
}

/** What a failed download says to the person, in the Hub's own terms: the same sentences the plain download gives for the same causes. */
export function downloadFailure(file: HfParquetFile, reason: string): HfError {
  if (/\(401\)/.test(reason)) return new HfError("Hugging Face rejected the token for this dataset.", 401, "auth");
  if (/\(403\)/.test(reason)) return new HfError("Accept this dataset's terms on huggingface.co, then retry.", 403, "gated");
  if (/not found/i.test(reason)) return new HfError(`Downloading ${file.filename} failed: the file was not found on Hugging Face.`, 404, "not-found");
  return new HfError(`Downloading ${file.filename} failed: ${reason}`, null, "other");
}

/**
 * The file in chunks that survive a dropped connection, a reload and a power cut (lib/net/downloads): a retried import carries on from the last whole chunk instead of
 * starting the file again, which is what a 1 GB split needs. The finished file is then streamed into the project's blob store as before.
 */
async function downloadResumably(
  ctx: JobContext,
  projectId: string,
  file: HfParquetFile,
  token: string | null,
  offset: number,
  grandTotal: number,
  label: string,
): Promise<{ hash: string; size: number }> {
  const id = downloadId(`hf-${projectId}`, file.url);
  const report = createByteReporter(ctx.report, { total: file.size, offset, grandTotal, stage: label });
  const result = await fetchResumable({
    id,
    url: file.url,
    signal: ctx.signal,
    // The person's speed cap (Settings → Data saver), if they set one.
    controls: downloadControls(),
    chunkBytes: chunkBytesForLimit(getDownloadLimit()),
    // The token goes through the Hub's own request helper (it adds it only for the Hub's hosts, and the browser drops it on the redirect to the file store).
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => hfFetch(String(input), { token, signal: init?.signal ?? undefined, headers: (init?.headers ?? {}) as Record<string, string> })) as typeof fetch,
    onProgress: (done) => report(done),
    onStatus: (record) => {
      if (record.status === "waiting-for-network") ctx.report({ stage: WAITING_FOR_CONNECTION, bytesPerSec: undefined, etaSec: undefined });
    },
  });
  if (!result.ok) {
    // Stopped by the person: nothing is kept. Stopped by the network or the server: the chunks are kept for the retry.
    if (ctx.signal.aborted) {
      await forgetDownload(id);
      throw new DOMException("Aborted", "AbortError");
    }
    throw downloadFailure(file, result.reason);
  }
  const stored = await putBlob(projectId, result.blob, { signal: ctx.signal, onProgress: report });
  await forgetDownload(id);
  return { hash: stored.hash, size: stored.size };
}

async function downloadToOpfs(
  ctx: JobContext,
  projectId: string,
  file: HfParquetFile,
  token: string | null,
  offset: number,
  grandTotal: number,
  label: string,
): Promise<{ hash: string; size: number }> {
  if (canResumeDownloads()) return downloadResumably(ctx, projectId, file, token, offset, grandTotal, label);
  const res = await hfFetch(file.url, { token, signal: ctx.signal });
  if (!res.ok || !res.body) {
    if (res.status === 401) throw new HfError("Hugging Face rejected the token for this dataset.", 401, "auth");
    if (res.status === 403) throw new HfError("Accept this dataset's terms on huggingface.co, then retry.", 403, "gated");
    throw new HfError(`Downloading ${file.filename} failed: Hugging Face returned ${res.status}.`, res.status, "other");
  }
  const body = res.body;
  const stored = await putBlob(
    projectId,
    { stream: () => body },
    { signal: ctx.signal, onProgress: createByteReporter(ctx.report, { total: file.size, offset, grandTotal, stage: label }) },
  );
  return { hash: stored.hash, size: stored.size };
}

export async function runHuggingFaceImport(ctx: JobContext, input: HfImportJobInput, deps: HfImportDeps): Promise<{ datasetId: string }> {
  if (input.files.length === 0) throw new Error("Pick at least one split to import.");
  if (input.mode === "live") return { datasetId: await createLiveDataset(ctx, input) };

  const token = await getHfToken();
  if ((input.private || input.gated) && !token) {
    throw new HfError(`${input.repo} is private or gated. Add a Hugging Face token in the Hugging Face source, then retry.`, 401, "auth");
  }

  // Downloads given up on long ago (a retry that never came) are cleared so their chunks do not sit in browser storage for good.
  if (canResumeDownloads()) await sweepStaleDownloads().catch(() => {});

  const grandTotal = input.files.reduce((s, f) => s + f.size, 0);
  const downloaded: { file: HfParquetFile; hash: string; size: number }[] = [];
  let offset = 0;
  try {
    for (let i = 0; i < input.files.length; i++) {
      const file = input.files[i];
      const label = input.files.length > 1 ? `Downloading ${file.split} (${i + 1} of ${input.files.length})…` : "Downloading from Hugging Face…";
      const stored = await downloadToOpfs(ctx, deps.projectId, file, token, offset, grandTotal, label);
      downloaded.push({ file, ...stored });
      offset += stored.size;
    }

    // OPFS-backed Files: the ingest path reads them lazily from disk, nothing is loaded into memory.
    const splitIndex = new Map<string, number>();
    const ingestFiles: FolderIngestFile[] = [];
    for (const d of downloaded) {
      const stored = await getBlobByHash(deps.projectId, d.hash);
      if (!stored) throw new Error(`Couldn't read back ${d.file.filename} from browser storage.`);
      const index = splitIndex.get(d.file.split) ?? 0;
      splitIndex.set(d.file.split, index + 1);
      const relativePath = input.files.length === 1 ? `${input.config === "default" ? input.repo.split("/")[1] : input.config}-${d.file.split}.parquet` : hubStylePath(d.file.split, index);
      ingestFiles.push({ file: new File([stored], relativePath.split("/").pop()!, { type: "application/vnd.apache.parquet" }), relativePath });
    }

    let datasetId: string;
    ctx.report({ stage: "Adding to the library…", pct: undefined, bytesPerSec: undefined, etaSec: undefined });
    if (ingestFiles.length === 1) {
      const { id } = await deps.addFile(ingestFiles[0].file, ctx.signal);
      if (!id) throw new Error("The downloaded Parquet file couldn't be imported. The job log has details.");
      datasetId = id;
    } else {
      const result = await deps.ingestFolder(deps.projectId, input.datasetName, ingestFiles, (p) => ctx.report({ stage: `Indexing ${p.currentPath}…`, unit: "files", done: p.done, total: p.total }), ctx.signal);
      datasetId = result.datasetId;
    }

    await useDatasetStore.getState().setDatasetHuggingFaceOrigin(
      datasetId,
      hfRefFor(
        input,
        downloaded.map((d, i) => ({ path: ingestFiles[i].relativePath, split: d.file.split, size: d.size, hash: d.hash })),
      ),
    );
    return { datasetId };
  } finally {
    // The ingest path stored its own reference to each blob (same hash, deduped), so the download's
    // reference is dropped either way — on failure that leaves the bytes for the storage sweep.
    for (const d of downloaded) await releaseBlob(deps.projectId, d.hash).catch(() => {});
  }
}
