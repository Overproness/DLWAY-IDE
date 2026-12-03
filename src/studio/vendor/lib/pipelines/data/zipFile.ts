// Reading one file out of a zip a pipeline step downloaded. Two things about real archives shape this: a zip can claim any
// uncompressed size (so a file is read through a stream that stops at a limit, rather than inflated whole), and the sizes a zip
// declares up front are not reliable — Kaggle's are streamed, so its headers say 4,294,967,295 for every file until the data has
// been read. Names are listed from the archive's directory; nothing else in it is trusted.

import { unzipSync, Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

/** The names of every entry of the archive, in order. Throws when it is not a readable zip. */
export function listZipEntries(archive: Uint8Array): string[] {
  const names: string[] = [];
  unzipSync(archive, {
    filter: (entry) => {
      names.push(entry.name);
      return false;
    },
  });
  return names;
}

class OverLimit extends Error {}

export type ExtractedFile = { ok: true; bytes: Uint8Array } | { ok: false; reason: "missing" | "too-large" | "unreadable"; message: string };

/** One file of the archive, inflated a chunk at a time and abandoned as soon as it passes `limit` bytes. */
export function extractZipFile(archive: Uint8Array, name: string, limit: number): ExtractedFile {
  const unzipper = new Unzip();
  unzipper.register(UnzipInflate);
  unzipper.register(UnzipPassThrough);
  const chunks: Uint8Array[] = [];
  let total = 0;
  let found = false;
  let finished = false;
  const outcome: { failure: Error | null } = { failure: null };
  unzipper.onfile = (file) => {
    if (file.name !== name || found) return;
    found = true;
    file.ondata = (err, chunk, final) => {
      if (err) {
        // fflate hands an error thrown from here back to this same callback rather than letting it out of push().
        outcome.failure = err;
        return;
      }
      total += chunk.length;
      if (total > limit) throw new OverLimit();
      chunks.push(chunk);
      if (final) finished = true;
    };
    file.start();
  };
  try {
    unzipper.push(archive, true);
  } catch (err) {
    if (err instanceof OverLimit) return { ok: false, reason: "too-large", message: `is larger than ${(limit / (1024 * 1024)).toFixed(0)} MB once unpacked` };
    return { ok: false, reason: "unreadable", message: err instanceof Error ? err.message : String(err) };
  }
  if (outcome.failure instanceof OverLimit) return { ok: false, reason: "too-large", message: `is larger than ${(limit / (1024 * 1024)).toFixed(0)} MB once unpacked` };
  if (!found) return { ok: false, reason: "missing", message: "is not in the archive" };
  if (outcome.failure || !finished) return { ok: false, reason: "unreadable", message: outcome.failure?.message ?? "the archive ends before the file does" };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, bytes };
}
