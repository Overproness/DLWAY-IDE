// The Data saver switch and what it answers (rule: dataSaver.ts). Three states: follow the browser (the default: on when the browser asks sites for less data, or the connection
// is 2G), on, or off. Kept in this browser.

import { dataSaverState, type ConnectionLike, type DataSaverState } from "./dataSaver";

export const DATA_SAVER_KEY = "dlway:data-saver";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** true: on, false: off, null: follow the browser. */
export function getManualDataSaver(storage: Storage | null = browserStorage()): boolean | null {
  try {
    const value = storage?.getItem(DATA_SAVER_KEY);
    return value === "on" ? true : value === "off" ? false : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
export function subscribeDataSaver(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setManualDataSaver(value: boolean | null, storage: Storage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    if (value === null) storage.removeItem(DATA_SAVER_KEY);
    else storage.setItem(DATA_SAVER_KEY, value ? "on" : "off");
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

export function browserConnection(): ConnectionLike | null {
  if (typeof navigator === "undefined") return null;
  return (navigator as Navigator & { connection?: ConnectionLike }).connection ?? null;
}

export function currentDataSaver(storage: Storage | null = browserStorage(), connection: ConnectionLike | null = browserConnection()): DataSaverState {
  return dataSaverState(getManualDataSaver(storage), connection);
}
