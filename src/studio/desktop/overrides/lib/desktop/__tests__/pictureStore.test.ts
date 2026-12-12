// Where a Train finds the project's pictures (docs/mvs/decisions.md D-33): one read of the store's rows and one handle to learn the folder, not a handle (a stat) for each of 10,000 pictures.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probed: string[][] = [];
const handlesAsked: string[] = [];
let rows: { projectId: string; hash: string; opfsKey: string; legacy?: boolean }[] = [];
let rangeSeen: unknown = null;

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args: { paths: string[] }) => {
        if (command !== 'fsx_probe_images') throw new Error(`unexpected ${command}`);
        probed.push(args.paths);
        // A file that is not there answers null, as Rust's does.
        return args.paths.map((path) => (path.endsWith('/gone') ? null : { size: 10, sha256: `h-${path.split('/').pop()}`, extension: 'png' }));
    },
}));
vi.mock('@/lib/idb/schema', () => ({ openStudioDb: async () => ({}) }));
vi.mock('@/lib/dataHub/engine/engineFileSource', () => ({ engineFileSource: () => ({}) }));
vi.mock('@/lib/idb/db', () => ({
    getAll: async (_db: unknown, _store: string, range: unknown) => {
        rangeSeen = range;
        return rows;
    },
}));
vi.mock('@/lib/dataHub/storage/opfs', () => ({
    getBlobHandle: async (_project: string, hash: string) => {
        handlesAsked.push(hash);
        const row = rows.find((r) => r.hash === hash);
        const { TauriFileHandle } = await import('../../../../platform/fs/handles');
        return row ? new TauriFileHandle(row.legacy ? `D:/legacy/${row.opfsKey}` : `D:/proj/.dlway/store/dlway/projects/p1/blobs/${row.opfsKey}`) : null;
    },
}));
vi.mock('@/lib/pipelines/portability/projectFolder', () => ({ describeFolderError: String, writeFileInto: async () => ({}) }));
vi.mock('@/lib/portable/schema', () => ({ projectSchema: {} }));
vi.mock('@/lib/portable/write', () => ({ PortableWriteError: class extends Error {}, readProjectIndex: async () => null }));
vi.stubGlobal('IDBKeyRange', { bound: (lower: unknown, upper: unknown) => ({ lower, upper }) });

beforeEach(() => {
    probed.length = 0;
    handlesAsked.length = 0;
    rangeSeen = null;
});

describe('the pictures of a Train', () => {
    it('finds each picture beside the first, with one handle for all of them', async () => {
        rows = Array.from({ length: 5000 }, (_, i) => ({ projectId: 'p1', hash: `sha256:${i}`, opfsKey: `key-${i}` }));
        const { pictureStore } = await import('../training/portableFiles');
        const store = pictureStore('p1');
        const refs = rows.map((r) => r.hash);
        const found = await store.knownImages(refs);
        expect(found.size).toBe(5000);
        expect(handlesAsked).toEqual(['sha256:0']); // the folder, learned once
        expect(rangeSeen).toEqual({ lower: ['p1', ''], upper: ['p1', '\uffff'] }); // only this project's rows
        expect(probed.flat()).toHaveLength(5000);
        expect(probed.every((chunk) => chunk.length <= 2000)).toBe(true);
        expect(store.sources.get('sha256:42')).toBe('D:/proj/.dlway/store/dlway/projects/p1/blobs/key-42');
        expect(found.get('sha256:42')).toEqual({ sha256: 'h-key-42', size: 10, extension: 'png' });
    });

    it('leaves a picture with no row, a legacy one and one that is not on disk to the web (a handle each, or nothing)', async () => {
        rows = [
            { projectId: 'p1', hash: 'sha256:a', opfsKey: 'key-a' },
            { projectId: 'p1', hash: 'legacy-x', opfsKey: 'x', legacy: true },
            { projectId: 'p1', hash: 'sha256:gone', opfsKey: 'gone' },
        ];
        const { pictureStore } = await import('../training/portableFiles');
        const store = pictureStore('p1');
        const found = await store.knownImages(['sha256:a', 'legacy-x', 'sha256:gone', 'sha256:norow']);
        expect([...found.keys()].sort()).toEqual(['legacy-x', 'sha256:a']);
        expect(handlesAsked.sort()).toEqual(['legacy-x', 'sha256:a', 'sha256:norow']);
        expect(store.sources.has('sha256:gone')).toBe(false); // Rust said it is not there: the page reads it and says what is wrong
    });
});
