// The "bucketImport" branch of DataHub's import job: files in a cloud bucket become a dataset in this browser. Each object streams from the bucket straight into OPFS in ranged parts
// (never held in memory whole), then goes through the normal ingest path — one file becomes a dataset as a dropped file would, several files (or a whole folder of the bucket) become one
// dataset that keeps its folder layout, so the Structure step's detection (COCO, YOLO, ImageFolder, VOC) works as it does for a folder dropped from disk.
//
// The key is read from lib/objectStore/connections.ts at run time. The job's input names the connection by id and lists what to read; it never holds a key or a signed link (jobs are saved
// to IndexedDB).

import type { JobContext } from "@/lib/jobs/types";
import { createByteReporter } from "@/lib/jobs/throughput";
import { getBlobByHash, markStoredFile, putBlob, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { BucketObjectRef, BucketRef } from "@/lib/dataHub/model/types";
import type { FolderIngestFile, FolderIngestProgress, FolderIngestResult } from "@/lib/dataHub/ingestFolderDataset";
import { requestForConnection } from "./connections";
import { redactText } from "./redact";
import { openRangedStream } from "./rangedReader";
import { ObjectStoreError, isArchived, type ObjectEntry, type ObjectStoreRequest } from "./types";

export interface BucketImportObject {
  key: string;
  size: number;
  etag: string | null;
  lastModified: string | null;
  storageClass?: string;
}

export interface BucketImportJobInput {
  bucketImport: true;
  /** "import" copies the files into this browser; "live" links Parquet files to be read in place (linkJob.ts). */
  mode: "import" | "live";
  /** The connection this browser holds. Its key is read when the job runs. */
  connectionId: string;
  datasetName: string;
  /** The folder the import started from ("" for the whole bucket). The dataset's paths are relative to it. */
  prefix: string;
  /** The folders taken whole (ticked as folders): a later check for updates counts a new file in one of them as added. */
  folders?: string[];
  objects: BucketImportObject[];
}

export interface BucketImportDeps {
  projectId: string;
  addFile: (file: File, signal: AbortSignal) => Promise<{ id: string | null }>;
  ingestFolder: (
    projectId: string,
    datasetName: string,
    files: FolderIngestFile[],
    onProgress: (p: FolderIngestProgress) => void,
    signal: AbortSignal,
  ) => Promise<FolderIngestResult>;
  /** For tests: what the requests are sent with, and how a failed part waits. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Files up to this size are fetched several at a time; bigger ones one at a time (a part of each is held in memory while it is written). */
export const SMALL_OBJECT_BYTES = 32 * 1024 * 1024;
export const SMALL_OBJECT_CONCURRENCY = 6;

const withSlash = (prefix: string) => (prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix);

/** The dataset's path for an object: its key without the folder the import started from, or its own name when one file was picked alone. */
export function pathWithin(key: string, prefix: string): string {
  const folder = withSlash(prefix);
  return folder && key.startsWith(folder) ? key.slice(folder.length) : key;
}

/** The deepest folder that holds every key ("a/b/" for a/b/x and a/b/c/y; "" when they share none). */
export function commonFolder(keys: string[]): string {
  if (keys.length === 0) return "";
  const parts = keys.map((key) => key.split("/").slice(0, -1));
  const first = parts[0];
  let depth = 0;
  while (depth < first.length && parts.every((p) => p[depth] === first[depth])) depth++;
  return first.slice(0, depth).map((part) => `${part}/`).join("");
}

/** Runs `work` over `items`, `limit` at a time; the first failure stops the rest from starting and is raised once the ones running have ended. */
async function runPool<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>, stop: AbortController): Promise<void> {
  let next = 0;
  let failure: unknown;
  let failed = false;
  const worker = async () => {
    while (!failed && !stop.signal.aborted) {
      const index = next++;
      if (index >= items.length) return;
      try {
        await work(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
        stop.abort(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failure;
}

/** A serial lock: only one holder at a time, in the order asked. */
function createLock() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(run: () => Promise<T>): Promise<T> => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  };
}

async function requestFor(input: BucketImportJobInput, deps: BucketImportDeps, signal: AbortSignal) {
  const request = await requestForConnection(input.connectionId, { signal, fetchImpl: deps.fetchImpl });
  return { connection: request.connection, request };
}

export async function runBucketImport(ctx: JobContext, input: BucketImportJobInput, deps: BucketImportDeps): Promise<{ datasetId: string }> {
  if (input.objects.length === 0) throw new Error("Pick at least one file to import.");
  const archived = input.objects.filter(isArchived);
  if (archived.length > 0) {
    throw new ObjectStoreError("forbidden", `${archived.length === 1 ? archived[0].key : `${archived.length} of the files`} ${archived.length === 1 ? "is" : "are"} in an archive storage class (${archived[0].storageClass}) and must be restored in the bucket before they can be read.`);
  }

  const { connection, request: baseRequest } = await requestFor(input, deps, ctx.signal);
  const grandTotal = input.objects.reduce((sum, o) => sum + o.size, 0);
  const stop = new AbortController();
  const relay = () => stop.abort(ctx.signal.reason);
  if (ctx.signal.aborted) stop.abort(ctx.signal.reason);
  else ctx.signal.addEventListener("abort", relay, { once: true });
  const request: ObjectStoreRequest = { ...baseRequest, signal: stop.signal };

  const perObject = new Array<number>(input.objects.length).fill(0);
  const reportBytes = createByteReporter(ctx.report, { total: grandTotal, stage: input.objects.length > 1 ? `Downloading ${input.objects.length} files…` : `Downloading ${input.objects[0].key.split("/").pop()}…` });
  let filesDone = 0;
  const downloaded: ({ hash: string; size: number } | null)[] = new Array(input.objects.length).fill(null);
  const onlyOneLarge = createLock();

  const download = async (object: BucketImportObject, index: number) => {
    const entry: ObjectEntry = { key: object.key, size: object.size, etag: object.etag, lastModified: object.lastModified };
    const fetchOne = async () => {
      const stream = openRangedStream(request, {
        entry,
        // once one file has come through, the bucket lets this page read it: a "blocked" read of another is a dropped connection
        storeKnownReachable: () => filesDone > 0,
        signal: stop.signal,
        sleep: deps.sleep,
        onRetry: ({ part, attempt, error }) => ctx.log("warn", `Part ${part} of ${object.key} failed (${redactText(error.message)}); trying again (attempt ${attempt + 1}).`),
      });
      const stored = await putBlob(
        deps.projectId,
        { stream: () => stream },
        {
          signal: stop.signal,
          onProgress: (bytes) => {
            perObject[index] = bytes;
            reportBytes(perObject.reduce((sum, n) => sum + n, 0));
          },
        },
      );
      if (stored.size !== object.size) {
        await releaseBlob(deps.projectId, stored.hash).catch(() => undefined);
        throw new ObjectStoreError("changed", `${object.key} came back with ${stored.size.toLocaleString()} bytes and was ${object.size.toLocaleString()} when it was listed. Start the import again to read the new version.`);
      }
      downloaded[index] = { hash: stored.hash, size: stored.size };
      perObject[index] = stored.size;
      filesDone++;
    };
    if (object.size > SMALL_OBJECT_BYTES) await onlyOneLarge(fetchOne);
    else await fetchOne();
  };

  try {
    // big files first, so the long transfers start while the small ones fill in around them
    const order = input.objects.map((object, index) => ({ object, index })).sort((a, b) => b.object.size - a.object.size);
    await runPool(order, SMALL_OBJECT_CONCURRENCY, ({ object, index }) => download(object, index), stop);
    reportBytes(grandTotal);

    // OPFS-backed Files: the ingest path reads them lazily from disk, nothing is loaded into memory. Each is marked as the blob it came from, so the library step takes another
    // reference to the stored bytes instead of storing them a second time.
    const single = input.objects.length === 1;
    const ingestFiles: FolderIngestFile[] = [];
    for (let i = 0; i < input.objects.length; i++) {
      const stored = await getBlobByHash(deps.projectId, downloaded[i]!.hash);
      if (!stored) throw new Error(`Couldn't read back ${input.objects[i].key} from browser storage.`);
      const relativePath = single ? input.objects[i].key.split("/").pop()! : pathWithin(input.objects[i].key, input.prefix);
      ingestFiles.push({ file: markStoredFile(new File([stored], relativePath.split("/").pop()!), deps.projectId, downloaded[i]!.hash), relativePath });
    }

    ctx.report({ stage: "Adding to the library…", pct: undefined, bytesPerSec: undefined, etaSec: undefined });
    let datasetId: string;
    if (single) {
      const { id } = await deps.addFile(ingestFiles[0].file, ctx.signal);
      if (!id) throw new Error("The downloaded file couldn't be imported. The job log has details.");
      datasetId = id;
    } else {
      const result = await deps.ingestFolder(deps.projectId, input.datasetName, ingestFiles, (p) => ctx.report({ stage: `Indexing ${p.currentPath}…`, unit: "files", done: p.done, total: p.total }), ctx.signal);
      datasetId = result.datasetId;
    }

    // A file the older storage path made (a rare fallback) has no entry in the dataset store to put the origin on; say so instead of leaving a dataset whose origin is quietly missing.
    if (!useDatasetStore.getState().datasets[datasetId]) ctx.log("warn", "The dataset was made, but where it came from could not be recorded on it (it is held in the older storage format).");

    const objects: BucketObjectRef[] = input.objects.map((o, i) => ({ key: o.key, size: o.size, etag: o.etag, lastModified: o.lastModified, path: ingestFiles[i].relativePath, hash: downloaded[i]!.hash }));
    const bucketRef: BucketRef = {
      provider: connection.provider,
      connectionId: connection.id,
      connectionName: connection.name,
      ...(connection.endpoint ? { endpoint: connection.endpoint } : {}),
      region: connection.region,
      bucket: connection.bucket,
      prefix: withSlash(input.prefix),
      ...(input.folders?.length ? { folders: input.folders } : {}),
      mode: "import",
      objects,
      importedAt: Date.now(),
    };
    await useDatasetStore.getState().setDatasetBucketOrigin(datasetId, bucketRef);
    ctx.log("info", `Imported ${filesDone.toLocaleString()} file${filesDone === 1 ? "" : "s"} from ${connection.bucket}.`);
    return { datasetId };
  } finally {
    ctx.signal.removeEventListener("abort", relay);
    // The ingest path stored its own reference to each blob (same hash, deduped), so the download's reference is dropped either way — on failure that leaves the bytes for the storage sweep.
    for (const d of downloaded) if (d) await releaseBlob(deps.projectId, d.hash).catch(() => {});
  }
}
