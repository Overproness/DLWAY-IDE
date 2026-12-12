// What a Train does with the data file the engine wrote for a whole table (docs/mvs/decisions.md D-49): the store takes it by a copy Rust makes, Rust hashes it for the project folder, and,
// once the folder has it, the store lets its copy go (a table of gigabytes was kept twice before, found in a window on 10 December 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let probeAnswer: { size: number; sha256: string; extension: string | null } | null = { size: 1234, sha256: 'file-sha', extension: null };
let released: string[] = [];
let failRelease = false;

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args: { paths: string[] }) => {
        calls.push(`${command} ${args.paths.join(',')}`);
        return [probeAnswer];
    },
}));
vi.mock('@/lib/idb/schema', () => ({ openStudioDb: async () => ({}) }));
vi.mock('@/lib/idb/db', () => ({ getAll: async () => [] }));
vi.mock('@/lib/dataHub/engine/engineFileSource', () => ({ engineFileSource: (_engine: unknown, name: string) => ({ engineFile: { name } }) }));
vi.mock('@/lib/dataHub/storage/opfs', () => ({
    putBlob: async (project: string, source: { engineFile: { name: string } }) => {
        calls.push(`putBlob ${project} ${source.engineFile.name}`);
        return { hash: 'store-hash', opfsKey: 'key', size: 1234, deduped: false };
    },
    getBlobHandle: async () => {
        const { TauriFileHandle } = await import('../../../../platform/fs/handles');
        return new TauriFileHandle('D:/proj/.dlway/store/p1/blobs/key');
    },
    releaseBlob: async (project: string, hash: string) => {
        if (failRelease) throw new Error('store busy');
        released.push(`${project}:${hash}`);
    },
    gcProject: async (project: string) => {
        calls.push(`gcProject ${project}`);
    },
}));
vi.mock('@/lib/pipelines/portability/projectFolder', () => ({ describeFolderError: String, writeFileInto: async () => ({}) }));
vi.mock('@/lib/portable/schema', () => ({ projectSchema: {} }));
vi.mock('@/lib/portable/write', () => ({ PortableWriteError: class extends Error {}, readProjectIndex: async () => null }));

const NATIVE = { [Symbol.for('dlway.engine.nativeSession')]: 7 } as never;

beforeEach(() => {
    calls.length = 0;
    released = [];
    failRelease = false;
    probeAnswer = { size: 1234, sha256: 'file-sha', extension: null };
});

describe("a whole table's data file in a Train", () => {
    it('is stored by Rust, probed for its plain SHA-256 and remembered as the source of the folder copy', async () => {
        const { keepEngineFile } = await import('../training/portableFiles');
        const sources = new Map<string, string>();
        const staged: string[] = [];
        const kept = await keepEngineFile('p1', NATIVE, sources, staged)('export-data-1.parquet');
        expect(kept).toEqual({ sha256: 'file-sha', size: 1234, mediaRef: 'file-sha' });
        expect(calls).toEqual(['putBlob p1 export-data-1.parquet', 'fsx_probe_images D:/proj/.dlway/store/p1/blobs/key']);
        expect(sources.get('file-sha')).toBe('D:/proj/.dlway/store/p1/blobs/key');
        expect(staged).toEqual(['store-hash']);
    });

    it('is left to the page (null, nothing stored) when the engine is not the native one', async () => {
        const { keepEngineFile } = await import('../training/portableFiles');
        const staged: string[] = [];
        expect(await keepEngineFile('p1', {} as never, new Map(), staged)('export-data-1.parquet')).toBeNull();
        expect(calls).toEqual([]);
        expect(staged).toEqual([]);
    });

    it('is staged even when Rust cannot probe it, so the store still lets it go', async () => {
        probeAnswer = null;
        const { keepEngineFile, releaseStaged } = await import('../training/portableFiles');
        const staged: string[] = [];
        expect(await keepEngineFile('p1', NATIVE, new Map(), staged)('export-data-1.parquet')).toBeNull();
        expect(staged).toEqual(['store-hash']);
        await releaseStaged('p1', staged);
        expect(released).toEqual(['p1:store-hash']);
    });

    it('is let go once, with one collection, after the folder has it', async () => {
        const { releaseStaged } = await import('../training/portableFiles');
        const staged = ['a', 'b'];
        await releaseStaged('p1', staged);
        expect(released).toEqual(['p1:a', 'p1:b']);
        expect(calls).toEqual(['gcProject p1']);
        expect(staged).toEqual([]);
        // a second call (the error path after the success path) does nothing
        await releaseStaged('p1', staged);
        expect(calls).toEqual(['gcProject p1']);
    });

    it('does not turn a store that cannot release into a failed Train', async () => {
        failRelease = true;
        const { releaseStaged } = await import('../training/portableFiles');
        await expect(releaseStaged('p1', ['a'])).resolves.toBeUndefined();
        expect(calls).toEqual(['gcProject p1']);
    });
});
