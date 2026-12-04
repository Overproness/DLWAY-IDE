import { TauriDirectoryHandle } from './handles';
import { fsx } from './native';
import { pickDirectory, pickOpenFiles, pickSaveFile } from './pickers';

export { TauriDirectoryHandle, TauriFileHandle, joinPath, baseName } from './handles';
export { fsx, toDomException } from './native';

type PickerWindow = Window & {
    showDirectoryPicker?: unknown;
    showOpenFilePicker?: unknown;
    showSaveFilePicker?: unknown;
};

/**
 * Dropped items give no native file handle on the desktop. Asking the browser engine for one shows its own dialog
 * ("can't open this folder because it contains system files") for protected folders, and the handle would be the
 * engine's, not the desktop's. Without it the web reads drops through their entries, which needs neither.
 */
export function ignoreNativeDropHandles(prototype: object | undefined = typeof DataTransferItem === 'undefined' ? undefined : DataTransferItem.prototype): void {
    if (prototype) delete (prototype as { getAsFileSystemHandle?: unknown }).getAsFileSystemHandle;
}

/** Replace the browser's file pickers with ones that work on real folders. Call once, before the Studio loads. */
export function installFileAccess(): void {
    ignoreNativeDropHandles();
    const target = window as PickerWindow;
    target.showDirectoryPicker = () => pickDirectory();
    target.showOpenFilePicker = (options?: Parameters<typeof pickOpenFiles>[0]) => pickOpenFiles(options);
    target.showSaveFilePicker = (options?: Parameters<typeof pickSaveFile>[0]) => pickSaveFile(options);
}

/** A handle for a folder the IDE has open (it is allowed first). */
export async function directoryHandleFor(path: string): Promise<TauriDirectoryHandle> {
    await fsx.allow(path);
    return new TauriDirectoryHandle(path);
}
