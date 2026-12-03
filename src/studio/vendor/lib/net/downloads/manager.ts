// A download that survives a dropped connection, a reload and a power cut. The file is fetched in chunks with HTTP Range requests and written into a partial file at its
// own offset; after each whole chunk the position is saved, so whatever stops it (the network, the tab, the battery) costs at most the chunk it was in. On the way back it
// carries on from the saved position, and when it is done it checks what it has (a published SHA-256 when there is one, otherwise the size) before anyone is told it is ready.
//
// Honest about what servers do: one that ignores Range (it answers 200 to a ranged request) cannot be resumed, so it is fetched as one stream and the record says it cannot
// resume; a file whose version changes underneath (a different ETag, or a full answer to a conditional range) starts again with a note rather than being stitched
// from two versions; a signed address that expires (403/410) is asked for again.
//
// Nothing here knows about the browser: the network, the record store and the partial file are passed in, so the same code is tested against an in-memory server.

import { Sha256 } from "./sha256";
import type { DownloadControls, DownloadRecord, DownloadResult, DownloadSinks, DownloadStatus, DownloadStore, PartialFile } from "./types";

export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;
/** A server that ignores Range sends the file as one stream, written in pieces of about this size. */
const STREAM_WRITE_BYTES = 4 * 1024 * 1024;
/** The wait before the nth retry in a row: 1 s, 2 s, 4 s … up to a minute. */
export const backoffMs = (attempt: number): number => Math.min(60_000, 1000 * 2 ** Math.max(0, attempt - 1));

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

