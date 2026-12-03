// Reads a project's storage into a report. On demand only (when the Storage view opens, or after a delete), and it yields to the
// UI between batches: a project with many files should not freeze the tab.

import { getAll as idbGetAll } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { storageEstimate } from "@/lib/dataHub/storage/opfs";
import { listBlobs } from "@/lib/dataHub/storage";
import { listStorageProviders, type ScanContext } from "./providers";
import type { BrowserUsage, StorageReport } from "./types";
import { computeUsage, type BlobInfo, type ProviderItem } from "./usage";

export interface ScanOptions {
  signal?: AbortSignal;
  /** Called as each provider finishes, with how many are done of how many. */
  onProgress?: (done: number, total: number, label: string) => void;
}

/** A tick that gives the UI a turn at most every ~30 ms, and stops the scan when it was aborted. */
function makeTick(signal?: AbortSignal): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (signal?.aborted) throw new DOMException("The scan was cancelled.", "AbortError");
    if (Date.now() - last < 30) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    last = Date.now();
  };
}

/** The project's blob store: every file it holds, by hash, with its size. A file kept under the old flat store's key is tracked
 *  here only once something has touched it, so those that records name but the store does not yet track are sized from the flat
 *  store itself. */
async function readBlobTable(db: IDBDatabase, projectId: string, named: Set<string>): Promise<Map<string, BlobInfo>> {
  const rows = await idbGetAll<{ hash: string; size: number }>(db, "blobs", IDBKeyRange.bound([projectId, ""], [projectId, "￿"]));
  const table = new Map<string, BlobInfo>(rows.map((row) => [row.hash, { size: row.size }]));
  const untracked = [...named].filter((hash) => hash.startsWith("legacy-") && !table.has(hash));
  if (untracked.length > 0) {
    try {
      const flat = new Map((await listBlobs()).map((entry) => [`legacy-${entry.key}`, entry.size]));
      for (const hash of untracked) if (flat.has(hash)) table.set(hash, { size: flat.get(hash)! });
    } catch {
      /* no flat store in this browser: the files are counted as missing */
    }
  }
  return table;
}

/** Runs every provider and returns what they found, with each item tied to its provider. */
export async function gatherItems(projectId: string, options: ScanOptions = {}): Promise<{ db: IDBDatabase; items: ProviderItem[] }> {
  const db = await openStudioDb();
  const ctx: ScanContext = { projectId, db, signal: options.signal, claimedAssetIds: new Set(), tick: makeTick(options.signal) };
  const providers = listStorageProviders();
  const items: ProviderItem[] = [];
  let done = 0;
  for (const provider of providers) {
    options.onProgress?.(done, providers.length, provider.id);
    for (const item of await provider.scan(ctx)) {
      items.push({ ...item, providerId: provider.id, module: item.module ?? provider.module, hashes: [...item.hashes] });
    }
    done++;
    await ctx.tick();
  }
  options.onProgress?.(done, providers.length, "");
  return { db, items };
}

async function browserUsage(): Promise<BrowserUsage | null> {
  try {
    const estimate = await storageEstimate();
    if (!estimate.quota) return null;
    return { usageBytes: estimate.usage, quotaBytes: estimate.quota, usagePercent: (estimate.usage / estimate.quota) * 100, persisted: estimate.persisted };
  } catch {
    return null;
  }
}

export async function scanProjectStorage(projectId: string, options: ScanOptions = {}): Promise<StorageReport> {
  const { db, items } = await gatherItems(projectId, options);
  const named = new Set<string>();
  for (const item of items) for (const hash of item.hashes) named.add(hash);
  const blobs = await readBlobTable(db, projectId, named);
  const usage = computeUsage(items, blobs);
  return {
    projectId,
    scannedAt: Date.now(),
    modules: usage.modules,
    items: usage.items,
    fileBytes: usage.fileBytes,
    totalBytes: usage.totalBytes,
    browser: await browserUsage(),
  };
}

/** Bytes the project's blob store holds in files of its own (a file under the flat store's key is shared and not counted). */
export async function projectFileBytes(projectId: string): Promise<number> {
  const db = await openStudioDb();
  const rows = await idbGetAll<{ size: number; legacy?: boolean }>(db, "blobs", IDBKeyRange.bound([projectId, ""], [projectId, "￿"]));
  return rows.filter((row) => !row.legacy).reduce((sum, row) => sum + row.size, 0);
}
