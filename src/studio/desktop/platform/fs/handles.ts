// The File System Access API over the Rust file commands: what `showDirectoryPicker()` and friends give
// the web code in a browser, but backed by real files in the project folder.
// Design: docs/mvs/02-studio-host.md H-8. Only what the web code calls is implemented.
import { fsx, type NativeEntry } from './native';

const MIME: Record<string, string> = {
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    jsonl: 'application/x-ndjson',
    ndjson: 'application/x-ndjson',
    html: 'text/html',
    xml: 'application/xml',
    yaml: 'application/yaml',
    yml: 'application/yaml',
    py: 'text/x-python',
    ipynb: 'application/x-ipynb+json',
    parquet: 'application/vnd.apache.parquet',
    arrow: 'application/vnd.apache.arrow.file',
    zip: 'application/zip',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    onnx: 'application/octet-stream',
    safetensors: 'application/octet-stream',
};

const mimeFor = (name: string) => MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? '';

/** The most one `getFile()` reads into the page. The web code reads whole files; beyond this a file belongs to Python or to DuckDB's range reads. */
const MAX_GET_FILE_BYTES = 512 * 1024 * 1024;
/** Files above this are handed over as a Blob the browser fetches through the asset protocol and keeps itself (it
 * can spill to disk), so their bytes never become page memory (docs/native-port/03 step 2). */
const BLOB_FROM = 8 * 1024 * 1024;
const MAX_BLOB_BYTES = 4 * 1024 * 1024 * 1024;

/** Up to this size the file is fetched in one request. Tauri's asset protocol reads a whole-file request into one
 *  buffer in the app's process; a 2 GB file there ended the app (4 December 2026). */
const ONE_REQUEST_MAX = 256 * 1024 * 1024;

async function assetBlob(path: string, size: number): Promise<Blob | null> {
    try {
        const { convertFileSrc } = await import('@tauri-apps/api/core');
        const url = convertFileSrc(path);
        if (size <= ONE_REQUEST_MAX) {
            const response = await fetch(url);
            return response.ok ? await response.blob() : null;
        }
        // Larger files in byte ranges (the protocol answers at most about 1 MB per range): the browser keeps the parts,
        // and the app never holds more than one range.
        const parts: Blob[] = [];
        let at = 0;
        while (at < size) {
            const end = Math.min(size, at + 64 * 1024 * 1024) - 1;
            const response = await fetch(url, { headers: { Range: `bytes=${at}-${end}` } });
            if (response.status !== 206) return null;
            const part = await response.blob();
            if (part.size === 0) return null;
            parts.push(part);
            at += part.size;
        }
        return new Blob(parts);
    } catch {
        return null;
    }
}
/** Bytes sent to Rust per call. */
const WRITE_SLICE = 8 * 1024 * 1024;

export const joinPath = (base: string, name: string) => `${base.replace(/[\\/]+$/, '')}/${name}`;
export const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

function checkName(name: string): void {
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new TypeError(`"${name}" is not a valid file name.`);
}

/** The disk file a File from getFile() was read from, so native code can open that file instead of being sent its bytes back. */
const diskOrigins = new WeakMap<Blob, { path: string; size: number; modifiedMs: number }>();
/** The same, by name, size and time, for a File the page re-wrapped (a DataTransfer hands back new File objects). */
const recentOrigins = new Map<string, { path: string; size: number; modifiedMs: number }>();
const originKey = (name: string, size: number, modified: number) => `${name}\u0000${size}\u0000${modified}`;
export const diskOriginOf = (blob: Blob) =>
    diskOrigins.get(blob) ?? (blob instanceof File ? recentOrigins.get(originKey(blob.name, blob.size, blob.lastModified)) : undefined);
export function rememberOrigin(file: File, origin: { path: string; size: number; modifiedMs: number }): void {
    diskOrigins.set(file, origin);
    recentOrigins.set(originKey(file.name, file.size, file.lastModified), origin);
    if (recentOrigins.size > 200) recentOrigins.delete(recentOrigins.keys().next().value as string);
}
/** Files whose path the window is still being asked for (a drop, a file input: pickedPaths.ts), by name, size and time. */
const pendingOrigins = new Map<string, Promise<unknown>>();
export function expectOrigin(file: File, lookup: Promise<unknown>): void {
    const key = originKey(file.name, file.size, file.lastModified);
    pendingOrigins.set(key, lookup);
    void lookup.finally(() => {
        if (pendingOrigins.get(key) === lookup) pendingOrigins.delete(key);
    });
}
/** diskOriginOf, once the path of a just-dropped or just-chosen file is known (or known to be missing). */
export async function diskOriginSettled(blob: Blob) {
    const pending = blob instanceof File ? pendingOrigins.get(originKey(blob.name, blob.size, blob.lastModified)) : undefined;
    if (pending) await pending.catch(() => {});
    return diskOriginOf(blob);
}

