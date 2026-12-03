// Streaming, chunk-at-a-time content hash for OPFS blobs. SubtleCrypto has no
// incremental/streaming digest API, so this buffers up to `chunkSize` bytes at a time, digests
// each completed chunk immediately (bounding peak memory to one chunk regardless of total file
// size), and for multi-chunk inputs digests the concatenation of the per-chunk digests once at
// the end — a lightweight Merkle-style construction, not a general Merkle tree.
//
// Determinism: the result depends only on the total byte sequence, never on how the caller
// happened to slice their update() calls (verified in hash.test.ts) — required for content
// addressing to actually dedupe identical files regardless of how they were streamed in.

import type { ContentHash } from "../model/types";

export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Typed Uint8Array<ArrayBuffer> (not the wider ArrayBufferLike, which also covers
// SharedArrayBuffer) — `new Uint8Array(n)` always allocates a fresh, non-shared ArrayBuffer,
// but TS's DOM lib doesn't narrow the constructor's return type that far on its own, and
// crypto.subtle.digest's BufferSource requires the narrower type.
function concatUint8(chunks: Uint8Array[], totalLength: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(totalLength) as Uint8Array<ArrayBuffer>;
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export interface ChunkedHasher {
  /** Feeds the next slice of bytes into the hasher. Must be called in order. */
  update(chunk: Uint8Array): Promise<void>;
  /** Finalizes and returns the content hash — "sha256-<hex>" (identical to a plain SHA-256 of
   *  the whole input) for inputs that never exceeded one chunk, "mrkl-<hex>" (digest of the
   *  concatenated per-chunk digests) otherwise. */
  digest(): Promise<ContentHash>;
}

/** `chunkSize` is exposed (default DEFAULT_CHUNK_SIZE) so tests can exercise the multi-chunk
 *  path without allocating tens of megabytes. */
export function createChunkedHasher(chunkSize: number = DEFAULT_CHUNK_SIZE): ChunkedHasher {
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const chunkDigests: ArrayBuffer[] = [];

  async function flushPending(): Promise<void> {
    if (pendingBytes === 0) return;
    const merged = concatUint8(pending, pendingBytes);
    chunkDigests.push(await crypto.subtle.digest("SHA-256", merged));
    pending = [];
    pendingBytes = 0;
  }

  return {
    async update(chunk: Uint8Array): Promise<void> {
      let offset = 0;
      while (offset < chunk.length) {
        const room = chunkSize - pendingBytes;
        const take = Math.min(room, chunk.length - offset);
        pending.push(chunk.subarray(offset, offset + take));
        pendingBytes += take;
        offset += take;
        if (pendingBytes === chunkSize) {
          await flushPending();
        }
      }
    },

    async digest(): Promise<ContentHash> {
      const hadFullChunkAlready = chunkDigests.length > 0;
      await flushPending();

      if (!hadFullChunkAlready && chunkDigests.length <= 1) {
        // Everything fit in a single (possibly partial, possibly empty) chunk — the single
        // chunk's own digest IS the content hash, no combining pass needed.
        const only = chunkDigests[0] ?? (await crypto.subtle.digest("SHA-256", new Uint8Array(0)));
        return `sha256-${toHex(only)}`;
      }

      const totalLength = chunkDigests.reduce((n, d) => n + d.byteLength, 0);
      const combined = concatUint8(chunkDigests.map((d) => new Uint8Array(d)), totalLength);
      const final = await crypto.subtle.digest("SHA-256", combined);
      return `mrkl-${toHex(final)}`;
    },
  };
}

/** Convenience one-shot hash of an in-memory Blob/File — for tests and small values where a
 *  standalone hash (not tapped into a write stream) is convenient. lib/dataHub/storage/opfs.ts's
 *  putBlob() uses createChunkedHasher() directly instead, via a TransformStream tap, so hashing
 *  never requires a second full read of the source. */
export async function hashBlob(blob: Blob, chunkSize?: number): Promise<ContentHash> {
  const hasher = createChunkedHasher(chunkSize);
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    await hasher.update(value);
  }
  return hasher.digest();
}
