// The records sync wired to the real app: Rust commands, the Studio's database, and a watch on its writes.
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { openStudioDb, DB_NAME } from '@/lib/idb/schema';
import { ProjectRecords, type FolderState, type RecordsBackend, type StateStore, type WorkingCopy } from './sync';
import type { Row } from './scope';

const STATE_KEY = 'dlway.records.state';
const QUIET_MS = 800;
const LONGEST_MS = 5000;

const backend: RecordsBackend = {
    open: (root) => invoke('records_open', { root }),
    index: (root) => invoke('records_index', { root }),
    read: (root, after, limit) => invoke('records_read', { root, after, limit }),
    apply: (root, projectId, projectName, base, upserts, deletes) => invoke('records_apply', { root, projectId, projectName, base, upserts, deletes }),
    release: (root) => invoke('records_release', { root }),
};

const state: StateStore = {
    get(projectId) {
        try {
            return (JSON.parse(localStorage.getItem(STATE_KEY) ?? '{}') as Record<string, FolderState>)[projectId] ?? null;
        } catch {
            return null;
        }
    },
    set(projectId, value) {
        let all: Record<string, unknown> = {};
        try {
            all = JSON.parse(localStorage.getItem(STATE_KEY) ?? '{}') as Record<string, unknown>;
        } catch {
            // A damaged entry is replaced.
        }
        all[projectId] = value;
        localStorage.setItem(STATE_KEY, JSON.stringify(all));
    },
};

/** The Studio's database, as the sync reads and replaces it. Opened on first use. */
async function workingCopy(): Promise<WorkingCopy> {
    const db = await openStudioDb();
    const done = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    return {
        stores: () => [...db.objectStoreNames],
        keyPath: (store) => db.transaction(store).objectStore(store).keyPath as string | string[],
        getAll: (store) => done(db.transaction(store).objectStore(store).getAll() as IDBRequest<Row[]>),
        replace(remove, put) {
            const names = [...new Set([...remove.keys(), ...put.keys()])];
            if (names.length === 0) return Promise.resolve();
            const transaction = db.transaction(names, 'readwrite');
            for (const [store, keys] of remove) for (const key of keys) transaction.objectStore(store).delete(key as IDBValidKey);
            for (const [store, rows] of put) for (const row of rows) transaction.objectStore(store).put(row);
            return new Promise((resolve, reject) => {
                transaction.oncomplete = () => resolve();
                transaction.onabort = () => reject(transaction.error);
                transaction.onerror = () => reject(transaction.error);
            });
        },
    };
}

let records: Promise<ProjectRecords> | null = null;
let warned = '';

/** A message said just before the page reloads with the folder's records is said again after the reload. */
const NOTICE_KEY = 'dlway.records.notice';

function say(message: string): void {
    if (message === warned) return;
    warned = message;
    toast.warning(message, { duration: 15000 });
    try {
        sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ message, at: Date.now() }));
    } catch {
        // No storage: the toast is all.
    }
}

/** Shows a notice the page could not show before it reloaded (call once the Studio's toaster is on screen). */
export function repeatRecordsNotice(): void {
    try {
        const saved = JSON.parse(sessionStorage.getItem(NOTICE_KEY) ?? 'null') as { message: string; at: number } | null;
        sessionStorage.removeItem(NOTICE_KEY);
        if (saved && Date.now() - saved.at < 60_000) {
            warned = saved.message;
            toast.warning(saved.message, { duration: 15000 });
        }
    } catch {
        // Nothing saved.
    }
}

export function projectRecords(): Promise<ProjectRecords> {
    records ??= workingCopy().then(
        (copy) =>
            new ProjectRecords(backend, copy, state, { warn: say }),
    );
    return records;
}

let quiet: ReturnType<typeof setTimeout> | undefined;
let longest: ReturnType<typeof setTimeout> | undefined;

function save(): void {
    clearTimeout(quiet);
    clearTimeout(longest);
    longest = undefined;
    if (records) void records.then((r) => r.flush());
}

function written(store: string): void {
    if (!records) return;
    void records.then((r) => r.markDirty(store));
    clearTimeout(quiet);
    quiet = setTimeout(save, QUIET_MS);
    longest ??= setTimeout(save, LONGEST_MS);
}

/**
 * Notices every change to the Studio's database, whichever web file makes it. Install before the Studio loads.
 * The change itself is untouched; the save happens after its transaction has had time to finish.
 */
export function watchDatabaseWrites(): void {
    if (typeof IDBObjectStore === 'undefined') return;
    const storeOf = (target: unknown): IDBObjectStore | null => {
        if (target instanceof IDBObjectStore) return target;
        const source = (target as IDBCursor).source;
        return source instanceof IDBIndex ? source.objectStore : (source as IDBObjectStore);
    };
    const wrap = (prototype: object, method: string) => {
        const proto = prototype as Record<string, (...args: unknown[]) => unknown>;
        const original = proto[method];
        proto[method] = function (this: unknown, ...args: unknown[]) {
            const result = original.apply(this, args);
            const store = storeOf(this);
            if (store && store.transaction.db.name === DB_NAME) written(store.name);
            return result;
        };
    };
    for (const method of ['put', 'add', 'delete', 'clear']) wrap(IDBObjectStore.prototype, method);
    for (const method of ['update', 'delete']) wrap(IDBCursor.prototype, method);
    window.addEventListener('pagehide', save);
}