abstract class TauriHandle {
    abstract readonly kind: 'file' | 'directory';
    readonly name: string;
    constructor(readonly path: string) {
        this.name = baseName(path);
    }
    async isSameEntry(other: unknown): Promise<boolean> {
        return other instanceof TauriHandle && other.kind === this.kind && other.path.replace(/\\/g, '/').toLowerCase() === this.path.replace(/\\/g, '/').toLowerCase();
    }
    // The IDE decides what the Studio may touch (fsx.rs); a handle it created is always usable.
    async queryPermission(): Promise<'granted'> {
        return 'granted';
    }
    async requestPermission(): Promise<'granted'> {
        return 'granted';
    }
}

type WriteChunk = BufferSource | Blob | string | { type: 'write'; data: BufferSource | Blob | string; position?: number | null } | { type: 'seek'; position: number } | { type: 'truncate'; size: number };

async function toBytes(data: BufferSource | Blob | string): Promise<Uint8Array> {
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new Uint8Array(data);
}

/** A write in progress. Nothing shows at the target until `close()`; `abort()` leaves the old file alone. */
export class TauriWritable extends WritableStream<WriteChunk> {
    constructor(session: number) {
        let cursor = 0;
        super({
            async write(chunk) {
                if (typeof chunk === 'object' && chunk !== null && !(chunk instanceof Blob) && !ArrayBuffer.isView(chunk) && !(chunk instanceof ArrayBuffer) && 'type' in chunk) {
                    if (chunk.type === 'seek') {
                        cursor = chunk.position;
                        return;
                    }
                    if (chunk.type === 'truncate') {
                        await fsx.writeTruncate(session, chunk.size);
                        cursor = Math.min(cursor, chunk.size);
                        return;
                    }
                    if (chunk.type === 'write') {
                        if (typeof chunk.position === 'number') cursor = chunk.position;
                        chunk = chunk.data;
                    }
                }
                const bytes = await toBytes(chunk as BufferSource | Blob | string);
                for (let offset = 0; offset < bytes.byteLength || offset === 0; offset += WRITE_SLICE) {
                    const slice = bytes.subarray(offset, offset + WRITE_SLICE);
                    if (slice.byteLength === 0) break;
                    await fsx.write(session, cursor, slice);
                    cursor += slice.byteLength;
                }
            },
            close: () => fsx.writeClose(session),
            abort: () => fsx.writeAbort(session),
        });
    }

    /** `FileSystemWritableFileStream.write()`: goes through the stream's queue like a piped chunk. */
    async write(data: WriteChunk): Promise<void> {
        const writer = this.getWriter();
        try {
            await writer.write(data);
        } finally {
            writer.releaseLock();
        }
    }

    seek(position: number): Promise<void> {
        return this.write({ type: 'seek', position });
    }

    truncate(size: number): Promise<void> {
        return this.write({ type: 'truncate', size });
    }
}

export class TauriFileHandle extends TauriHandle {
    readonly kind = 'file' as const;

    async getFile(): Promise<File> {
        const stat = await fsx.stat(this.path);
        if (stat.kind !== 'file') throw new DOMException('That is a folder, not a file.', 'TypeMismatchError');
        const blob = stat.size > BLOB_FROM && stat.size <= MAX_BLOB_BYTES ? await assetBlob(this.path, stat.size) : null;
        if (!blob && stat.size > MAX_GET_FILE_BYTES) {
            throw new DOMException(`${this.name} is larger than ${MAX_GET_FILE_BYTES / 1024 / 1024} MB, which is too large to open in the browser engine. Open it with Python instead.`, 'NotReadableError');
        }
        const bytes = blob && blob.size === stat.size ? blob : stat.size === 0 ? new ArrayBuffer(0) : await fsx.read(this.path);
        const file = new File([bytes], this.name, { lastModified: stat.modifiedMs, type: mimeFor(this.name) });
        rememberOrigin(file, { path: this.path, size: stat.size, modifiedMs: stat.modifiedMs });
        return file;
    }

