// Minimal, dependency-free promisified IndexedDB wrapper. Deliberately not the
// `idb` package — this repo's needs (open-with-schema, get/getAll/put/delete,
// index queries, one helper for a multi-store transaction) fit in ~150 lines
// and a hand-rolled version keeps the bundle-discipline surface (see
// scripts/check-bundle-discipline.mjs) at zero new heavy dependencies.

export interface IdbIndexDef {
  name: string;
  keyPath: string | string[];
  unique?: boolean;
}

export interface IdbStoreDef {
  name: string;
  keyPath: string | string[];
  indexes?: IdbIndexDef[];
}

export function canUseIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

/** Opens (creating/upgrading as needed) a database with the given store definitions. */
export function openDatabase(name: string, version: number, stores: IdbStoreDef[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);

    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of stores) {
        if (db.objectStoreNames.contains(store.name)) continue;
        const os = db.createObjectStore(store.name, { keyPath: store.keyPath });
        for (const idx of store.indexes ?? []) {
          os.createIndex(idx.name, idx.keyPath, { unique: idx.unique ?? false });
        }
      }
    };

    req.onsuccess = () => {
      // Without this, another open tab holding an older connection would cause a future
      // upgrade's onblocked to reject rather than proceed — closes gracefully so the new tab's
      // version bump can complete instead of hanging that tab indefinitely.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error ?? new Error(`Failed to open IndexedDB database "${name}"`));
    req.onblocked = () => {
      if ("window" in globalThis) window.dispatchEvent(new Event("studio:storageVersionChanged"));
      reject(new Error(`IndexedDB "${name}" open blocked, another tab may be holding an older version open.`));
    };
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export async function get<T>(db: IDBDatabase, store: string, key: IDBValidKey | IDBKeyRange): Promise<T | undefined> {
  const tx = db.transaction(store, "readonly");
  return (await requestToPromise(tx.objectStore(store).get(key))) as T | undefined;
}

export async function getAll<T>(db: IDBDatabase, store: string, range?: IDBKeyRange): Promise<T[]> {
  const tx = db.transaction(store, "readonly");
  return (await requestToPromise(tx.objectStore(store).getAll(range))) as T[];
}

export async function getAllByIndex<T>(
  db: IDBDatabase,
  store: string,
  index: string,
  query?: IDBValidKey | IDBKeyRange,
): Promise<T[]> {
  const tx = db.transaction(store, "readonly");
  return (await requestToPromise(tx.objectStore(store).index(index).getAll(query))) as T[];
}

export async function put(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value);
  await txDone(tx);
}

export async function bulkPut(db: IDBDatabase, store: string, values: unknown[]): Promise<void> {
  if (values.length === 0) return;
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const value of values) os.put(value);
  await txDone(tx);
}

export async function del(db: IDBDatabase, store: string, key: IDBValidKey): Promise<void> {
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

export async function bulkDelete(db: IDBDatabase, store: string, keys: IDBValidKey[]): Promise<void> {
  if (keys.length === 0) return;
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const key of keys) os.delete(key);
  await txDone(tx);
}

export async function clearStore(db: IDBDatabase, store: string): Promise<void> {
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).clear();
  await txDone(tx);
}

/**
 * Runs a caller-supplied function against a single readwrite transaction spanning
 * one or more stores — used when a write must touch several stores atomically
 * (e.g. project-store.ts's project row + its mirrored asset rows).
 */
export async function runTransaction(
  db: IDBDatabase,
  storeNames: string[],
  fn: (tx: IDBTransaction) => void,
): Promise<void> {
  const tx = db.transaction(storeNames, "readwrite");
  fn(tx);
  await txDone(tx);
}
