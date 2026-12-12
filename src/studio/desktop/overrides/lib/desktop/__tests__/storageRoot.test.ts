import { beforeEach, describe, expect, it, vi } from 'vitest';

// A plain function stands in for Tauri's `invoke` (not a vi.fn): vitest 3.2 marks a test failed when a spy it made rejects, even where the code under test catches it.
const host = vi.hoisted(() => ({
    calls: [] as Array<[string, unknown]>,
    answer: (async () => undefined) as (command: string, args: unknown) => Promise<unknown>,
}));
vi.mock('@tauri-apps/api/core', () => ({
    invoke: (command: string, args: unknown) => { host.calls.push([command, args]); return host.answer(command, args); },
}));
vi.mock('../../../../host/project', () => ({ currentFolder: () => null }));
vi.mock('../../../../platform/fs/native', () => ({ fsx: {} }));

import { TauriDirectoryHandle } from '../../../../platform/fs/handles';
import { NATIVE_SESSION } from '../../../../platform/engine/session';
import { copyFromDisk } from '../storageRoot';

const native = { [NATIVE_SESSION]: 3 };
const website = {};
const storeDir = () => new TauriDirectoryHandle('D:/project/.dlway/store') as unknown as FileSystemDirectoryHandle;

describe('a file the data engine wrote, stored by Rust', () => {
    beforeEach(() => { host.calls.length = 0; });

    it('is copied by the native engine into the store, and the page is not sent its bytes', async () => {
        host.answer = async () => ['abc123', 91_000_000];
        const stored = await copyFromDisk({ engineFile: { engine: native, name: 'prepflow-save-1.parquet' }, stream: () => { throw new Error('the page read it'); } }, storeDir(), 'key-1');
        expect(stored).toEqual({ hash: 'abc123', size: 91_000_000 });
        expect(host.calls).toEqual([['engine_store_file', { name: 'prepflow-save-1.parquet', to: 'D:/project/.dlway/store/key-1' }]]);
    });

    it('is left to the page for an engine that is not the native one, or a store that is not a folder on disk', async () => {
        expect(await copyFromDisk({ engineFile: { engine: website, name: 'x.parquet' } }, storeDir(), 'k')).toBeNull();
        expect(await copyFromDisk({ engineFile: { engine: native, name: 'x.parquet' } }, {} as FileSystemDirectoryHandle, 'k')).toBeNull();
        expect(host.calls).toEqual([]);
    });

    it('falls back to the page when Rust refuses the copy', async () => {
        host.answer = async () => { throw new Error('gone.parquet is not a file of the data engine.'); };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(await copyFromDisk({ engineFile: { engine: native, name: 'gone.parquet' } }, storeDir(), 'k')).toBeNull();
            expect(host.calls).toHaveLength(1);
        } finally {
            warn.mockRestore();
        }
    });
});