export interface RunDownloadOptions {
  /** Names the download across visits. */
  id: string;
  url: string;
  /** Asks for a fresh address when a signed one has expired. */
  resolveUrl?: () => Promise<string>;
  /** The file's published SHA-256 (hex, with or without a "sha256:" prefix). When given, the file is checked against it. */
  expectedSha256?: string | null;
  store: DownloadStore;
  sinks: DownloadSinks;
  fetch?: typeof fetch;
  chunkBytes?: number;
  signal?: AbortSignal;
  controls?: DownloadControls;
  onProgress?: (done: number, total: number | null) => void;
  onStatus?: (record: DownloadRecord) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Resolves when the browser says the network is back, so a wait ends early. */
  networkBack?: (signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Failures in a row before it stops and waits to be resumed. Default 20. */
  maxAttempts?: number;
}

const stripPrefix = (hash: string): string => hash.replace(/^sha256[:-]/i, "").toLowerCase();

function parseContentRange(header: string | null): { from: number; to: number; total: number | null } | null {
  const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(header ?? "");
  return m ? { from: Number(m[1]), to: Number(m[2]), total: m[3] === "*" ? null : Number(m[3]) } : null;
}

export async function runDownload(options: RunDownloadOptions): Promise<DownloadResult> {
  const { id, store, signal } = options;
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const controls = options.controls ?? {};
  const maxAttempts = options.maxAttempts ?? 20;
  let url = options.url;

  const existing = await store.get(id);
  let record: DownloadRecord =
    existing && existing.url === options.url && existing.status !== "done"
      ? { ...existing, chunkSize: chunkBytes }
      : { id, url: options.url, total: null, etag: null, resumable: true, chunkSize: chunkBytes, bytesDone: 0, status: "queued", error: null, note: null, restarts: 0, startedAt: now(), updatedAt: now() };

  const save = async (patch: Partial<DownloadRecord>): Promise<void> => {
    record = { ...record, ...patch, updatedAt: now() };
    await store.put(record);
    options.onStatus?.(record);
  };
  const progress = () => options.onProgress?.(record.bytesDone, record.total);
  const stopped = async (): Promise<DownloadResult> => {
    await save({ status: "paused" });
    return { ok: false, reason: "Paused. It continues from where it stopped.", paused: true, record };
  };

  const sink: PartialFile = await options.sinks.open(id);
  // A partial file that is shorter than what was recorded (storage cleared, a crash before a write landed) cannot be trusted: start again.
  if (record.bytesDone > sink.size) record = { ...record, bytesDone: 0, note: "The partly downloaded file was gone, so it started again." };
  else if (sink.size > record.bytesDone) await sink.truncate(record.bytesDone);

  const restart = async (note: string): Promise<void> => {
    await sink.truncate(0);
    await save({ bytesDone: 0, total: null, etag: null, restarts: record.restarts + 1, note });
  };

  /** Waits for the controls to let the download go on. False when it was stopped meanwhile. */
  const hold = async (): Promise<boolean> => {
    if (controls.startAt && now() < controls.startAt) {
      await save({ status: "waiting-for-schedule", note: `It starts at ${new Date(controls.startAt).toLocaleTimeString()}, as you asked. Keep this tab open.` });
      while (controls.startAt && now() < controls.startAt) {
        if (signal?.aborted) return false;
        await sleep(Math.min(30_000, controls.startAt - now()), signal);
      }
    }
    while (controls.metered?.()) {
      if (signal?.aborted) return false;
      await save({ status: "paused", note: "Waiting for a connection that is not metered." });
      await sleep(5000, signal);
    }
    if (controls.pause?.requested) {
      await save({ status: "paused" });
      await controls.pause.hold(signal);
    }
    return !signal?.aborted;
  };

  let failures = 0;
  const retryLater = async (why: string, waitMs: number): Promise<DownloadResult | null> => {
    failures++;
    if (failures >= maxAttempts) {
      await save({ status: "failed", error: why, note: `It gave up after ${failures} tries. It continues from ${record.bytesDone.toLocaleString()} bytes when you resume.` });
      return { ok: false, reason: why, record };
    }
    await save({ status: "waiting-for-network", error: why });
    await Promise.race([sleep(waitMs, signal), options.networkBack?.(signal) ?? new Promise<void>(() => {})]);
    return null;
  };

  await save({ status: "downloading", error: null });
  progress();

  while (!(record.total !== null && record.bytesDone >= record.total)) {
    if (signal?.aborted) return stopped();
    if (!(await hold())) return stopped();
    await save({ status: "downloading" });

    const start = record.bytesDone;
    const started = now();
    const headers: Record<string, string> = {};
    if (record.resumable) {
      const end = (record.total !== null ? Math.min(start + chunkBytes, record.total) : start + chunkBytes) - 1;
      headers.Range = `bytes=${start}-${end}`;
      if (record.etag) headers["If-Range"] = record.etag;
    }

    let response: Response;
    try {
      response = await doFetch(url, { headers, signal });
    } catch (error) {
      if (signal?.aborted) return stopped();
      const gave = await retryLater(error instanceof Error ? error.message : String(error), backoffMs(failures + 1));
      if (gave) return gave;
      continue;
    }

    if (response.status === 206) {
      const range = parseContentRange(response.headers.get("content-range"));
      const etag = response.headers.get("etag");
      if (!range || range.from !== start) {
        const gave = await retryLater("The server answered with the wrong part of the file.", backoffMs(failures + 1));
        if (gave) return gave;
        continue;
      }
      if (record.etag && etag && etag !== record.etag) {
        await restart("The file changed on the server, so the download started again.");
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (signal?.aborted) return stopped();
        const gave = await retryLater(error instanceof Error ? error.message : String(error), backoffMs(failures + 1));
        if (gave) return gave;
        continue;
      }
      if (bytes.length !== range.to - range.from + 1) {
        const gave = await retryLater("A chunk came back cut short.", backoffMs(failures + 1));
        if (gave) return gave;
        continue;
      }
      await sink.writeAt(start, bytes);
      failures = 0;
      await save({ bytesDone: start + bytes.length, total: range.total ?? record.total, etag: record.etag ?? etag });
      progress();
      if (controls.bytesPerSecond && controls.bytesPerSecond > 0) {
        const wanted = (bytes.length / controls.bytesPerSecond) * 1000;
        const spent = now() - started;
        if (wanted > spent) await sleep(wanted - spent, signal);
      }
      // A server that does not say how big the file is ends it with a short last chunk.
      if (record.total === null && bytes.length < chunkBytes) await save({ total: record.bytesDone });
      continue;
    }

    if (response.status === 200) {
      const etag = response.headers.get("etag");
      const length = Number(response.headers.get("content-length"));
      if (start > 0 && record.resumable) {
        // A full answer to a conditional range request means the file is not the one the first bytes came from.
        await restart("The file changed on the server, so the download started again.");
        await save({ etag });
        continue;
      }
      // The server ignored Range (or this download already knew it does): the whole file as one stream.
      if (record.resumable) await save({ resumable: false, note: "This server cannot resume a download, so a dropped connection starts it again from the beginning." });
      await sink.truncate(0);
      let written = 0;
      try {
        if (response.body) {
          // Pieces are gathered into writes of a few megabytes: a sink that keeps a file per write must not be handed one per network packet.
          const reader = response.body.getReader();
          let pending: Uint8Array[] = [];
          let pendingBytes = 0;
          const flush = async (): Promise<void> => {
            if (pendingBytes === 0) return;
            const joined = new Uint8Array(pendingBytes);
            let at = 0;
            for (const piece of pending) {
              joined.set(piece, at);
              at += piece.length;
            }
            await sink.writeAt(written, joined);
            written += joined.length;
            pending = [];
            pendingBytes = 0;
          };
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            pending.push(value);
            pendingBytes += value.length;
            record = { ...record, bytesDone: written + pendingBytes };
            progress();
            if (pendingBytes >= STREAM_WRITE_BYTES) await flush();
          }
          await flush();
        } else {
          const bytes = new Uint8Array(await response.arrayBuffer());
          await sink.writeAt(0, bytes);
          written = bytes.length;
        }
      } catch (error) {
        if (signal?.aborted) {
          await sink.truncate(0);
          await save({ bytesDone: 0 });
          return stopped();
        }
        await sink.truncate(0);
        await save({ bytesDone: 0 });
        const gave = await retryLater(error instanceof Error ? error.message : String(error), backoffMs(failures + 1));
        if (gave) return gave;
        continue;
      }
      failures = 0;
      await save({ bytesDone: written, total: Number.isFinite(length) && length > 0 ? length : written, etag });
      progress();
      break;
    }

    if (response.status === 416) {
      if (record.total !== null && start >= record.total) break;
      await restart("The server did not accept the position it was asked for, so the download started again.");
      continue;
    }
    if ((response.status === 401 || response.status === 403 || response.status === 410) && options.resolveUrl) {
      try {
        url = await options.resolveUrl();
      } catch (error) {
        await save({ status: "failed", error: error instanceof Error ? error.message : String(error) });
        return { ok: false, reason: record.error ?? "The address could not be renewed.", record };
      }
      const gave = await retryLater("The download address expired and was renewed.", 0);
      if (gave) return gave;
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const gave = await retryLater(`The server said to try again later (${response.status}).`, Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 300_000) : backoffMs(failures + 1));
      if (gave) return gave;
      continue;
    }
    const reason = response.status === 404 ? "The file was not found at that address." : `The server refused the download (${response.status}).`;
    await save({ status: "failed", error: reason });
    return { ok: false, reason, record };
  }

  // What was fetched is what was published: a checksum when the source gives one, otherwise the size.
  await save({ status: "verifying" });
  let sha: string | null = null;
  let verified: "hash" | "size" | "none" = "none";
  if (options.expectedSha256) {
    const hasher = new Sha256();
    for await (const piece of sink.read()) hasher.update(piece);
    sha = hasher.hex();
    if (sha !== stripPrefix(options.expectedSha256)) {
      await sink.discard();
      await save({ status: "failed", bytesDone: 0, total: null, etag: null, error: "The downloaded file does not match its published checksum, so it was thrown away. Try again." });
      return { ok: false, reason: record.error ?? "Checksum mismatch.", record };
    }
    verified = "hash";
  } else if (record.total !== null) {
    if (sink.size !== record.total) {
      await sink.discard();
      await save({ status: "failed", bytesDone: 0, total: null, etag: null, error: `The file is ${sink.size.toLocaleString()} bytes but the server said ${record.total.toLocaleString()}, so it was thrown away. Try again.` });
      return { ok: false, reason: record.error ?? "Size mismatch.", record };
    }
    verified = "size";
  }
  const blob = await sink.finish();
  await save({ status: "done" satisfies DownloadStatus, error: null, bytesDone: sink.size });
  progress();
  return { ok: true, blob, sha256: sha, verified, record };
}
