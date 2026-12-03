// What a resumable download is made of. The manager (manager.ts) only knows these three small pieces, so it is tested against an in-memory server, store and file, and
// runs in the browser on OPFS and IndexedDB (sink.ts, store.ts).

import type { PauseGate } from "@/lib/jobs/pauseGate";

export type DownloadStatus = "queued" | "downloading" | "paused" | "waiting-for-network" | "waiting-for-schedule" | "verifying" | "done" | "failed";

/** What is kept about a download between visits: enough to carry on from the last whole chunk. */
export interface DownloadRecord {
  id: string;
  url: string;
  /** The file's size, once the server has said. */
  total: number | null;
  /** The file's version as the server named it, so a changed file is noticed rather than stitched onto the old bytes. */
  etag: string | null;
  /** Whether the server answers byte-range requests. False means a drop starts again from the beginning, and the screen says so. */
  resumable: boolean;
  chunkSize: number;
  /** Bytes written and confirmed: the next request starts here. */
  bytesDone: number;
  status: DownloadStatus;
  error: string | null;
  /** A sentence about what happened that the person should know ("the file changed on the server, so it started again"). */
  note: string | null;
  /** How many times it had to start again from the beginning. */
  restarts: number;
  startedAt: number;
  updatedAt: number;
}

export interface DownloadStore {
  get(id: string): Promise<DownloadRecord | null>;
  put(record: DownloadRecord): Promise<void>;
  delete(id: string): Promise<void>;
  list(): Promise<DownloadRecord[]>;
}

/** The partial file a download is written into, at offsets: a chunk can be written, and a later one written again after a drop, without touching the rest. */
export interface PartialFile {
  readonly size: number;
  writeAt(offset: number, bytes: Uint8Array): Promise<void>;
  /** Reads `[0, size)` in order, in pieces, for hashing. */
  read(): AsyncIterable<Uint8Array>;
  truncate(size: number): Promise<void>;
  /** The finished file. */
  finish(): Promise<Blob>;
  /** Throws the partial file away. */
  discard(): Promise<void>;
}

export interface DownloadSinks {
  open(id: string): Promise<PartialFile>;
}

export interface DownloadControls {
  /** A pause the job centre can ask for: honoured between chunks. */
  pause?: PauseGate;
  /** True while the connection is one the person pays for by the megabyte: the download waits. */
  metered?: () => boolean;
  /** Do not start before this time (milliseconds since 1970): a cheaper night package. The tab must stay open. */
  startAt?: number | null;
  /** Pace the download to about this many bytes a second. */
  bytesPerSecond?: number | null;
}

export type DownloadResult =
  | { ok: true; blob: Blob; sha256: string | null; verified: "hash" | "size" | "none"; record: DownloadRecord }
  | { ok: false; reason: string; paused?: boolean; record: DownloadRecord };
