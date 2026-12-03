// The partial files a download is written into: bytes in memory for tests, and in the browser a file in the origin-private file system (OPFS), written at offsets, so a
// chunk lands where it belongs and a later session carries on after the last whole one. Nothing here is verified outside Chromium yet: the write path (`createWritable` with
// `keepExistingData`) is the one the Data Hub already relies on for its blobs, and Firefox and Safari are the plan's Phase 0 spike.

import type { DownloadSinks, PartialFile } from "./types";

export function memorySinks(): DownloadSinks & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    async open(id) {
      const file: PartialFile = {
        get size() {
          return (files.get(id) ?? new Uint8Array(0)).length;
        },
        async writeAt(offset, bytes) {
          const current = files.get(id) ?? new Uint8Array(0);
          const next = new Uint8Array(Math.max(current.length, offset + bytes.length));
          next.set(current);
          next.set(bytes, offset);
          files.set(id, next);
        },
        async *read() {
          const current = files.get(id) ?? new Uint8Array(0);
          for (let at = 0; at < current.length; at += 65536) yield current.subarray(at, Math.min(current.length, at + 65536));
        },
        async truncate(size) {
          const current = files.get(id) ?? new Uint8Array(0);
          files.set(id, size >= current.length ? current : current.slice(0, size));
        },
        async finish() {
          return new Blob([(files.get(id) ?? new Uint8Array(0)).slice().buffer]);
        },
        async discard() {
          files.delete(id);
        },
      };
      return file;
    },
  };
}

/** The directory in the origin-private file system that every download's chunks are kept in, one directory per download. */
export const PARTS_DIR = "dlway-downloads";
const CHUNK_NAME = /^c(\d{16})$/;
const chunkName = (offset: number): string => `c${String(offset).padStart(16, "0")}`;
/** The name of a download's directory under PARTS_DIR. */
export const safeId = (id: string): string => id.replace(/[^\w.-]+/g, "_").slice(0, 160) || "_";

async function partsDirectory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(PARTS_DIR, { create: true });
}

/**
 * A download's partial file kept as ONE FILE PER WRITE, in a directory of its own, instead of one big file written at offsets.
 *
 * Why: writing into the middle of a big file from the main thread (createWritable with keepExistingData) makes the browser copy the whole file first, every time, so a
 * 1 GB download in 8 MB chunks would copy about 64 GB. A chunk file is written once, on its own, and never touched again; the finished file is a Blob of those files (the
 * browser reads them in place, nothing is joined on disk), which the caller streams into wherever it keeps the result.
 *
 * What survives a stop is exactly the whole chunks: a write that did not finish leaves no file (the browser swaps a file in when it is closed), and a gap, which can only
 * come from a lost file, ends what counts as downloaded.
 */
export function opfsSinks(): DownloadSinks {
  return {
    async open(id) {
      const parts = await partsDirectory();
      const directory = await parts.getDirectoryHandle(safeId(id), { create: true });

      // What is there: chunk files by offset and size. Anything else in the directory is not ours and is left alone.
      const chunks = new Map<number, number>();
      for await (const [name, handle] of directory as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        const match = CHUNK_NAME.exec(name);
        if (match && handle.kind === "file") chunks.set(Number(match[1]), (await (handle as FileSystemFileHandle).getFile()).size);
      }
      const offsets = () => [...chunks.keys()].sort((a, b) => a - b);
      /** The end of the run of chunks that start at 0 and follow each other. */
      const contiguousEnd = (): number => {
        let end = 0;
        for (const offset of offsets()) {
          if (offset !== end) break;
          end = offset + (chunks.get(offset) ?? 0);
        }
        return end;
      };
      const remove = async (offset: number): Promise<void> => {
        await directory.removeEntry(chunkName(offset)).catch(() => {});
        chunks.delete(offset);
      };
      // A chunk beyond a gap cannot be used: it is dropped now so a later write at that offset is never mixed with it.
      let size = contiguousEnd();
      for (const offset of offsets()) if (offset >= size) await remove(offset);
      const fileOf = async (offset: number): Promise<File> => (await directory.getFileHandle(chunkName(offset))).getFile();

      const file: PartialFile = {
        get size() {
          return size;
        },
        async writeAt(offset, bytes) {
          // A write at an offset that already has a chunk replaces it (a chunk fetched again after a doubt).
          const handle = await directory.getFileHandle(chunkName(offset), { create: true });
          const writer = (await handle.createWritable()).getWriter();
          await writer.write(bytes.slice());
          await writer.close();
          chunks.set(offset, bytes.length);
          size = Math.max(size, contiguousEnd());
        },
        async *read() {
          for (const offset of offsets()) {
            if (offset >= size) break;
            const reader = (await fileOf(offset)).stream().getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              yield value;
            }
          }
        },
        async truncate(next) {
          for (const offset of offsets()) {
            const length = chunks.get(offset) ?? 0;
            if (offset >= next) await remove(offset);
            else if (offset + length > next) {
              // A chunk that straddles the new end: keep its first part. (Chunks are whole, so this is only reached when the chunk size changed between visits.)
              const kept = (await fileOf(offset)).slice(0, next - offset);
              const writer = (await (await directory.getFileHandle(chunkName(offset), { create: true })).createWritable()).getWriter();
              await writer.write(new Uint8Array(await kept.arrayBuffer()));
              await writer.close();
              chunks.set(offset, next - offset);
            }
          }
          size = Math.min(next, contiguousEnd());
        },
        async finish() {
          const pieces: File[] = [];
          for (const offset of offsets()) if (offset < size) pieces.push(await fileOf(offset));
          return new Blob(pieces);
        },
        async discard() {
          await parts.removeEntry(safeId(id), { recursive: true }).catch(() => {});
          chunks.clear();
          size = 0;
        },
      };
      return file;
    },
  };
}
