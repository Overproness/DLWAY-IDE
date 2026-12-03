import { unzip, Gunzip } from "fflate";

export interface ExtractedEntry {
  path: string;
  data: Uint8Array;
}

// Why this cap exists at all, and why it's a real number rather than "unlimited": this is a
// local-first, browser-only app with no server to offload decompression to. `unzip()` (the
// whole-archive fflate API used below) holds EVERY passing entry's fully-decompressed bytes in
// memory simultaneously before this module ever sees them — there is no way to free one entry's
// memory before the next is decompressed with that API. A tab that tries to hold several GB of
// decompressed data (on top of the original compressed buffer, which the caller has already read
// into memory whole) risks an out-of-memory tab crash, silently losing whatever else the user was
// doing in that tab — a real, disclosed local-first limitation (see the plan's own "Honest limits
// of local-first" section), not an arbitrary number. 2GB/50,000 entries is a deliberately raised,
// still-conservative ceiling (most real Kaggle datasets are well under this) chosen because a
// genuine fix — decompressing and writing one entry directly to OPFS at a time via fflate's
// separate streaming `Unzip` class, never holding more than one entry in memory at once — is a
// real, larger architecture change to this whole ingest path, not attempted in this pass.
export const MAX_ARCHIVE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2GB cumulative decompressed
export const MAX_ARCHIVE_ENTRIES = 50_000;

export class ArchiveLimitError extends Error {}

/** Some writers use per-entry ZIP64 sizes even when the archive has a normal
 * end record (including Kaggle). fflate only enables those sizes for a ZIP64
 * end record. Normalize representable central-directory fields before its
 * filter sees them; retain sentinel values for genuinely oversized entries. */
function normalizeZip64Entries(buffer: Uint8Array): Uint8Array {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let end = buffer.length - 22;
  const earliest = Math.max(0, end - 65535);
  for (; end >= earliest; end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === buffer.length) break;
  }
  if (end < earliest) return buffer; // Let the ZIP reader report a malformed archive.
  let pos = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  if (pos === 0xffffffff || count === 0xffff) return buffer; // Global ZIP64 is already supported.
  let copy: Uint8Array | undefined;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) throw new Error("Invalid ZIP central directory.");
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const extraStart = pos + 46 + nameLength;
    const next = extraStart + extraLength + view.getUint16(pos + 32, true);
    if (next > end) throw new Error("Invalid ZIP entry length.");
    const offsets = [24, 20, 42].filter(offset => view.getUint32(pos + offset, true) === 0xffffffff);
    if (offsets.length) {
      for (let extra = extraStart; extra + 4 <= extraStart + extraLength;) {
        const length = view.getUint16(extra + 2, true);
        if (extra + 4 + length > extraStart + extraLength) throw new Error("Invalid ZIP extra field.");
        if (view.getUint16(extra, true) === 1) {
          if (length < offsets.length * 8) throw new Error("Invalid ZIP64 sizes.");
          offsets.forEach((offset, index) => {
            const size = view.getBigUint64(extra + 4 + index * 8, true);
            if (size < BigInt(0xffffffff)) {
              copy ??= Uint8Array.from(buffer);
              new DataView(copy.buffer).setUint32(pos + offset, Number(size), true);
            }
          });
          break;
        }
        extra += 4 + length;
      }
    }
    pos = next;
  }
  return copy ?? buffer;
}

/** Streams the ZIP central directory to enforce caps before fully decompressing any entry that
 *  would exceed them.
 *
 *  `signal`, when given, gives real mid-flight interruption for the large-file case: fflate's
 *  `unzip()` always returns a real termination handle (its own internal per-file async inflate
 *  workers each register a terminate callback, invoked via that handle) — confirmed by reading
 *  fflate's own bundled source rather than assumed, since its public API/types don't document this
 *  return value's purpose. A file small enough (or barely-compressed enough) to decompress
 *  synchronously inline finishes before `unzip()` even returns, so it can't be interrupted after
 *  the fact — an honest, disclosed limitation, not a bug: only files large enough to be routed
 *  through fflate's own async per-file workers are genuinely cancellable mid-decompress. */
export function extractZip(
  buffer: Uint8Array,
  maxEntries: number = MAX_ARCHIVE_ENTRIES,
  maxTotalBytes: number = MAX_ARCHIVE_TOTAL_BYTES,
  signal?: AbortSignal,
): Promise<ExtractedEntry[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    let totalBytes = 0;
    let entryCount = 0;
    let limitHit = false;
    let settled = false;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      terminate();
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Aborted", "AbortError"));
    };

    const terminate = unzip(
      normalizeZip64Entries(buffer),
      {
        filter(file) {
          if (file.name.endsWith("/")) return false; // directory entries
          if (limitHit) return false;
          entryCount++;
          totalBytes += file.originalSize;
          if (entryCount > maxEntries || totalBytes > maxTotalBytes) {
            limitHit = true;
            return false;
          }
          return true;
        },
      },
      (err, unzipped) => {
        if (settled) return; // already resolved/rejected via onAbort
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        if (err) {
          reject(err);
          return;
        }
        if (limitHit) {
          reject(
            new ArchiveLimitError(
              `Archive exceeds the import limit (${maxEntries.toLocaleString()} entries / ${Math.round(maxTotalBytes / (1024 * 1024))}MB decompressed). This is a browser memory-safety limit, not an arbitrary one, everything runs locally in this tab with no server to offload decompression to, and holding more than this in memory risks crashing the tab. Extract it locally and import the files you need, or use "Add dataset folder…" to import an already-extracted folder directly.`,
            ),
          );
          return;
        }
        resolve(Object.entries(unzipped).map(([path, data]) => ({ path, data })));
      },
    );

    signal?.addEventListener("abort", onAbort);
  });
}

/**
 * Streams the gunzip output so a small crafted "bomb" (e.g. a few KB that
 * inflates to many GB) is rejected once it crosses the cap, instead of first
 * fully materializing the decompressed data in memory and checking after.
 *
 * `signal` is checked once, before decompression starts — this function's own work is one
 * synchronous `gunzip.push()` call with no internal yield point to interrupt mid-flight (unlike
 * extractZip's real per-file async workers), so this is honestly "cancel before it starts," not
 * genuine mid-decompress interruption. `MAX_ARCHIVE_TOTAL_BYTES` already bounds how long that one
 * call can run for, so the window this can't cover is capped, not unbounded.
 */
export function extractGzip(
  buffer: Uint8Array,
  originalName: string,
  maxBytes: number = MAX_ARCHIVE_TOTAL_BYTES,
  signal?: AbortSignal,
): ExtractedEntry {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const chunks: Uint8Array[] = [];
  let total = 0;
  const gunzip = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > maxBytes) {
      throw new ArchiveLimitError(
        `Decompressed file exceeds the import limit (${Math.round(maxBytes / (1024 * 1024))}MB), a browser memory-safety limit, since everything runs locally in this tab.`,
      );
    }
    chunks.push(chunk);
  });
  gunzip.push(buffer, true);

  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  const path = originalName.replace(/\.gz$/i, "") || "file";
  return { path, data };
}
