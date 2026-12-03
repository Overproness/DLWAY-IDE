// What a step that failed says to the person. The storage layer already words a full disk plainly; this catches the same failure where a step
// reaches storage some other way (a model file, a run record) and so throws the browser's own wording. The data engine running out of memory is
// explained the same way: its own message ("could not allocate block of size 256.0 KiB (3.1 GiB/3.1 GiB used)") says what happened to it, not
// what to do. Anything else keeps its own message.

import { asStorageFullError } from "@/lib/dataHub/storage/storageErrors";

/** DuckDB's own class of error when a query needs more memory than the engine may use. */
const ENGINE_OUT_OF_MEMORY = /Out of Memory Error/i;

export const ENGINE_MEMORY_MESSAGE =
  "The browser's data engine ran out of memory working on this step's tables (a browser tab gives it a few gigabytes at most). Use a smaller table, or split it, one table per year, say, so no single step has to hold all of it.";

/** The reason a step failed, with the engine running out of memory explained and the engine's own words kept after it. */
export function explainFailureReason(reason: string): string {
  const found = ENGINE_OUT_OF_MEMORY.exec(reason);
  if (!found) return reason;
  return `${ENGINE_MEMORY_MESSAGE} (The engine said: ${reason.slice(found.index).trim()})`;
}

/** The error to fail a step with: the same one, unless it has a known cause worth explaining. */
export function explainStepError(err: unknown): unknown {
  const explained = asStorageFullError(err);
  if (explained instanceof Error && ENGINE_OUT_OF_MEMORY.test(explained.message)) return new Error(explainFailureReason(explained.message));
  return explained;
}
