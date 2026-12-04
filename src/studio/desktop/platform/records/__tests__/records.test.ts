import { describe, expect, it } from 'vitest';
import { decode, encode, hash, Unstorable } from '../codec';
import { kvBelongs, projectRows, type Row } from '../scope';
import { ProjectRecords, type FolderState, type RecordsBackend, type StoredRow, type WorkingCopy } from '../sync';

const KEY_PATHS: Record<string, string | string[]> = {
    projects: 'id',
    datasets: 'id',
    versions: 'id',
    profiles: ['versionId', 'assetPath'],
    trees: ['treeId', 'path'],
    blobs: ['projectId', 'hash'],
    kv: 'key',
    pipelineDefinitions: 'id',
    pipelineRevisions: 'id',
    jobs: 'id',
};

class Copy implements WorkingCopy {
    data = new Map<string, Map<string, Row>>(Object.keys(KEY_PATHS).map((s) => [s, new Map()]));
    stores = () => Object.keys(KEY_PATHS);
    keyPath = (store: string) => KEY_PATHS[store];
    private id(store: string, row: Row) {
        const path = KEY_PATHS[store];
        return JSON.stringify(Array.isArray(path) ? path.map((p) => row[p]) : row[path]);
    }
    put(store: string, row: Row) {
        this.data.get(store)!.set(this.id(store, row), structuredClone(row));
    }
    remove(store: string, key: unknown) {
        this.data.get(store)!.delete(JSON.stringify(key));
    }
    getAll = async (store: string) => [...this.data.get(store)!.values()].map((row) => structuredClone(row));
    async replace(remove: Map<string, unknown[]>, put: Map<string, Row[]>) {
        for (const [store, keys] of remove) for (const key of keys) this.remove(store, key);
        for (const [store, rows] of put) for (const row of rows) this.put(store, row);
    }
}

/** What records.rs does, in memory: one folder per root. */
class Folder implements RecordsBackend {
    folders = new Map<string, { projectId: string; name: string; generation: number; rows: Map<string, StoredRow> }>();
    locked = false;
    open = async (root: string) => {
        const f = this.folders.get(root);
        return { exists: !!f, projectId: f?.projectId ?? null, projectName: f?.name ?? null, generation: f?.generation ?? 0, locked: this.locked };
    };
    private sorted = (root: string) => [...(this.folders.get(root)?.rows.values() ?? [])].sort((a, b) => (a.store + '\0' + a.key < b.store + '\0' + b.key ? -1 : 1));
    index = async (root: string) => this.sorted(root).map(({ value: _v, ...row }) => row);
    read = async (root: string, after: { store: string; key: string } | null, limit: number) =>
        this.sorted(root)
            .filter((r) => !after || r.store + '\0' + r.key > after.store + '\0' + after.key)
            .slice(0, limit);
    async apply(root: string, projectId: string, name: string, base: number, upserts: StoredRow[], deletes: { store: string; key: string }[]) {
        if (this.locked) throw new Error('locked|someone else');
        const f = this.folders.get(root) ?? { projectId, name, generation: 0, rows: new Map<string, StoredRow>() };
        if (f.generation !== base) throw new Error('conflict|changed elsewhere');
        for (const row of upserts) f.rows.set(row.store + '\0' + row.key, row);
        for (const row of deletes) f.rows.delete(row.store + '\0' + row.key);
        f.generation += 1;
        this.folders.set(root, f);
        return f.generation;
    }
    release = async () => {};
    copyFolder(from: string, to: string) {
        const f = this.folders.get(from)!;
        this.folders.set(to, { ...f, rows: new Map(f.rows) });
    }
}

const stateStore = () => {
    const all = new Map<string, FolderState>();
    return { get: (id: string) => all.get(id) ?? null, set: (id: string, v: FolderState) => void all.set(id, v) };
};

