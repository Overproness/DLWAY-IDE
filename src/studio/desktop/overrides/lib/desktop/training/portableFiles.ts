// The pictures and files of a Train's project folder, without passing them through the page (docs/mvs/decisions.md D-33).
//
// A Train of the 10,000-picture MNIST design read every picture into the page, hashed it there (twice), then read every file of the
// folder back to compare it: two minutes before PyTorch started, though nothing had changed. Here Rust hashes the pictures where the
// project's store keeps them (`fsx_probe_images`), the build records them as references instead of bytes, and Rust compares the folder
// and copies what is new (`fsx_sync_files`). The page only writes the few files it made itself (the design, the runner, the index).
//
// The decisions are `lib/portable/write.ts` `writePortableProject`'s: a file the person edited, or one the index never heard of, is
// kept as it is (the Train never asks); a file the exporter wrote is replaced; the index is written last.
import { invoke } from '@tauri-apps/api/core';
import { gcProject, getBlobHandle, putBlob, releaseBlob } from '@/lib/dataHub/storage/opfs';
import { engineFileSource } from '@/lib/dataHub/engine/engineFileSource';
import type { EngineHandle } from '@/lib/dataHub/engine/types';
import { getAll as idbGetAll } from '@/lib/idb/db';
import { openStudioDb } from '@/lib/idb/schema';
import type { KnownImage } from '@/lib/portable/data/exportVersion';
import type { BuiltProject } from '@/lib/portable/export';
import { describeFolderError, writeFileInto, type WrittenFile } from '@/lib/pipelines/portability/projectFolder';
import { projectSchema, type Project } from '@/lib/portable/schema';
import { PortableWriteError, readProjectIndex, type WriteReport } from '@/lib/portable/write';
import { TauriFileHandle } from '../../../../platform/fs/handles';
import { nativeSessionOf } from '../../../../platform/engine/session';

interface ProbedImage {
    size: number;
    sha256: string;
    extension: string | null;
}

interface SyncOutcome {
    status: 'new' | 'same' | 'ours' | 'edited' | 'foreign';
    copied: number;
}

/** Pictures asked about in one call to Rust (the paths cross as JSON). */
const PROBE_CHUNK = 2000;
/** Stores looked up at the same time: each is a record in IndexedDB and a stat of the file. */
const LOOKUPS = 48;

async function inBatches<T>(items: readonly T[], size: number, each: (item: T) => Promise<void>): Promise<void> {
    for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(each));
}

interface StoredRow {
    hash: string;
    opfsKey: string;
    legacy?: boolean;
}

/** The store's rows of one project, by content hash (the same rows `getBlobHandle` reads one at a time). */
async function blobRows(projectId: string): Promise<Map<string, StoredRow>> {
    const db = await openStudioDb();
    const all = await idbGetAll<StoredRow & { projectId: string }>(db, 'blobs', IDBKeyRange.bound([projectId, ''], [projectId, '\uffff']));
    return new Map(all.map((row) => [row.hash, row]));
}

/** The folder of the project's stored files, learned from one of them (null when none can be found). */
async function blobsFolder(projectId: string, refs: readonly string[], rows: ReadonlyMap<string, StoredRow>): Promise<string | null> {
    for (const ref of refs) {
        const row = rows.get(ref);
        if (!row || row.legacy) continue;
        const handle = await getBlobHandle(projectId, ref).catch(() => null);
        if (handle instanceof TauriFileHandle) return handle.path.replace(/[\\/][^\\/]*$/, '');
    }
    return null;
}

/**
 * The pictures of a dataset where the project's store keeps them. `knownImages` is the hook `buildPortableProject` takes: it answers for every picture it finds in the store, and
 * leaves the rest to be read the web's way (which says what is wrong with a picture that is not there). `sources` says which file in the store holds each answered picture.
 */
export function pictureStore(projectId: string): { knownImages: (refs: string[]) => Promise<ReadonlyMap<string, KnownImage>>; sources: Map<string, string> } {
    const sources = new Map<string, string>();
    const knownImages = async (refs: string[]): Promise<ReadonlyMap<string, KnownImage>> => {
        const where: [string, string][] = [];
        // One read of the project's rows in the store's index, and one handle to learn the folder the files sit in: a handle for each picture was a stat each (10,000 calls, 13 s).
        const rows = await blobRows(projectId);
        const folder = await blobsFolder(projectId, refs, rows);
        const rest: string[] = [];
        for (const ref of refs) {
            const row = rows.get(ref);
            if (folder && row && !row.legacy) where.push([ref, `${folder}/${row.opfsKey}`]);
            else rest.push(ref);
        }
        await inBatches(rest, LOOKUPS, async (ref) => {
            const handle = await getBlobHandle(projectId, ref).catch(() => null);
            if (handle instanceof TauriFileHandle) where.push([ref, handle.path]);
        });
        const found = new Map<string, KnownImage>();
        for (let i = 0; i < where.length; i += PROBE_CHUNK) {
            const chunk = where.slice(i, i + PROBE_CHUNK);
            const facts = await invoke<(ProbedImage | null)[]>('fsx_probe_images', { paths: chunk.map(([, path]) => path) });
            chunk.forEach(([ref, path], at) => {
                const fact = facts[at];
                if (!fact) return;
                found.set(ref, { sha256: fact.sha256, size: fact.size, extension: fact.extension });
                sources.set(ref, path);
            });
        }
        return found;
    };
    return { knownImages, sources };
}

