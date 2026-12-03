// A file fetched so that a dropped connection, a closed tab or a power cut costs one chunk, not the file: the manager (manager.ts) on this browser's own storage (an
// IndexedDB record of how far it got, and the chunks in the origin-private file system). The caller gets the finished file as a Blob to stream wherever it keeps it, and says
// when it is done with it (`forgetDownload`) so the partial files are not left behind.
//
// Where the browser cannot keep that (no IndexedDB or no private file storage), `canResumeDownloads()` is false and the caller uses its plain fetch as before.

import type { PauseGate } from "@/lib/jobs/pauseGate";
import { runDownload, type RunDownloadOptions } from "./manager";
import { opfsSinks } from "./sink";
import { idbDownloadStore } from "./store";
import type { DownloadControls, DownloadResult, DownloadSinks, DownloadStore } from "./types";

export function canResumeDownloads(): boolean {
  try {
    return typeof indexedDB !== "undefined" && typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";
  } catch {
    return false;
  }
}

/** A name for a download that stays the same across visits: the same file asked for again carries on from where it stopped. */
export function downloadId(scope: string, url: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193) >>> 0;
  return `${scope}-${h.toString(16).padStart(8, "0")}-${url.length}`;
}

export interface FetchResumableOptions {
  id: string;
  url: string;
  /** How a request is made (adds a token, say). It receives the range headers the manager sets. */
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number | null) => void;
  controls?: DownloadControls;
  pause?: PauseGate;
  /** The file's published SHA-256, when the source gives one. */
  expectedSha256?: string | null;
  /** Tests and callers with their own storage. */
  store?: DownloadStore;
  sinks?: DownloadSinks;
  chunkBytes?: number;
  onStatus?: RunDownloadOptions["onStatus"];
  /** Tests: how a wait between tries passes. */
  sleep?: RunDownloadOptions["sleep"];
}

let shared: DownloadStore | null = null;
const defaultStore = (): DownloadStore => (shared ??= idbDownloadStore());

/** What a screen says while a download waits for the connection to come back. */
export const WAITING_FOR_CONNECTION = "Waiting for the connection. It carries on by itself when it is back.";

export function fetchResumable(options: FetchResumableOptions): Promise<DownloadResult> {
  return runDownload({
    id: options.id,
    url: options.url,
    fetch: options.fetch,
    signal: options.signal,
    store: options.store ?? defaultStore(),
    sinks: options.sinks ?? opfsSinks(),
    controls: { ...options.controls, ...(options.pause ? { pause: options.pause } : {}) },
    onProgress: options.onProgress,
    onStatus: options.onStatus,
    expectedSha256: options.expectedSha256,
    chunkBytes: options.chunkBytes,
    sleep: options.sleep,
    networkBack: (signal) =>
      new Promise<void>((resolve) => {
        if (typeof window === "undefined") return;
        const done = () => {
          window.removeEventListener("online", done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        window.addEventListener("online", done, { once: true });
        signal?.addEventListener("abort", done, { once: true });
      }),
  });
}

/** Done with a download (its file was stored elsewhere, or it is given up): its record and partial files are removed. */
export async function forgetDownload(id: string, options: Pick<FetchResumableOptions, "store" | "sinks"> = {}): Promise<void> {
  await (options.sinks ?? opfsSinks()).open(id).then((file) => file.discard()).catch(() => {});
  await (options.store ?? defaultStore()).delete(id).catch(() => {});
}

const STOPPED_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A finished download's chunks are only kept for whoever is still reading the file. */
const DONE_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Removes downloads that stopped and were not asked for again for a week, and finished ones a day after they finished, with their chunks. Returns how many. */
export async function sweepStaleDownloads(options: Pick<FetchResumableOptions, "store" | "sinks"> & { now?: number; olderThanMs?: number } = {}): Promise<number> {
  const store = options.store ?? defaultStore();
  const now = options.now ?? Date.now();
  let removed = 0;
  for (const record of await store.list()) {
    const limit = options.olderThanMs ?? (record.status === "done" ? DONE_STALE_AFTER_MS : STOPPED_STALE_AFTER_MS);
    if (record.updatedAt >= now - limit) continue;
    await forgetDownload(record.id, options);
    removed++;
  }
  return removed;
}
