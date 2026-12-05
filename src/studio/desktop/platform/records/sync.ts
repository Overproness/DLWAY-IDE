// Keeps a project's records the same in the app's database (the working copy the web code uses) and in
// `<project>/.dlway/project.db` (what travels with the folder). docs/native-port/01.
//
// Opening a folder: its records are loaded when the folder is newer, is a different copy, or the app has none for
// the project; otherwise the working copy is the newer one and its changes are written to the folder. While open,
// every change to the database is followed by a write of the rows that differ.
import { decode, encode, hash, Unstorable } from './codec';
import { describeNeutralized, neutralizeForeignRow, nothingNeutralized } from './foreign';
import { PROJECT_STORES, affectedStores, keyOf, projectRows, type Row, type StoreReader } from './scope';

export interface Opened {
    exists: boolean;
    projectId: string | null;
    projectName: string | null;
    generation: number;
    locked: boolean;
}

export interface StoredRow {
    store: string;
    key: string;
    hash: string;
    value?: string;
}

export interface RecordsBackend {
    open(root: string): Promise<Opened>;
    index(root: string): Promise<StoredRow[]>;
    read(root: string, after: { store: string; key: string } | null, limit: number): Promise<StoredRow[]>;
    apply(root: string, projectId: string, projectName: string, base: number, upserts: StoredRow[], deletes: { store: string; key: string }[]): Promise<number>;
    release(root: string): Promise<void>;
}

export interface WorkingCopy extends StoreReader {
    /** Removes the project's rows and puts these instead, all or nothing. */
    replace(remove: Map<string, unknown[]>, put: Map<string, Row[]>): Promise<void>;
}

export interface FolderState {
    /** The folder the working copy was last brought in line with. */
    path: string;
    generation: number;
    /** Every folder of this project this computer wrote or loaded, with the generation it last saw there. */
    folders?: Record<string, number>;
}

export interface StateStore {
    get(projectId: string): FolderState | null;
    set(projectId: string, state: FolderState): void;
}

export interface SyncEvents {
    /** Said to the person: why their records are not being saved to the folder. */
    warn(message: string): void;
}

interface Attached {
    root: string;
    projectId: string;
    name: string;
    generation: number;
    /** store -> key -> hash, as the folder has it. */
    known: Map<string, Map<string, string>>;
    readOnly: boolean;
}

const PAGE = 500;

const samePath = (a: string) => a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function knownFrom(rows: StoredRow[]): Map<string, Map<string, string>> {
    const known = new Map<string, Map<string, string>>();
    for (const row of rows) {
        if (!known.has(row.store)) known.set(row.store, new Map());
        known.get(row.store)!.set(row.key, row.hash);
    }
    return known;
}

export class ProjectRecords {
    private attached: Attached | null = null;
    private prepared = new Map<string, { generation: number; known: Map<string, Map<string, string>>; locked: boolean }>();
    private dirty = new Set<string>();
    private queue: Promise<void> = Promise.resolve();

    constructor(
        private backend: RecordsBackend,
        private copy: WorkingCopy,
        private state: StateStore,
        private events: SyncEvents,
    ) {}

    /** Before the project is opened: brings the working copy in line with the folder. */
    async prepare(root: string): Promise<{ projectId: string | null; projectName: string | null; changed: boolean }> {
        await this.flush();
        const opened = await this.backend.open(root);
        if (opened.locked) this.events.warn('Another DLWAY window has this project open: changes made here are not saved to the folder.');
        if (!opened.exists || !opened.projectId) {
            this.prepared.set(samePath(root), { generation: opened.generation, known: new Map(), locked: opened.locked });
            return { projectId: null, projectName: null, changed: false };
        }
        const projectId = opened.projectId;
        const index = await this.backend.index(root);
        const known = knownFrom(index);
        const state = this.state.get(projectId);
        const local = (await projectRows(this.copy, projectId, ['projects'])).get('projects') ?? [];
        // An empty records file says nothing; replacing the working copy with it would lose the project.
        const folderWins = index.length > 0 && (!state || state.path !== samePath(root) || state.generation !== opened.generation || local.length === 0);
        // Someone else's when this computer never saw the folder at this generation: a copy received, or a folder
        // another computer (or another DLWAY profile) wrote since. Its rows must not start work by themselves.
        const seen = state?.folders?.[samePath(root)] ?? (state?.path === samePath(root) ? state.generation : undefined);
        if (folderWins) await this.load(root, projectId, seen !== opened.generation);
        this.prepared.set(samePath(root), { generation: opened.generation, known, locked: opened.locked });
        this.remember(projectId, root, opened.generation);
        return { projectId, projectName: opened.projectName, changed: folderWins };
    }

    private remember(projectId: string, root: string, generation: number): void {
        const folders = { ...(this.state.get(projectId)?.folders ?? {}), [samePath(root)]: generation };
        this.state.set(projectId, { path: samePath(root), generation, folders });
    }

