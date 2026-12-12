// Where a zip written a piece at a time is collected for a download: as Blob parts, not as one array in the page. A Blob is handed to the browser, which keeps a big one on disk, so
// the memory the page holds is one part (`partBytes`), whatever the size of the archive; the pieces that come in are copied, because the writer may hand over a view of its own bytes.

import type { ZipSink } from "@/lib/dataHub/bundle/zip";

export interface BlobSink {
  sink: ZipSink;
  /** The archive so far, as one Blob. Take it once, when the writer has finished. */
  finish(type?: string): Blob;
}

export function createBlobSink(partBytes = 32 * 1024 * 1024): BlobSink {
  const parts: Blob[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const flush = () => {
    if (pending.length === 0) return;
    parts.push(new Blob(pending as BlobPart[]));
    pending = [];
    pendingBytes = 0;
  };
  return {
    sink: async (chunk) => {
      pending.push(chunk.slice());
      pendingBytes += chunk.length;
      if (pendingBytes >= partBytes) flush();
    },
    finish(type = "application/zip") {
      flush();
      return new Blob(parts, { type });
    },
  };
}