    async createWritable(options?: { keepExistingData?: boolean }): Promise<TauriWritable> {
        const session = await fsx.writeOpen(this.path, options?.keepExistingData === true);
        return new TauriWritable(session);
    }
}

/**
 * Folders seen to exist a moment ago. The web walks to a file one folder at a time (`dlway/datasets/<name>/v1/images/
 * 000123.png` is five folders), and does so for each of thousands of files in a row; asking Rust about every folder
 * every time made writing a 10,000-picture dataset for a PyTorch run take minutes. A folder removed outside the app in
 * that moment shows up one step later, as the file in it not being found. Any removal through these handles forgets
 * them all.
 */
const KNOWN_FOLDER_MS = 3000;
const knownFolders = new Map<string, number>();
const folderKey = (path: string) => path.replace(/\\/g, '/').toLowerCase();
export function folderKnown(path: string): boolean {
    const seen = knownFolders.get(folderKey(path));
    return seen !== undefined && Date.now() - seen < KNOWN_FOLDER_MS;
}
export function noteFolder(path: string): void {
    if (knownFolders.size > 5000) knownFolders.clear();
    knownFolders.set(folderKey(path), Date.now());
}
export function forgetFolders(): void {
    knownFolders.clear();
}

export class TauriDirectoryHandle extends TauriHandle {
    readonly kind = 'directory' as const;

    async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<TauriDirectoryHandle> {
        checkName(name);
        const path = joinPath(this.path, name);
        if (folderKnown(path)) return new TauriDirectoryHandle(path);
        const stat = await fsx.statOrNull(path);
        if (!stat) {
            if (!options?.create) throw new DOMException(`${name} was not found.`, 'NotFoundError');
            await fsx.mkdir(path);
        } else if (stat.kind !== 'directory') {
            throw new DOMException(`${name} is a file, not a folder.`, 'TypeMismatchError');
        }
        noteFolder(path);
        return new TauriDirectoryHandle(path);
    }

    async getFileHandle(name: string, options?: { create?: boolean }): Promise<TauriFileHandle> {
        checkName(name);
        const path = joinPath(this.path, name);
        const stat = await fsx.statOrNull(path);
        if (!stat) {
            if (!options?.create) throw new DOMException(`${name} was not found.`, 'NotFoundError');
            const session = await fsx.writeOpen(path, false);
            await fsx.writeClose(session);
        } else if (stat.kind !== 'file') {
            throw new DOMException(`${name} is a folder, not a file.`, 'TypeMismatchError');
        }
        return new TauriFileHandle(path);
    }

    async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
        checkName(name);
        forgetFolders();
        await fsx.remove(joinPath(this.path, name), options?.recursive === true);
    }

    /** The names from this folder down to `possibleDescendant`, or null when it is not inside it. */
    async resolve(possibleDescendant: TauriHandle): Promise<string[] | null> {
        const base = this.path.replace(/\\/g, '/').replace(/\/+$/, '');
        const other = possibleDescendant.path.replace(/\\/g, '/');
        if (other.toLowerCase() === base.toLowerCase()) return [];
        if (!other.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
        return other.slice(base.length + 1).split('/');
    }

    private async *list(): AsyncGenerator<[string, TauriFileHandle | TauriDirectoryHandle]> {
        const entries: NativeEntry[] = await fsx.list(this.path);
        for (const entry of entries) {
            const path = joinPath(this.path, entry.name);
            yield [entry.name, entry.kind === 'directory' ? new TauriDirectoryHandle(path) : new TauriFileHandle(path)];
        }
    }

    entries() {
        return this.list();
    }

    async *keys(): AsyncGenerator<string> {
        for await (const [name] of this.list()) yield name;
    }

    async *values(): AsyncGenerator<TauriFileHandle | TauriDirectoryHandle> {
        for await (const [, handle] of this.list()) yield handle;
    }

    [Symbol.asyncIterator]() {
        return this.list();
    }
}

export type TauriHandleAny = TauriFileHandle | TauriDirectoryHandle;