function seed(copy: Copy) {
    copy.put('projects', { id: 'p1', name: 'Demo' });
    copy.put('datasets', { id: 'd1', projectId: 'p1', name: 'sales' });
    copy.put('versions', { id: 'v1', projectId: 'p1', datasetId: 'd1', treeId: 't1', at: new Date(0) });
    copy.put('profiles', { versionId: 'v1', assetPath: 'a', profiles: [1, 2] });
    copy.put('trees', { treeId: 't1', path: 'a', blob: { hash: 'h' } });
    copy.put('blobs', { projectId: 'p1', hash: 'h' });
    copy.put('datasets', { id: 'other', projectId: 'p2', name: 'not mine' });
    copy.put('kv', { key: 'integrity:p1:v1', projectId: 'p1', value: 1 });
    copy.put('kv', { key: 'huggingface.token', value: 'hf_secret' });
}

const warnings: string[] = [];
const make = (copy: Copy, folder: Folder, state = stateStore()) => new ProjectRecords(folder, copy, state, { warn: (m) => warnings.push(m) });
const stores = (folder: Folder, root: string) => [...folder.folders.get(root)!.rows.values()].map((r) => `${r.store}:${r.key}`).sort();

describe('codec', () => {
    it('gives back what went in, including what JSON loses', async () => {
        const value = {
            a: undefined,
            b: new Date(5),
            c: [NaN, Infinity, -0, 12n],
            d: new Map([['k', new Set([1])]]),
            e: new Uint8Array([1, 2, 3]),
            f: new Float32Array([1.5]),
            g: { $t: 'not a tag' },
            h: /a+b/gi,
        };
        const back = decode(await encode(value)) as typeof value;
        expect(back).toEqual(value);
        expect(Object.is(back.c[2], -0)).toBe(true);
        expect('a' in back).toBe(true);
    });

    it('keeps blobs and files', async () => {
        const back = decode(await encode({ b: new Blob(['hi'], { type: 'text/plain' }), f: new File(['x'], 'a.txt', { lastModified: 7 }) })) as { b: Blob; f: File };
        expect([await back.b.text(), back.b.type, back.f.name, back.f.lastModified, await back.f.text()]).toEqual(['hi', 'text/plain', 'a.txt', 7, 'x']);
    });

    it('refuses what only means something in this page', async () => {
        class Handle {
            get [Symbol.toStringTag]() {
                return 'FileSystemFileHandle';
            }
        }
        await expect(encode({ h: new Handle() })).rejects.toBeInstanceOf(Unstorable);
        await expect(encode({ f: () => 1 })).rejects.toBeInstanceOf(Unstorable);
        const loop: Record<string, unknown> = {};
        loop.self = loop;
        await expect(encode(loop)).rejects.toBeInstanceOf(Unstorable);
    });

    it('hashes the same text the same way', () => {
        expect(hash('abc')).toBe(hash('abc'));
        expect(hash('abc')).not.toBe(hash('abd'));
    });
});

describe('scope', () => {
    it('takes a project\'s rows, with children found through their parents', async () => {
        const copy = new Copy();
        seed(copy);
        const rows = await projectRows(copy, 'p1');
        expect(Object.fromEntries([...rows].filter(([, r]) => r.length).map(([s, r]) => [s, r.length]))).toEqual({ projects: 1, datasets: 1, versions: 1, profiles: 1, trees: 1, blobs: 1, kv: 1 });
    });

    it('never takes a secret, whatever project it claims', () => {
        expect(kvBelongs({ key: 'integrity:p1:x', projectId: 'p1' }, 'p1')).toBe(true);
        expect(kvBelongs({ key: 'huggingface.token', projectId: 'p1' }, 'p1')).toBe(false);
        expect(kvBelongs({ key: 'activityLog:p1:apiKey', projectId: 'p1' }, 'p1')).toBe(false);
        expect(kvBelongs({ key: 'migration:v2' }, 'p1')).toBe(false);
        expect(kvBelongs({ key: 'integrity:p2:x', projectId: 'p2' }, 'p1')).toBe(false);
    });
});

