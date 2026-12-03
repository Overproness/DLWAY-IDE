// Where the Data Hub keeps dataset blobs. In the browser that is the origin-private file system; on the
// desktop it is `<project>/.dlway/store/`, so a project's data lives in its folder, not in the WebView
// profile. With no folder open it falls back to the origin-private file system.
//
// `lib/dataHub/storage/opfs.ts` calls this in place of `navigator.storage.getDirectory()` (patched in at
// build time by scripts/vite-studio.mjs, which fails the build if the code it patches ever changes).
import { TauriDirectoryHandle, joinPath } from '../../../platform/fs/handles';
import { fsx } from '../../../platform/fs/native';
import { currentFolder } from '../../../host/project';

export async function blobsRoot(fallbackName: string): Promise<FileSystemDirectoryHandle> {
    const folder = currentFolder();
    if (folder) {
        const store = joinPath(folder, '.dlway/store');
        await fsx.allow(folder);
        await fsx.mkdir(store);
        return new TauriDirectoryHandle(store) as unknown as FileSystemDirectoryHandle;
    }
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(fallbackName, { create: true });
}
