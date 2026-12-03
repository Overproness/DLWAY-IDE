// How hard an import may work (the "throttle"): a cap on how fast a dataset is downloaded, and a gentle mode for the work after it (unpacking an archive, reading thousands of
// pictures) that leaves the page time to answer clicks. Both are the person's choice, kept in this browser; the defaults are no cap and a normal pace, which still hands the page
// back to the browser every few files so a big import does not freeze it.

import type { DownloadControls } from "./downloads/types";

export const DOWNLOAD_LIMIT_KEY = "dlway:download-limit";
export const IMPORT_PACE_KEY = "dlway:import-pace";

interface SettingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
function browserStorage(): SettingStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The speeds offered, in bytes a second; null is no cap. */
export const DOWNLOAD_LIMIT_CHOICES: readonly { label: string; value: number | null }[] = [
  { label: "No limit", value: null },
  { label: "2 MB/s", value: 2 * 1024 * 1024 },
  { label: "1 MB/s", value: 1024 * 1024 },
  { label: "500 KB/s", value: 500 * 1024 },
  { label: "250 KB/s", value: 250 * 1024 },
];

const listeners = new Set<() => void>();
export function subscribeImportPace(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const changed = () => {
  for (const listener of listeners) listener();
};

/** The most bytes a second a download may take, or null for no cap. */
export function getDownloadLimit(storage: SettingStorage | null = browserStorage()): number | null {
  try {
    const value = Number(storage?.getItem(DOWNLOAD_LIMIT_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function setDownloadLimit(bytesPerSecond: number | null, storage: SettingStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    if (bytesPerSecond === null || !(bytesPerSecond > 0)) storage.removeItem(DOWNLOAD_LIMIT_KEY);
    else storage.setItem(DOWNLOAD_LIMIT_KEY, String(Math.round(bytesPerSecond)));
  } catch {
    return false;
  }
  changed();
  return true;
}

/** What the download manager is given: the cap, read when the download starts. */
export function downloadControls(storage: SettingStorage | null = browserStorage()): DownloadControls {
  const limit = getDownloadLimit(storage);
  return limit ? { bytesPerSecond: limit } : {};
}

/**
 * The size of each piece of a download held to a speed cap: about two seconds of it, so progress keeps moving and a Cancel is answered within a moment, instead of one 8 MB piece
 * followed by a long rest. Undefined (the download manager's own size) when there is no cap.
 */
export function chunkBytesForLimit(bytesPerSecond: number | null): number | undefined {
  if (!bytesPerSecond || !(bytesPerSecond > 0)) return undefined;
  return Math.min(8 * 1024 * 1024, Math.max(128 * 1024, Math.round(bytesPerSecond * 2)));
}

export type ImportPace = "normal" | "gentle";

export function getImportPace(storage: SettingStorage | null = browserStorage()): ImportPace {
  try {
    return storage?.getItem(IMPORT_PACE_KEY) === "gentle" ? "gentle" : "normal";
  } catch {
    return "normal";
  }
}

export function setImportPace(pace: ImportPace, storage: SettingStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    if (pace === "gentle") storage.setItem(IMPORT_PACE_KEY, "gentle");
    else storage.removeItem(IMPORT_PACE_KEY);
  } catch {
    return false;
  }
  changed();
  return true;
}

/** How often the work gives the page a turn, and for how long it rests then. */
export const PACE_RULES: Record<ImportPace, { everyItems: number; restMs: number }> = {
  normal: { everyItems: 8, restMs: 0 },
  gentle: { everyItems: 2, restMs: 25 },
};

export interface Pacer {
  /** Call after each item: now and then it waits so the page can draw and answer. It rejects when the signal is aborted. */
  tick(): Promise<void>;
}

/**
 * A pacer for a loop of small pieces of work. `pace` may be a function, read at every tick, so that turning Gentle on while an import runs slows that import down at once.
 * `sleep` is the wait (replaceable in a test).
 */
export function createPacer(
  pace: ImportPace | (() => ImportPace),
  signal?: AbortSignal,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Pacer {
  let count = 0;
  return {
    async tick() {
      signal?.throwIfAborted();
      count++;
      const rule = PACE_RULES[typeof pace === "function" ? pace() : pace];
      if (count % rule.everyItems !== 0) return;
      await sleep(rule.restMs);
      signal?.throwIfAborted();
    },
  };
}

export function describeLimit(bytesPerSecond: number | null): string {
  return DOWNLOAD_LIMIT_CHOICES.find((choice) => choice.value === bytesPerSecond)?.label ?? (bytesPerSecond ? `${Math.round(bytesPerSecond / 1024)} KB/s` : "No limit");
}
