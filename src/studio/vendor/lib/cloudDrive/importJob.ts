"use client";

// The "driveImport" branch of DataHub's import job: files of Google Drive or OneDrive become datasets in this browser. In order: sign-in (never a window: a job that needs one says so and
// is retried after the person signs in), a fresh look at each file, a check that there is room, the download straight into browser storage, a check that each file is still the one it was,
// the ordinary ingest a dropped file goes through, and a record of where it came from.
//
// The job's input names the account and the files. It never holds a token, a download address or a resource key: jobs are saved to IndexedDB.

import type { JobContext } from "@/lib/jobs/types";
import { createByteReporter } from "@/lib/jobs/throughput";
import { getBlobByHash, markStoredFile, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DriveItemRef, DriveRef } from "@/lib/dataHub/model/types";
import type { FolderIngestFile, FolderIngestProgress, FolderIngestResult } from "@/lib/dataHub/ingestFolderDataset";
import { fitsInStorage } from "@/lib/objectStore/selection";
import { touchDriveAccount } from "./accounts";
import { downloadItem, jobLedger, type StoredDriveBytes } from "./download";
import { driveProvider } from "./provider";
import { DriveError, PROVIDER_NAME, type DriveChecksum, type DriveItem, type DriveProvider, type DriveProviderId } from "./types";

export interface DriveImportItem {
  id: string;
  driveId?: string;
  name: string;
  /** Where it sits in the dataset. */
  path: string;
  mimeType?: string;
  size: number;
  revision: string | null;
  /** A Google-native file: the format it is exported as. */
  exportAs?: string;
  shared?: boolean;
}

export interface DriveImportJobInput {
  driveImport: true;
  provider: DriveProviderId;
  accountId: string;
  accountLabel: string;
  datasetName: string;
  /** "single": one file becomes a dataset as a dropped file would. "folder": several files become one dataset that keeps their paths. */
  layout: "single" | "folder";
  items: DriveImportItem[];
  folders?: DriveRef["folders"];
}

export interface DriveImportDeps {
  projectId: string;
  addFile: (file: File, signal: AbortSignal) => Promise<{ id: string | null; datasetIds?: string[] }>;
  ingestFolder: (
    projectId: string,
    datasetName: string,
    files: FolderIngestFile[],
    onProgress: (p: FolderIngestProgress) => void,
    signal: AbortSignal,
  ) => Promise<FolderIngestResult>;
  /** For tests: a provider that answers from memory. */
  provider?: DriveProvider;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Free bytes in browser storage (null when the browser won't say). */
  freeBytes?: () => Promise<number | null>;
}

export const SMALL_FILE_BYTES = 32 * 1024 * 1024;
export const SMALL_FILE_CONCURRENCY = 6;

type Checked = DriveImportItem & { checksum?: DriveChecksum; modifiedTime: string | null };

const handleOf = (item: Pick<DriveImportItem, "id" | "driveId" | "shared">) => ({ id: item.id, ...(item.driveId ? { driveId: item.driveId } : {}), ...(item.shared ? { shared: true } : {}) });

async function browserFreeBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    return estimate?.quota !== undefined ? estimate.quota - (estimate.usage ?? 0) : null;
  } catch {
    return null;
  }
}

