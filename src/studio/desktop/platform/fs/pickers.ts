// `showDirectoryPicker`, `showOpenFilePicker` and `showSaveFilePicker` on the operating system's dialogs.
// The folder or file the person picks is added to what the Rust side lets the Studio touch.
import { open, save } from '@tauri-apps/plugin-dialog';
import { TauriDirectoryHandle, TauriFileHandle } from './handles';
import { fsx } from './native';

interface PickerType {
    description?: string;
    accept?: Record<string, string[]>;
}

interface PickerOptions {
    types?: PickerType[];
    excludeAcceptAllOption?: boolean;
    multiple?: boolean;
    suggestedName?: string;
    startIn?: unknown;
}

const abort = () => new DOMException('The user aborted a request.', 'AbortError');

function filters(types?: PickerType[]) {
    return (types ?? [])
        .map((type) => ({
            name: type.description || 'Files',
            extensions: Object.values(type.accept ?? {})
                .flat()
                .map((extension) => extension.replace(/^\./, ''))
                .filter(Boolean),
        }))
        .filter((filter) => filter.extensions.length > 0);
}

export async function pickDirectory(): Promise<TauriDirectoryHandle> {
    const picked = await open({ directory: true, multiple: false, title: 'Choose a folder' });
    if (typeof picked !== 'string') throw abort();
    await fsx.allow(picked);
    return new TauriDirectoryHandle(picked);
}

export async function pickOpenFiles(options?: PickerOptions): Promise<TauriFileHandle[]> {
    const picked = await open({ directory: false, multiple: options?.multiple === true, filters: filters(options?.types) });
    const paths = picked === null || picked === undefined ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) throw abort();
    for (const path of paths) await fsx.allowFile(path);
    return paths.map((path) => new TauriFileHandle(path));
}

export async function pickSaveFile(options?: PickerOptions): Promise<TauriFileHandle> {
    const picked = await save({ defaultPath: options?.suggestedName, filters: filters(options?.types) });
    if (typeof picked !== 'string') throw abort();
    await fsx.allowFile(picked);
    return new TauriFileHandle(picked);
}
