// The File System Access handles over a stand-in for the Rust file commands (a real temporary folder, the same
// error names and the same temp-file-then-rename writes as src-tauri/src/domain/studio/fsx.rs).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, existsSync, openSync, writeSync, closeSync, ftruncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessions = new Map<number, { fd: number; temp: string; target: string }>();
let nextSession = 1;

const fail = (name: string, text: string) => Promise.reject(`${name}|${text}`);
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args: Record<string, unknown> | Uint8Array, options?: { headers?: Record<string, string> }) => {
        const a = args as Record<string, unknown>;
        switch (command) {
            case 'fsx_stat':
                try {
                    const s = statSync(a.path as string);
                    return { kind: s.isDirectory() ? 'directory' : 'file', size: s.isDirectory() ? 0 : s.size, modifiedMs: Math.floor(s.mtimeMs) };
                } catch (e) {
                    return isMissing(e) ? fail('NotFoundError', 'That path was not found.') : Promise.reject(String(e));
                }
            case 'fsx_list':
                return readdirSync(a.path as string, { withFileTypes: true })
                    .filter((e) => !e.name.includes('.dlway-tmp-'))
                    .map((e) => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }))
                    .sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
            case 'fsx_read': {
                const bytes = readFileSync(a.path as string);
                const start = Number(a.offset ?? 0);
                const end = a.length === undefined ? bytes.length : start + Number(a.length);
                const slice = bytes.subarray(start, end);
                return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
            }
            case 'fsx_mkdir':
                mkdirSync(a.path as string, { recursive: true });
                return;
            case 'fsx_remove':
                rmSync(a.path as string, { recursive: !!a.recursive, force: false });
                return;
            case 'fsx_write_open': {
                const target = a.path as string;
                const id = nextSession++;
                const temp = `${target}.dlway-tmp-${id}`;
                if (a.keepExisting && existsSync(target)) writeFileSync(temp, readFileSync(target));
                else writeFileSync(temp, '');
                sessions.set(id, { fd: openSync(temp, 'r+'), temp, target });
                return id;
            }
            case 'fsx_write': {
                const session = sessions.get(Number(options?.headers?.['x-session']));
                if (!session) return fail('InvalidStateError', 'That write was already finished.');
                const bytes = args as Uint8Array;
                writeSync(session.fd, bytes, 0, bytes.length, Number(options?.headers?.['x-position']));
                return;
            }
            case 'fsx_write_truncate':
                ftruncateSync(sessions.get(Number(a.session))!.fd, Number(a.size));
                return;
            case 'fsx_write_close': {
                const session = sessions.get(Number(a.session))!;
                closeSync(session.fd);
                renameSync(session.temp, session.target);
                sessions.delete(Number(a.session));
                return;
            }
            case 'fsx_write_abort': {
                const session = sessions.get(Number(a.session));
                if (session) {
                    closeSync(session.fd);
                    rmSync(session.temp, { force: true });
                    sessions.delete(Number(a.session));
                }
                return;
            }
            default:
                throw new Error(`unexpected command ${command}`);
        }
    },
}));

const { TauriDirectoryHandle } = await import('../handles');

let root: string;
let dir: InstanceType<typeof TauriDirectoryHandle>;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dlway-handles-'));
    dir = new TauriDirectoryHandle(root);
});