const megabytes = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`);

/** Runs `work` over `items`, `limit` at a time; the first failure stops the rest from starting and is raised once the ones running have ended. */
async function runPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>, stop: AbortController): Promise<void> {
  let next = 0;
  let failure: unknown;
  let failed = false;
  const worker = async () => {
    while (!failed && !stop.signal.aborted) {
      const index = next++;
      if (index >= items.length) return;
      try {
        await work(items[index]);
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

/** Fetches the files into browser storage, small ones several at a time, and checks that each is still the file it was. Returns what was stored, in the order of `items`. The caller
 *  clears the job's note of finished files (jobLedger) once what they became is saved. */
export async function fetchDriveItems(
  ctx: JobContext,
  provider: DriveProvider,
  accountId: string,
  items: Checked[],
  options: { projectId: string; sleep?: DriveImportDeps["sleep"] },
): Promise<StoredDriveBytes[]> {
  const stop = new AbortController();
  const relay = () => stop.abort(ctx.signal.reason);
  if (ctx.signal.aborted) stop.abort(ctx.signal.reason);
  else ctx.signal.addEventListener("abort", relay, { once: true });

  const total = items.reduce((sum, i) => sum + i.size, 0);
  const report = createByteReporter(ctx.report, {
    total: total || undefined,
    stage: items.length > 1 ? `Downloading ${items.length} files from ${PROVIDER_NAME[provider.id]}…` : `Downloading ${items[0].name}…`,
  });
  const done = new Array<number>(items.length).fill(0);
  const results: (StoredDriveBytes | null)[] = new Array(items.length).fill(null);
  const ledger = jobLedger(ctx.job?.id);
  let large: Promise<unknown> = Promise.resolve();

  const one = async (index: number) => {
    const item = items[index];
    const key = `${item.id}|${item.revision ?? ""}|${item.exportAs ?? ""}`;
    const kept = await ledger.reuse(options.projectId, key);
    if (kept) {
      results[index] = kept;
      done[index] = kept.size;
      return;
    }
    const asItem: DriveItem = { ...handleOf(item), name: item.name, folder: false, mimeType: item.mimeType, size: item.size, revision: item.revision, modifiedTime: item.modifiedTime, checksum: item.checksum };
    const plan = provider.readPlan(accountId, asItem, { exportAs: item.exportAs });
    const stored = await downloadItem({
      projectId: options.projectId,
      plan,
      signal: stop.signal,
      stoppedByPerson: () => ctx.signal.aborted,
      sleep: options.sleep,
      onBytes: (bytes) => {
        done[index] = bytes;
        report(done.reduce((sum, n) => sum + n, 0));
      },
      onWaiting: () => ctx.report({ stage: "Waiting for the connection. It carries on by itself when it is back." }),
    });
    const changed = () => new DriveError("changed", `${item.name} changed in ${PROVIDER_NAME[provider.id]} while it was being read. Import it again to read the new version.`);
    if (!plan.generated && item.size > 0 && stored.size !== item.size) {
      await releaseBlob(options.projectId, stored.hash).catch(() => {});
      throw changed();
    }
    // the same file as when the download began? (a file edited meanwhile would otherwise be kept as a mixture, or recorded as the wrong version)
    const after = await provider.describe(accountId, handleOf(item), stop.signal);
    if (item.revision && after.revision && after.revision !== item.revision) {
      await releaseBlob(options.projectId, stored.hash).catch(() => {});
      throw changed();
    }
    results[index] = stored;
    done[index] = stored.size;
    await ledger.remember(key, stored);
  };

  try {
    // big files first, one at a time; small ones several at a time around them
    const order = items.map((_, i) => i).sort((a, b) => items[b].size - items[a].size);
    await runPool(
      order,
      SMALL_FILE_CONCURRENCY,
      async (index) => {
        if (items[index].size <= SMALL_FILE_BYTES) return one(index);
        const run = large.then(() => one(index));
        large = run.catch(() => {});
        await run;
      },
      stop,
    );
    report(total);
  } catch (error) {
    // what did arrive is given back (its bytes stay until the storage sweep, so a retry can take them again)
    for (const stored of results) if (stored) await releaseBlob(options.projectId, stored.hash).catch(() => {});
    throw error;
  } finally {
    ctx.signal.removeEventListener("abort", relay);
  }
  return results as StoredDriveBytes[];
}

/** Asks the drive about each file again, refuses what can't be read, and notes what changed since it was picked. */
export async function checkDriveItems(ctx: JobContext, provider: DriveProvider, accountId: string, wanted: DriveImportItem[]): Promise<Checked[]> {
  const checked: Checked[] = [];
  for (let i = 0; i < wanted.length; i++) {
    const item = wanted[i];
    ctx.signal.throwIfAborted();
    ctx.report({ unit: "files", done: i, total: wanted.length, stage: `Checking the files in ${PROVIDER_NAME[provider.id]}…` });
    const now = await provider.describe(accountId, handleOf(item), ctx.signal);
    if (now.canDownload === false) throw new DriveError("cannot-download", `${item.name}: the owner of this file turned off downloading for viewers.`);
    if (item.revision && now.revision && item.revision !== now.revision) ctx.log("info", `${item.name} changed since you picked it; the newest version is imported.`);
    checked.push({
      ...item,
      size: now.size,
      revision: now.revision,
      mimeType: now.mimeType ?? item.mimeType,
      ...(now.driveId && !item.driveId ? { driveId: now.driveId } : {}),
      ...(now.checksum ? { checksum: now.checksum } : {}),
      modifiedTime: now.modifiedTime,
    });
  }
  return checked;
}

export const itemRef = (item: Checked, path: string, stored: StoredDriveBytes): DriveItemRef => ({
  id: item.id,
  ...(item.driveId ? { driveId: item.driveId } : {}),
  name: item.name,
  path,
  ...(item.mimeType ? { mimeType: item.mimeType } : {}),
  size: item.size,
  revision: item.revision,
  ...(item.checksum ? { checksum: item.checksum } : {}),
  modifiedTime: item.modifiedTime,
  ...(item.exportAs ? { exportedAs: item.exportAs } : {}),
  ...(item.shared ? { shared: true } : {}),
  hash: stored.hash,
});

export async function runDriveImport(ctx: JobContext, input: DriveImportJobInput, deps: DriveImportDeps): Promise<{ datasetId: string }> {
  if (input.items.length === 0) throw new Error("Pick at least one file to import.");
  const provider = deps.provider ?? (await driveProvider(input.provider));
  await provider.ensureSignedIn(input.accountId, { shared: input.items.some((i) => i.shared) });
  const items = await checkDriveItems(ctx, provider, input.accountId, input.items);

  const total = items.reduce((sum, i) => sum + i.size, 0);
  const free = await (deps.freeBytes ?? browserFreeBytes)();
  if (!fitsInStorage(total, free)) throw new Error(`These files need ${megabytes(total)}; about ${megabytes(free ?? 0)} is free in this browser. Pick fewer files.`);

  const stored = await fetchDriveItems(ctx, provider, input.accountId, items, { projectId: deps.projectId, sleep: deps.sleep });
  try {
    // OPFS-backed Files: the ingest path reads them lazily from disk, nothing is loaded into memory, and each is marked as the blob it came from so it is not stored twice.
    const files: FolderIngestFile[] = [];
    for (let i = 0; i < items.length; i++) {
      const blob = await getBlobByHash(deps.projectId, stored[i].hash);
      if (!blob) throw new Error(`Couldn't read back ${items[i].name} from browser storage.`);
      const relativePath = input.layout === "single" ? items[i].path.split("/").pop()! : items[i].path;
      files.push({ file: markStoredFile(new File([blob], relativePath.split("/").pop()!), deps.projectId, stored[i].hash), relativePath });
    }

    ctx.report({ stage: "Adding to the library…", pct: undefined, bytesPerSec: undefined, etaSec: undefined });
    let datasetId: string;
    let datasetIds: string[];
    if (input.layout === "single") {
      const added = await deps.addFile(files[0].file, ctx.signal);
      if (!added.id) throw new Error("The downloaded file couldn't be imported. The job log has details.");
      datasetId = added.id;
      datasetIds = added.datasetIds?.length ? added.datasetIds : [added.id];
    } else {
      const result = await deps.ingestFolder(deps.projectId, input.datasetName, files, (p) => ctx.report({ stage: `Indexing ${p.currentPath}…`, unit: "files", done: p.done, total: p.total }), ctx.signal);
      datasetId = result.datasetId;
      datasetIds = [datasetId];
    }

    if (!useDatasetStore.getState().datasets[datasetId]) ctx.log("warn", "The dataset was made, but where it came from could not be recorded on it (it is held in the older storage format).");
    const driveRef: DriveRef = {
      provider: input.provider,
      accountId: input.accountId,
      accountLabel: input.accountLabel,
      ...(input.folders?.length ? { folders: input.folders } : {}),
      layout: input.layout,
      mode: "import",
      items: items.map((item, i) => itemRef(item, files[i].relativePath, stored[i])),
      importedAt: Date.now(),
    };
    for (const id of datasetIds) await useDatasetStore.getState().setDatasetDriveOrigin(id, driveRef);
    await jobLedger(ctx.job?.id).clear();
    await touchDriveAccount(input.accountId).catch(() => {});
    ctx.log("info", `Imported ${items.length.toLocaleString()} file${items.length === 1 ? "" : "s"} from ${PROVIDER_NAME[input.provider]}.`);
    return { datasetId };
  } finally {
    // The ingest path stored its own reference to each blob (same hash, deduped), so the download's reference is dropped either way.
    for (const s of stored) await releaseBlob(deps.projectId, s.hash).catch(() => {});
  }
}
