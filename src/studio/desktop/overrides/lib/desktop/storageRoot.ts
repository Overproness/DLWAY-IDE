// Where the Data Hub keeps dataset blobs. In the browser that is the origin-private file system; on the
// desktop it is `<project>/.dlway/store/`, so a project's data lives in its folder, not in the WebView
// profile. With no folder open it falls back to the origin-private file system.
//
// `lib/dataHub/storage/opfs.ts` calls this in place of `navigator.storage.getDirectory()` (patched in at
// build time by scripts/vite-studio.mjs, which fails the build if the code it patches ever changes).
import { invoke } from '@tauri-apps/api/core';
import { TauriDirectoryHandle, diskOriginSettled, folderKnown, joinPath, noteFolder } from '../../../platform/fs/handles';
import { fsx } from '../../../platform/fs/native';
import { currentFolder } from '../../../host/project';
import { nativeSessionOf } from '../../../platform/engine/session';

/** Folders already allowed in fsx this session (an allowed folder stays allowed). */
const allowed = new Set<string>();

export async function blobsRoot(fallbackName: string): Promise<FileSystemDirectoryHandle> {
    const folder = currentFolder();
    if (folder) {
        const store = joinPath(folder, '.dlway/store');
        // Called for every stored file the Studio reads or writes: thousands in a row for a dataset of pictures.
        if (!allowed.has(folder)) {
            await fsx.allow(folder);
            allowed.add(folder);
        }
        if (!folderKnown(store)) {
            await fsx.mkdir(store);
            noteFolder(store);
        }
        return new TauriDirectoryHandle(store) as unknown as FileSystemDirectoryHandle;
    }
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(fallbackName, { create: true });
}

/**
 * A file read from disk goes into the store by a copy Rust makes while hashing it (docs/native-port/03 steps 2 and
 * 9): its bytes never stream through the page. `lib/dataHub/storage/opfs.ts` putBlob calls this first (a build
 * patch); null means "not a file on disk": the web's own streaming write runs.
 */
export async function copyFromDisk(source: unknown, blobsDir: FileSystemDirectoryHandle, key: string): Promise<{ hash: string; size: number } | null> {
    const held = (source as { engineFile?: { engine: unknown; name: string } } | null)?.engineFile;
    if (held) return copyFromEngine(held, blobsDir, key);
    if (!(source instanceof Blob)) return null;
    const origin = await diskOriginSettled(source);
    if (!origin || origin.size !== source.size || !(blobsDir instanceof TauriDirectoryHandle)) return null;
    try {
        // Only while the file on disk is still what the page was handed.
        const now = await fsx.stat(origin.path);
        if (now.size !== origin.size || now.modifiedMs !== origin.modifiedMs) return null;
        const [hash, size] = await invoke<[string, number]>('fsx_copy_hashed', { from: origin.path, to: joinPath(blobsDir.path, key) });
        return { hash, size };
    } catch (error) {
        console.warn('[studio] the file could not be copied by Rust; the page copies it', error);
        return null;
    }
}

/**
 * A file the native data engine wrote (a `COPY (...) TO` result, lib/dataHub/engine/engineFileSource.ts) goes into the store by a copy Rust makes while hashing it
 * (`engine_store_file`), so the rows' bytes do not come to the page and back (docs/native-port/19, "The saved file"). Null for an engine that is not the native one
 * (the website's, or the fallback after a query it could not run): the page then reads the file from it and writes it, as it always did.
 */
export async function copyFromEngine(held: { engine: unknown; name: string }, blobsDir: FileSystemDirectoryHandle, key: string): Promise<{ hash: string; size: number } | null> {
    if (nativeSessionOf(held.engine) === null || !(blobsDir instanceof TauriDirectoryHandle)) return null;
    try {
        const [hash, size] = await invoke<[string, number]>('engine_store_file', { name: held.name, to: joinPath(blobsDir.path, key) });
        return { hash, size };
    } catch (error) {
        console.warn('[studio] the engine\'s file could not be copied by Rust; the page copies it', error);
        return null;
    }
}
