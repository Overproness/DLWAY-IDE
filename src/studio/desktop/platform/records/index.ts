// The records sync wired to the real app: Rust commands, the Studio's database, and a watch on its writes.
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { openStudioDb, DB_NAME } from '@/lib/idb/schema';
import { loadFolderRecords, readRecords, writeFolderRecords } from '@/lib/projectFolder/records';
import { TauriDirectoryHandle } from '../fs/handles';
import { ProjectRecords, type FolderState, type RecordsBackend, type StateStore, type WorkingCopy } from './sync';
import type { Row } from './scope';

const STATE_KEY = 'dlway.records.state';
const QUIET_MS = 800;
const LONGEST_MS = 5000;
/**
 * A save rereads the stores that changed and rewrites records.json whole, so it costs more as a project grows (13,000
 * rows and a 9.6 MB records.json after part of a 10,000-picture import), and while it reads, the Studio's own writes to
 * those stores wait. Saved every 5 seconds, that import read one picture a second. So the waits stretch with the cost
 * of the last save: at least twice its time without writes, at most ten times its time while writes go on, keeping
 * saving to about a tenth of the time. The records are in the Studio's database meanwhile; the folder gets them
 * when the writes pause, at the latest after that wait, and when the window closes.
 */
const DUTY = 10;
let lastCost = 0;
let saving: Promise<void> | null = null;
let again = false;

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

/**
 * The Web Studio cannot read `.dlway/project.db`, so the records are also written as `.dlway/records.json`
 * (lib/projectFolder in the web code), which it loads when it opens the folder. The dataset files are in
 * `.dlway/store/` already.
 */
const webFolder = (root: string) => new TauriDirectoryHandle(root) as unknown as FileSystemDirectoryHandle;

async function saveForWeb(sync: ProjectRecords): Promise<void> {
    const project = sync.current();
    if (!project) return;
    try {
        const result = await writeFolderRecords(webFolder(project.root), project.projectId, 'desktop', { appBlobs: null });
        if (result.status === 'changed-elsewhere') say('This folder was changed elsewhere while it was open here. Close the folder and open it again to load those changes.');
    } catch (error) {
        console.warn('[studio] the records for the Web Studio were not saved', error);
    }
}

/**
 * Before a folder is opened: loads what the Web Studio wrote into it, if this app has not seen that yet. Returns the
 * project it belongs to when records were loaded.
 */
export async function loadWebRecords(root: string, projectId: string | null): Promise<string | null> {
    const folder = webFolder(root);
    try {
        const file = await readRecords(folder);
        if (!file) return null;
        if (projectId && file.projectId !== projectId) {
            say('This folder holds records of two different projects, so the ones the Web Studio wrote were not loaded.');
            return null;
        }
        const result = await loadFolderRecords(folder, { appBlobs: null, from: ['web'] });
        if (result.status !== 'loaded') return null;
        if (result.notice) say(result.notice);
        return result.projectId;
    } catch (error) {
        say(`The project records in this folder could not be read: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

let quiet: ReturnType<typeof setTimeout> | undefined;
let longest: ReturnType<typeof setTimeout> | undefined;

export function save(): void {
    clearTimeout(quiet);
    clearTimeout(longest);
    longest = undefined;
    if (!records) return;
    if (saving) {
        // One save at a time; the changes made meanwhile are saved right after it.
        again = true;
        return;
    }
    const pending = records;
    saving = pending
        .then(async (r) => {
            const started = performance.now();
            await r.flush();
            await saveForWeb(r);
            lastCost = performance.now() - started;
        })
        .finally(() => {
            saving = null;
            if (again) {
                again = false;
                save();
            }
        });
}

/** How long the last save took, in milliseconds (for measurements). */
export const lastSaveCost = () => lastCost;

function written(store: string): void {
    if (!records) return;
    void records.then((r) => r.markDirty(store));
    clearTimeout(quiet);
    quiet = setTimeout(save, Math.max(QUIET_MS, 2 * lastCost));
    longest ??= setTimeout(save, Math.max(LONGEST_MS, DUTY * lastCost));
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
