// Brings one drive file's bytes into this browser's blob store. A binary file goes in parts that survive a dropped connection, a closed tab and a reload (lib/net/downloads); a Google
// export is made on request, so it is read in one go. Either way the bytes go straight into browser storage.
//
// A job of several files also keeps a note of the ones it finished, so that retrying it (after signing in again) does not fetch them a second time.

import { del as idbDel, get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getBlobByHash, putBlob, retainBlob } from "@/lib/dataHub/storage/opfs";
import { canResumeDownloads, downloadId, fetchResumable, forgetDownload } from "@/lib/net/downloads/fetchFile";
import { chunkBytesForLimit, downloadControls, getDownloadLimit } from "@/lib/net/importPace";
import { readBody } from "@/lib/net/readBody";
import type { ReadPlan } from "./types";

export interface StoredDriveBytes {
  hash: string;
  size: number;
}

export interface DownloadItemOptions {
  projectId: string;
  plan: ReadPlan;
  signal: AbortSignal;
  /** Whether the person stopped it (`signal` also aborts when another file of the same job fails: then the parts fetched so far are kept for the retry). */
  stoppedByPerson?: () => boolean;
  onBytes?: (done: number) => void;
  /** The connection dropped and the download is waiting for it. */
  onWaiting?: () => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export async function downloadItem(options: DownloadItemOptions): Promise<StoredDriveBytes> {
  const { plan, signal, projectId } = options;
  signal.throwIfAborted();

  if (!plan.generated && canResumeDownloads()) {
    const id = downloadId(`drive-${projectId}`, plan.url);
    const result = await fetchResumable({
      id,
      url: plan.url,
      fetch: plan.fetch,
      signal,
      expectedSha256: plan.expectedSha256,
      controls: downloadControls(),
      chunkBytes: chunkBytesForLimit(getDownloadLimit()),
      sleep: options.sleep,
      onProgress: (done) => options.onBytes?.(done),
      onStatus: (record) => {
        if (record.status === "waiting-for-network") options.onWaiting?.();
      },
    });
    if (!result.ok) {
      // Stopped by the person: nothing is kept. Stopped by the network, the drive or another file's failure: the parts are kept for the retry.
      if (signal.aborted) {
        if (options.stoppedByPerson?.() ?? true) await forgetDownload(id);
        throw new DOMException("Aborted", "AbortError");
      }
      throw plan.failure(result.reason);
    }
    const stored = await putBlob(projectId, result.blob, { signal });
    await forgetDownload(id);
    return { hash: stored.hash, size: stored.size };
  }

  let response: Response;
  try {
    response = await plan.fetch(plan.url, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw plan.failure(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) throw plan.failure(`The server refused the download (${response.status}).`, response.status);
  if (plan.generated) {
    const blob = await readBody(response, { signal, bytesPerSecond: getDownloadLimit(), onProgress: (done) => options.onBytes?.(done) });
    const stored = await putBlob(projectId, blob, { signal });
    return { hash: stored.hash, size: stored.size };
  }
  const body = response.body ?? (await response.blob()).stream();
  const stored = await putBlob(projectId, { stream: () => body }, { signal, onProgress: (done) => options.onBytes?.(done) });
  return { hash: stored.hash, size: stored.size };
}

// ─── What a job has already fetched ──────────────────────────────────────────

const ledgerKey = (jobId: string) => `cloudDrive.job.${jobId}`;
type Ledger = Record<string, StoredDriveBytes>;

async function readLedger(jobId: string): Promise<Ledger> {
  try {
    const row = await idbGet<{ key: string; value: Ledger }>(await openStudioDb(), "kv", ledgerKey(jobId));
    return row?.value ?? {};
  } catch {
    return {};
  }
}

/** The files a job has finished, so a retry of the same job does not fetch them again. */
export function jobLedger(jobId: string | undefined) {
  let pending: Promise<unknown> = Promise.resolve();
  return {
    /** The bytes kept for this key, taking a reference to them; null when there are none (or they are gone). */
    async reuse(projectId: string, key: string): Promise<StoredDriveBytes | null> {
      if (!jobId) return null;
      const kept = (await readLedger(jobId))[key];
      if (!kept || !(await getBlobByHash(projectId, kept.hash))) return null;
      await retainBlob(projectId, kept.hash);
      return kept;
    },
    remember(key: string, value: StoredDriveBytes): Promise<unknown> {
      if (!jobId) return Promise.resolve();
      // writes are queued: files finish several at a time and each rewrites the whole note
      pending = pending.then(async () => {
        try {
          await idbPut(await openStudioDb(), "kv", { key: ledgerKey(jobId), value: { ...(await readLedger(jobId)), [key]: value } });
        } catch {
          // without the note a retry downloads again, nothing worse
        }
      });
      return pending;
    },
    async clear(): Promise<void> {
      if (!jobId) return;
      await pending.catch(() => {});
      try {
        await idbDel(await openStudioDb(), "kv", ledgerKey(jobId));
      } catch {
        // nothing to remove
      }
    },
  };
}