async function expectError(promise: Promise<unknown>, name: string) {
    const error = await promise.then(
        () => null,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe(name);
}

describe('directories and files', () => {
    it('creates folders on request and says NotFoundError when asked not to', async () => {
        await expectError(dir.getDirectoryHandle('data'), 'NotFoundError');
        const data = await dir.getDirectoryHandle('data', { create: true });
        expect(data.kind).toBe('directory');
        expect(data.name).toBe('data');
        expect(statSync(join(root, 'data')).isDirectory()).toBe(true);
        // asking again without create finds it
        expect((await dir.getDirectoryHandle('data')).name).toBe('data');
    });

    it('creates an empty file on request and tells files from folders', async () => {
        await expectError(dir.getFileHandle('a.csv'), 'NotFoundError');
        const file = await dir.getFileHandle('a.csv', { create: true });
        expect(statSync(join(root, 'a.csv')).size).toBe(0);
        expect((await file.getFile()).size).toBe(0);
        await expectError(dir.getDirectoryHandle('a.csv'), 'TypeMismatchError');
        mkdirSync(join(root, 'folder'));
        await expectError(dir.getFileHandle('folder'), 'TypeMismatchError');
    });

    it('refuses names that would leave the folder', async () => {
        for (const name of ['', '.', '..', 'a/b', 'a\\b']) {
            await expect(dir.getFileHandle(name, { create: true })).rejects.toBeInstanceOf(TypeError);
        }
    });

    it('lists entries with their kind, in order, through entries(), keys(), values() and for await', async () => {
        mkdirSync(join(root, 'sub'));
        writeFileSync(join(root, 'b.txt'), 'b');
        writeFileSync(join(root, 'a.txt'), 'a');
        const seen: string[] = [];
        for await (const [name, handle] of dir.entries()) seen.push(`${name}:${handle.kind}`);
        expect(seen).toEqual(['a.txt:file', 'b.txt:file', 'sub:directory']);
        const keys: string[] = [];
        for await (const key of dir.keys()) keys.push(key);
        expect(keys).toEqual(['a.txt', 'b.txt', 'sub']);
        const viaIterator: string[] = [];
        for await (const [name] of dir) viaIterator.push(name);
        expect(viaIterator).toEqual(keys);
    });

    it('removes entries, and non-empty folders only when asked', async () => {
        mkdirSync(join(root, 'full'));
        writeFileSync(join(root, 'full', 'x'), 'x');
        writeFileSync(join(root, 'f.txt'), 'f');
        await dir.removeEntry('f.txt');
        expect(existsSync(join(root, 'f.txt'))).toBe(false);
        await expect(dir.removeEntry('full')).rejects.toBeTruthy();
        await dir.removeEntry('full', { recursive: true });
        expect(existsSync(join(root, 'full'))).toBe(false);
    });

    it('works out the path from a folder to something inside it', async () => {
        const sub = await dir.getDirectoryHandle('a', { create: true });
        const deep = await (await sub.getDirectoryHandle('b', { create: true })).getFileHandle('c.txt', { create: true });
        expect(await dir.resolve(deep)).toEqual(['a', 'b', 'c.txt']);
        expect(await dir.resolve(dir)).toEqual([]);
        expect(await sub.resolve(new TauriDirectoryHandle(join(tmpdir(), 'elsewhere')))).toBeNull();
        expect(await deep.isSameEntry(await (await (await dir.getDirectoryHandle('a')).getDirectoryHandle('b')).getFileHandle('c.txt'))).toBe(true);
    });
});

describe('reading', () => {
    it('gives a File with the real name, size, type and modified time', async () => {
        writeFileSync(join(root, 'iris.csv'), 'a,b\n1,2\n');
        const file = await (await dir.getFileHandle('iris.csv')).getFile();
        expect(file.name).toBe('iris.csv');
        expect(file.size).toBe(8);
        expect(file.type).toBe('text/csv');
        expect(await file.text()).toBe('a,b\n1,2\n');
        expect(Math.abs(file.lastModified - statSync(join(root, 'iris.csv')).mtimeMs)).toBeLessThan(2);
    });
});

describe('writing', () => {
    it('writes strings and bytes, and the file appears when the stream closes', async () => {
        const handle = await dir.getFileHandle('out.txt', { create: true });
        const writable = await handle.createWritable();
        await writable.write('hello ');
        await writable.write(new TextEncoder().encode('world'));
        expect(readFileSync(join(root, 'out.txt'), 'utf8')).toBe('');
        expect(readdirSync(root).some((n) => n.includes('.dlway-tmp-'))).toBe(true);
        await writable.close();
        expect(readFileSync(join(root, 'out.txt'), 'utf8')).toBe('hello world');
        expect(readdirSync(root)).toEqual(['out.txt']);
    });

    it('replaces the old content by default and keeps it with keepExistingData', async () => {
        writeFileSync(join(root, 'f.txt'), 'old content');
        const handle = await dir.getFileHandle('f.txt');
        let writable = await handle.createWritable();
        await writable.write('new');
        await writable.close();
        expect(readFileSync(join(root, 'f.txt'), 'utf8')).toBe('new');
        writable = await handle.createWritable({ keepExistingData: true });
        await writable.seek(1);
        await writable.write('E');
        await writable.close();
        expect(readFileSync(join(root, 'f.txt'), 'utf8')).toBe('nEw');
    });

    it('supports write-with-position, seek and truncate', async () => {
        const handle = await dir.getFileHandle('p.bin', { create: true });
        const writable = await handle.createWritable();
        await writable.write({ type: 'write', data: 'abcdef', position: 0 });
        await writable.write({ type: 'write', data: 'XY', position: 2 });
        await writable.truncate(5);
        await writable.close();
        expect(readFileSync(join(root, 'p.bin'), 'utf8')).toBe('abXYe');
    });

    it('an aborted write leaves the file as it was', async () => {
        writeFileSync(join(root, 'keep.txt'), 'keep');
        const writable = await (await dir.getFileHandle('keep.txt')).createWritable();
        await writable.write('discard');
        await writable.abort();
        expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('keep');
        expect(readdirSync(root)).toEqual(['keep.txt']);
    });

    it('is a real WritableStream, so a stream can be piped into it (the Data Hub does this)', async () => {
        const handle = await dir.getFileHandle('piped.txt', { create: true });
        const writable = await handle.createWritable();
        const source = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('one,'));
                controller.enqueue(new TextEncoder().encode('two'));
                controller.close();
            },
        });
        await source.pipeTo(writable as unknown as WritableStream<Uint8Array>);
        expect(readFileSync(join(root, 'piped.txt'), 'utf8')).toBe('one,two');
    });

    it('writes a Blob and splits large data into slices', async () => {
        const handle = await dir.getFileHandle('big.bin', { create: true });
        const writable = await handle.createWritable();
        const big = new Uint8Array(20 * 1024 * 1024).fill(7);
        await writable.write(new Blob([big]));
        await writable.close();
        expect(statSync(join(root, 'big.bin')).size).toBe(big.length);
    });
});
