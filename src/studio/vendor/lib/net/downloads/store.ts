// Where a download's record is kept between visits: in memory for tests, in IndexedDB (its own small database, so nothing in the Studio's schema changes) in the browser.

import type { DownloadRecord, DownloadStore } from "./types";

export function memoryDownloadStore(): DownloadStore & { records: Map<string, DownloadRecord> } {
  const records = new Map<string, DownloadRecord>();
  return {
    records,
    async get(id) {
      const found = records.get(id);
      return found ? { ...found } : null;
    },
    async put(record) {
      records.set(record.id, { ...record });
    },
    async delete(id) {
      records.delete(id);
    },
    async list() {
      return [...records.values()].map((r) => ({ ...r }));
    },
  };
}

const DB_NAME = "dlway-downloads";
const STORE = "downloads";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = work(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function idbDownloadStore(): DownloadStore {
  let db: Promise<IDBDatabase> | null = null;
  const opened = () => (db ??= open());
  return {
    async get(id) {
      return ((await run(await opened(), "readonly", (s) => s.get(id))) as DownloadRecord | undefined) ?? null;
    },
    async put(record) {
      await run(await opened(), "readwrite", (s) => s.put(record));
    },
    async delete(id) {
      await run(await opened(), "readwrite", (s) => s.delete(id));
    },
    async list() {
      return (await run(await opened(), "readonly", (s) => s.getAll())) as DownloadRecord[];
    },
  };
}