    private async load(root: string, projectId: string, foreign: boolean): Promise<void> {
        const incoming = new Map<string, Row[]>();
        const neutralized = nothingNeutralized();
        let after: { store: string; key: string } | null = null;
        for (;;) {
            const page: StoredRow[] = await this.backend.read(root, after, PAGE);
            if (page.length === 0) break;
            for (const row of page) {
                if (!PROJECT_STORES.includes(row.store) || row.value === undefined) continue;
                if (!incoming.has(row.store)) incoming.set(row.store, []);
                const value = decode(row.value) as Row;
                if (foreign) neutralizeForeignRow(row.store, value, neutralized);
                incoming.get(row.store)!.push(value);
            }
            after = { store: page[page.length - 1].store, key: page[page.length - 1].key };
        }
        const notice = describeNeutralized(neutralized);
        if (notice) this.events.warn(notice);
        const present = new Set(this.copy.stores());
        for (const store of [...incoming.keys()]) if (!present.has(store)) incoming.delete(store);
        const remove = new Map<string, unknown[]>();
        for (const [store, rows] of await projectRows(this.copy, projectId)) remove.set(store, rows.map((row) => keyOf(row, this.copy.keyPath(store))));
        await this.copy.replace(remove, incoming);
    }

    /** The project is open: write what the folder is missing, and keep writing changes. */
    attach(root: string, projectId: string, name: string): void {
        const info = this.prepared.get(samePath(root));
        const previous = this.attached;
        if (previous && samePath(previous.root) !== samePath(root)) void this.backend.release(previous.root).catch(() => {});
        this.attached = { root, projectId, name, generation: info?.generation ?? 0, known: info?.known ?? new Map(), readOnly: info?.locked ?? false };
        for (const store of PROJECT_STORES) this.dirty.add(store);
        void this.flush();
    }

    /** The project whose changes are being written, or null. */
    current(): { root: string; projectId: string } | null {
        return this.attached && !this.attached.readOnly ? { root: this.attached.root, projectId: this.attached.projectId } : null;
    }

    /** Called for every write to the database; the next flush rereads that store. */
    markDirty(store: string): void {
        for (const affected of affectedStores(store)) this.dirty.add(affected);
    }

    hasChanges(): boolean {
        return this.attached !== null && !this.attached.readOnly && this.dirty.size > 0;
    }

    /** Writes the rows that changed. Calls queue up, so two never write at once. */
    flush(): Promise<void> {
        this.queue = this.queue.then(() => this.push()).catch((error) => console.warn('[studio] project records were not saved', error));
        return this.queue;
    }

    /** Stops writing for the current project and gives up its folder lock. */
    async detach(): Promise<void> {
        await this.flush();
        const attached = this.attached;
        this.attached = null;
        if (attached) await this.backend.release(attached.root).catch(() => {});
    }

    private async push(): Promise<void> {
        const project = this.attached;
        if (!project || project.readOnly || this.dirty.size === 0) return;
        const stores = [...this.dirty];
        this.dirty.clear();
        try {
            const upserts: StoredRow[] = [];
            const deletes: { store: string; key: string }[] = [];
            const next = new Map<string, Map<string, string>>();
            for (const [store, rows] of await projectRows(this.copy, project.projectId, stores)) {
                const keyPath = this.copy.keyPath(store);
                const before = project.known.get(store) ?? new Map<string, string>();
                const after = new Map<string, string>();
                for (const row of rows) {
                    const key = JSON.stringify(keyOf(row, keyPath));
                    let value: string;
                    try {
                        value = await encode(row);
                    } catch (error) {
                        if (error instanceof Unstorable) continue; // e.g. a link to a file this page was handed
                        throw error;
                    }
                    const digest = hash(value);
                    after.set(key, digest);
                    if (before.get(key) !== digest) upserts.push({ store, key, hash: digest, value });
                }
                for (const key of before.keys()) if (!after.has(key)) deletes.push({ store, key });
                next.set(store, after);
            }
            if (upserts.length === 0 && deletes.length === 0) return;
            const generation = await this.backend.apply(project.root, project.projectId, project.name, project.generation, upserts, deletes);
            project.generation = generation;
            for (const [store, rows] of next) project.known.set(store, rows);
            this.prepared.set(samePath(project.root), { generation, known: project.known, locked: false });
            this.remember(project.projectId, project.root, generation);
        } catch (error) {
            for (const store of stores) this.dirty.add(store);
            const message = String(error);
            if (message.includes('conflict|') || message.includes('locked|')) {
                project.readOnly = true;
                this.events.warn(`Changes are no longer saved to the project folder: ${message.split('|').pop()} Close the folder and open it again.`);
                return;
            }
            throw error;
        }
    }
}