/**
 * `WholeTable.keep` (lib/portable/data/exportFromEngine.ts): a data file the native engine wrote goes into the project's store by a copy Rust makes while it hashes it, and from there into the
 * folder the way a picture does, so a table of any size is written without its bytes passing through the page. The store's own hash is not the file's SHA-256 (it is a Merkle hash for
 * a large file), so Rust hashes the stored file once more, as it does a picture. Null for an engine that is not the native one (the page then reads the file, and the export's ceiling holds).
 * The store's copy is only the way into the folder: `staged` collects its hash, and `releaseStaged` lets it go once the folder has the file.
 */
export function keepEngineFile(projectId: string, engine: EngineHandle, sources: Map<string, string>, staged: string[] = []): (name: string) => Promise<{ sha256: string; size: number; mediaRef: string } | null> {
    return async (name) => {
        if (nativeSessionOf(engine) === null) return null;
        const stored = await putBlob(projectId, engineFileSource(engine, name));
        staged.push(stored.hash);
        const handle = await getBlobHandle(projectId, stored.hash);
        if (!(handle instanceof TauriFileHandle)) return null;
        const [fact] = await invoke<(ProbedImage | null)[]>('fsx_probe_images', { paths: [handle.path] });
        if (!fact) return null;
        sources.set(fact.sha256, handle.path);
        return { sha256: fact.sha256, size: fact.size, mediaRef: fact.sha256 };
    };
}

/**
 * The store's copy of a data file `keepEngineFile` staged is let go (and collected) once the project folder has the file: a table of gigabytes would be kept twice otherwise, and a
 * changed table again at every Train. Pictures are not staged: they are the dataset itself, and stay.
 */
export async function releaseStaged(projectId: string, staged: string[]): Promise<void> {
    const hashes = staged.splice(0);
    if (hashes.length === 0) return;
    for (const hash of hashes) await releaseBlob(projectId, hash).catch(() => undefined);
    await gcProject(projectId).catch(() => undefined);
}

const split = (path: string): [string[], string] => {
    const parts = path.split('/');
    return [parts.slice(0, -1), parts[parts.length - 1]];
};

/**
 * `writePortableProject` for a build that has references: Rust works out what each file needs and copies the pictures; the page writes the rest, and the index last. Conflicts are kept, as
 * `writePortableProject(…, {})` keeps them. Throws what `writePortableProject` throws.
 */
export async function writeProjectNatively(rootPath: string, root: FileSystemDirectoryHandle, built: BuiltProject, previous: Project | null, sources: ReadonlyMap<string, string>): Promise<WriteReport> {
    const current = await readProjectIndex(root);
    if ((current?.revision ?? 0) !== (previous?.revision ?? 0)) {
        throw new PortableWriteError('INDEX_STALE', "Another app has written this project's dlway.json since it was read (the DLWAY Desktop, say). Open the project again and export again, so nothing it wrote is lost.");
    }
    const hashOf = (path: string): string => (built.project.files[path] ?? '').replace(/^sha256:/, '');
    const made = built.files.filter((file) => file.path !== 'dlway.json');
    const entries = [
        ...made.map((file) => ({ path: file.path, sha256: hashOf(file.path), size: file.bytes.byteLength, from: null as string | null })),
        ...built.references.map((file) => {
            const from = sources.get(file.mediaRef);
            if (!from) throw new Error(`${file.path}: the picture ${file.mediaRef} was not found in this project's storage.`);
            return { path: file.path, sha256: file.sha256, size: file.size, from };
        }),
    ];
    let outcomes: SyncOutcome[];
    try {
        outcomes = await invoke<SyncOutcome[]>('fsx_sync_files', { root: rootPath, entries, recorded: previous?.files ?? {} });
    } catch (error) {
        throw new PortableWriteError('WRITE_FAILED', String(error).replace(/^[A-Za-z]+Error\|/, ''));
    }
    const report: WriteReport = { written: [], unchanged: [], kept: [], keptBoth: [], bytes: 0 };
    const index = { ...built.project.files };
    const bytesOf = new Map(made.map((file) => [file.path, file.bytes]));
    for (let i = 0; i < entries.length; i++) {
        const { path, from } = entries[i];
        const { status, copied } = outcomes[i];
        if (status === 'same') {
            report.unchanged.push(path);
        } else if (status === 'edited' || status === 'foreign') {
            report.kept.push(path);
            // The index goes on saying what the exporter last wrote (or nothing), so the file on disk still reads as edited.
            if (previous?.files[path] !== undefined) index[path] = previous.files[path];
            else delete index[path];
        } else if (from) {
            const written: WrittenFile = { path, bytes: copied, replaced: status === 'ours', renamed: false };
            report.written.push(written);
            report.bytes += copied;
        } else {
            const [segments, name] = split(path);
            try {
                const result = await writeFileInto(root, segments, name, bytesOf.get(path)!, 'replace');
                report.written.push(result);
                report.bytes += result.bytes;
            } catch (error) {
                throw new PortableWriteError('WRITE_FAILED', `${path} was not written: ${describeFolderError(error)}${report.written.length ? ` (${report.written.length} file(s) had been written before it.)` : ''}`, report.written);
            }
        }
    }
    // The index last, as the files it now records really are.
    const project = projectSchema.parse({ ...built.project, files: index });
    const bytes = new TextEncoder().encode(JSON.stringify(project, null, 2) + '\n');
    try {
        const result = await writeFileInto(root, [], 'dlway.json', bytes, 'replace');
        report.written.push(result);
        report.bytes += result.bytes;
    } catch (error) {
        throw new PortableWriteError('WRITE_FAILED', `dlway.json was not written: ${describeFolderError(error)}`, report.written);
    }
    return report;
}
