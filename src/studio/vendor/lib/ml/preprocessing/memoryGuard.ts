// A text step that would not fit in the page stops with a sentence, where it used to take the window down (the renderer's heap is capped, at about 4 GB, and the Studio
// keeps its own copies of a large table in it).
//
// Before a step runs over more than 100,000 rows its extra memory is estimated from its input (the characters of the text column times a factor for the step) and compared
// with what the page has left. The factors are the measured peaks of each step over a million short reviews, over the table's own memory, doubled for margin
// (docs/mvs/spikes.md, "The web's text steps: memory over a million rows"). A step that needs less than 256 MB never stops: the page's own count of what it uses includes
// garbage that has not been collected yet, so a small step on a busy page would be refused for nothing.

import type { DataFrame } from "./types";

/** Under this many rows the page runs a step without asking. */
export const GUARD_FROM_ROWS = 100_000;
/** A step needing less than this is never stopped. */
const NEVER_STOP_UNDER = 256 * 1024 * 1024;
/** The page must have this much more than the step's estimate. */
const MARGIN = 1.25;

export interface HeapInfo {
  /** The most the page's JavaScript heap may grow to. */
  limit: number;
  used: number;
}

/** What the guard asks the page: replaceable, for tests and for the desktop. */
export const memoryGuard = {
  /** The page's JavaScript heap, where the browser tells it (Chromium does); null where it does not. */
  heap(): HeapInfo | null {
    const memory = (globalThis.performance as { memory?: { jsHeapSizeLimit?: number; usedJSHeapSize?: number } } | undefined)?.memory;
    return memory && typeof memory.jsHeapSizeLimit === "number" && typeof memory.usedJSHeapSize === "number" ? { limit: memory.jsHeapSizeLimit, used: memory.usedJSHeapSize } : null;
  },
  /** True while something else holds the step's answers, so the page holds little: the desktop sets this while Rust has worked a step out. */
  skip(): boolean {
    return false;
  },
};

const GB = 1024 * 1024 * 1024;
const gigabytes = (bytes: number) => `${(bytes / GB).toFixed(bytes < 10 * GB ? 1 : 0)} GB`;

/** Bytes of memory the step needs for each character of its text column (the measured peak over the table, doubled). */
function bytesPerCharacter(stepId: string, params: Record<string, unknown>): number {
  switch (stepId) {
    case "text-tokens":
    case "topic-model":
      return 8;
    case "extract-keywords": {
      const method = String(params.method ?? "");
      return method === "rake" ? 3 : method === "ngrams" ? 4 : 6;
    }
    case "tag-text":
      return 6;
    case "text-similarity":
      return 6;
    default:
      return 3;
  }
}

const first = (value: unknown): string => (Array.isArray(value) ? String(value[0] ?? "") : typeof value === "string" ? value : "");

/** About how much memory a text step takes beyond the table it reads. */
export function estimateStepBytes(stepId: string, df: DataFrame, params: Record<string, unknown>): number {
  const column = df.columns.find((c) => c.name === first(params.column));
  let characters = 0;
  if (column) for (const value of column.values) if (typeof value === "string") characters += value.length;
  // A floor for any step: a few numbers for each row.
  return Math.max(characters * bytesPerCharacter(stepId, params), df.rowCount * 16);
}

/** Thrown for a step that would not fit; the message is the whole sentence the person reads. */
export class StepTooBigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepTooBigError";
  }
}

/** Stops a text step that would not fit in the page, with a sentence. Does nothing under 100,000 rows, where the page has no way to tell, or when something else holds the answers. */
export function assertStepFits(stepId: string, df: DataFrame, params: Record<string, unknown>): void {
  if (df.rowCount <= GUARD_FROM_ROWS || memoryGuard.skip()) return;
  const heap = memoryGuard.heap();
  if (!heap) return;
  const need = estimateStepBytes(stepId, df, params);
  if (need < NEVER_STOP_UNDER) return;
  const left = Math.max(0, heap.limit - heap.used);
  if (need * MARGIN <= left) return;
  throw new StepTooBigError(`This step needs about ${gigabytes(need)}, and the page has ${gigabytes(left)} left. Run it on a sample, or on fewer rows.`);
}
