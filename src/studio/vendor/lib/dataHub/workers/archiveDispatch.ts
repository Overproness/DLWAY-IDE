import { extractZip, extractGzip } from "../parse/archive";
import { readTar } from "../parse/tar";
import { MAX_ARCHIVE_TOTAL_BYTES } from "../parse/archive";
import type { ArchiveEntryResult } from "./protocol";

/** Pure dispatch table — the worker entry is just a thin postMessage wrapper around this.
 *  `signal`, when given, is genuinely mid-flight-interruptible for zip (see extractZip's own
 *  header comment) and checked once, before starting, for gzip/tar — both of which are already
 *  fast, single-pass, non-decompression-bound work (tar) or bounded by MAX_ARCHIVE_TOTAL_BYTES
 *  with no internal yield point (gzip), so "cancel before this format's work starts" is the honest
 *  ceiling for those two, not a partial implementation of something bigger. */
export async function dispatchArchiveExtract(
  formatId: string,
  buffer: Uint8Array,
  fileName: string,
  signal?: AbortSignal,
): Promise<ArchiveEntryResult> {
  if (formatId === "zip") {
    const entries = await extractZip(buffer, undefined, undefined, signal);
    return { kind: "archive", entries };
  }
  if (formatId === "gzip") {
    const entry = extractGzip(buffer, fileName, undefined, signal);
    return { kind: "archive", entries: [entry] };
  }
  if (formatId === "tar") {
    signal?.throwIfAborted();
    const entries = readTar(buffer).map((e) => ({ path: e.name, data: e.data }));
    return { kind: "archive", entries };
  }
  if (formatId === "sevenzip") {
    signal?.throwIfAborted();
    const { readSevenZip } = await import("../parse/sevenZip");
    const entries = readSevenZip(buffer, { maxBytes: MAX_ARCHIVE_TOTAL_BYTES }).filter((e) => !e.isDirectory).map((e) => ({ path: e.path, data: e.data }));
    return { kind: "archive", entries };
  }
  throw new Error(`Unsupported format for archive worker: "${formatId}"`);
}
