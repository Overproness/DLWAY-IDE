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

/** Replace the browser's file pickers with ones that work on real folders. Call once, before the Studio loads. */
export function installFileAccess(): void {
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