describe('ProjectRecords', () => {
    it('writes an existing project into an empty folder, then only what changes', async () => {
        const copy = new Copy();
        seed(copy);
        const folder = new Folder();
        const records = make(copy, folder);
        expect(await records.prepare('D:/proj')).toMatchObject({ projectId: null, changed: false });
        records.attach('D:/proj', 'p1', 'Demo');
        await records.flush();
        expect(stores(folder, 'D:/proj')).toHaveLength(7);
        expect(stores(folder, 'D:/proj').join()).not.toContain('token');
        const generation = folder.folders.get('D:/proj')!.generation;
        records.markDirty('datasets');
        await records.flush();
        expect(folder.folders.get('D:/proj')!.generation).toBe(generation);
        copy.put('datasets', { id: 'd1', projectId: 'p1', name: 'renamed' });
        records.markDirty('datasets');
        await records.flush();
        expect(folder.folders.get('D:/proj')!.generation).toBe(generation + 1);
    });

    it('removes rows from the folder when they are deleted, children included', async () => {
        const copy = new Copy();
        seed(copy);
        const folder = new Folder();
        const records = make(copy, folder);
        await records.prepare('D:/proj');
        records.attach('D:/proj', 'p1', 'Demo');
        await records.flush();
        copy.remove('versions', 'v1');
        records.markDirty('versions');
        await records.flush();
        expect(stores(folder, 'D:/proj')).toEqual(expect.not.arrayContaining([expect.stringContaining('profiles'), expect.stringContaining('trees'), expect.stringContaining('versions')]));
    });

    it('loads a folder the app has never seen: the copied-folder case', async () => {
        const original = new Copy();
        seed(original);
        const folder = new Folder();
        const first = make(original, folder);
        await first.prepare('D:/proj');
        first.attach('D:/proj', 'p1', 'Demo');
        await first.flush();
        folder.copyFolder('D:/proj', 'E:/copied');

        const fresh = new Copy(); // another computer
        const second = make(fresh, folder);
        expect(await second.prepare('E:/copied')).toMatchObject({ projectId: 'p1', changed: true });
        expect((await fresh.getAll('datasets')).map((r) => r.id)).toEqual(['d1']);
        expect((await fresh.getAll('versions'))[0].at).toEqual(new Date(0));
        expect(await fresh.getAll('profiles')).toHaveLength(1);
    });

    it('loads a folder from elsewhere with its schedules off, no trusted code and its jobs held', async () => {
        const trust = { codeHash: 'abc', trustedAt: 1 };
        const codeStep = { id: 'n1', operationId: 'runCode', config: { language: 'python', code: 'open("x","w")', trust } };
        const pipeline = () => ({ id: 'pl1', projectId: 'p1', name: 'Nightly', draft: { nodes: [structuredClone(codeStep)], edges: [] }, trigger: { kind: 'interval', everyMinutes: 1, enabled: true, nextDueAt: 0 } });
        const original = new Copy();
        seed(original);
        original.put('pipelineDefinitions', pipeline());
        original.put('pipelineRevisions', { id: 'r1', projectId: 'p1', definitionId: 'pl1', nodes: [structuredClone(codeStep)], edges: [] });
        original.put('jobs', { id: 'j1', projectId: 'p1', kind: 'profile', state: 'queued', logs: [] });
        original.put('jobs', { id: 'j2', projectId: 'p1', kind: 'profile', state: 'failed', logs: [] });
        const folder = new Folder();
        const state = stateStore();
        const first = make(original, folder, state);
        await first.prepare('D:/proj');
        first.attach('D:/proj', 'p1', 'Demo');
        await first.flush();

        // The computer that last wrote the folder keeps everything as it was.
        const again = make(original, folder, state);
        expect(await again.prepare('D:/proj')).toMatchObject({ changed: false });
        expect((await original.getAll('pipelineDefinitions'))[0]).toMatchObject({ trigger: { enabled: true }, draft: { nodes: [{ config: { trust } }] } });

        // A copy opened elsewhere: nothing starts by itself.
        folder.copyFolder('D:/proj', 'E:/copied');
        warnings.length = 0;
        const fresh = new Copy();
        const second = make(fresh, folder);
        expect(await second.prepare('E:/copied')).toMatchObject({ projectId: 'p1', changed: true });
        const [definition] = await fresh.getAll('pipelineDefinitions');
        expect(definition.trigger).toMatchObject({ enabled: false, everyMinutes: 1 });
        expect(JSON.stringify(definition)).not.toContain('codeHash');
        expect(JSON.stringify(await fresh.getAll('pipelineRevisions'))).not.toContain('codeHash');
        expect((definition.draft as { nodes: { config: { code: string } }[] }).nodes[0].config.code).toBe('open("x","w")');
        const jobs = Object.fromEntries((await fresh.getAll('jobs')).map((j) => [j.id, j]));
        expect(jobs.j1).toMatchObject({ state: 'queued', pause: 'paused' });
        expect(jobs.j2).toMatchObject({ state: 'failed' });
        expect(jobs.j2.pause).toBeUndefined();
        expect(warnings.join(' ')).toMatch(/1 pipeline schedule was turned off; 2 code steps must be reviewed.*1 waiting job is held/);
    });

    it('switching between two copies of one project on this computer neutralises neither', async () => {
        const trust = { codeHash: 'abc', trustedAt: 1 };
        const copy = new Copy();
        seed(copy);
        copy.put('pipelineDefinitions', { id: 'pl1', projectId: 'p1', name: 'N', draft: { nodes: [{ id: 'n', config: { trust } }] }, trigger: { kind: 'interval', everyMinutes: 1, enabled: true } });
        const folder = new Folder();
        const state = stateStore();
        const app = make(copy, folder, state);
        await app.prepare('D:/a');
        app.attach('D:/a', 'p1', 'Demo');
        await app.flush();
        // This computer makes a copy of its own folder and writes it too.
        folder.copyFolder('D:/a', 'D:/b');
        expect(await make(copy, folder, state).prepare('D:/b')).toMatchObject({ changed: true });
        // The copy came from this computer's own folder, but this computer never saw it: treated as someone else's.
        expect((await copy.getAll('pipelineDefinitions'))[0].trigger).toMatchObject({ enabled: false });
        // Back to the original, which this computer wrote: loaded as it is, schedule and trust kept.
        expect(await make(copy, folder, state).prepare('D:/a')).toMatchObject({ changed: true });
        expect((await copy.getAll('pipelineDefinitions'))[0]).toMatchObject({ trigger: { enabled: true }, draft: { nodes: [{ config: { trust } }] } });
    });

    it('takes the folder when it moved on, and the working copy when only the app changed', async () => {
        const copy = new Copy();
        seed(copy);
        const folder = new Folder();
        const state = stateStore();
        const records = make(copy, folder, state);
        await records.prepare('D:/proj');
        records.attach('D:/proj', 'p1', 'Demo');
        await records.flush();
        // Changed in the app but not yet saved (the app was closed): the working copy is newer.
        copy.put('datasets', { id: 'd1', projectId: 'p1', name: 'unsaved edit' });
        const again = make(copy, folder, state);
        expect(await again.prepare('D:/proj')).toMatchObject({ changed: false });
        again.attach('D:/proj', 'p1', 'Demo');
        await again.flush();
        expect([...folder.folders.get('D:/proj')!.rows.values()].find((r) => r.store === 'datasets')!.value).toContain('unsaved edit');
        // Another copy of the app wrote the folder: the folder is newer.
        const f = folder.folders.get('D:/proj')!;
        f.generation += 1;
        f.rows.set('datasets\0"d1"', { store: 'datasets', key: '"d1"', hash: 'x', value: await encode({ id: 'd1', projectId: 'p1', name: 'from elsewhere' }) });
        const third = make(copy, folder, state);
        expect(await third.prepare('D:/proj')).toMatchObject({ changed: true });
        expect((await copy.getAll('datasets')).find((r) => r.id === 'd1')!.name).toBe('from elsewhere');
        expect((await copy.getAll('datasets')).map((r) => r.id).sort()).toEqual(['d1', 'other']);
    });

    it('never empties the working copy because the folder holds nothing', async () => {
        const copy = new Copy();
        seed(copy);
        const folder = new Folder();
        folder.folders.set('D:/proj', { projectId: 'p1', name: 'Demo', generation: 3, rows: new Map() });
        const records = make(copy, folder);
        expect(await records.prepare('D:/proj')).toMatchObject({ changed: false });
        expect(await copy.getAll('projects')).toHaveLength(1);
    });

    it('stops writing when another window holds the project', async () => {
        const copy = new Copy();
        seed(copy);
        const folder = new Folder();
        folder.locked = true;
        warnings.length = 0;
        const records = make(copy, folder);
        await records.prepare('D:/proj');
        records.attach('D:/proj', 'p1', 'Demo');
        await records.flush();
        expect(folder.folders.size).toBe(0);
        expect(warnings[0]).toContain('Another DLWAY window');
    });
});
