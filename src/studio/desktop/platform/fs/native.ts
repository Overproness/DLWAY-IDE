// The Rust file commands (`fsx_*`, src-tauri/src/domain/studio/fsx.rs) as functions. Rust errors are
// "<DOMException name>|<sentence>"; they come out here as that DOMException, which is what the web's disk
// code already catches (NotFoundError, TypeMismatchError, ...).
import { invoke } from '@tauri-apps/api/core';

export interface NativeStat {
    kind: 'file' | 'directory';
    size: number;
    modifiedMs: number;
}

export interface NativeEntry {
    name: string;
    kind: 'file' | 'directory';
}

export function toDomException(error: unknown): DOMException {
    const text = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
    const match = /^([A-Za-z]+Error)\|([\s\S]*)$/.exec(text);
    return match ? new DOMException(match[2], match[1]) : new DOMException(text, 'UnknownError');
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    try {
        return await invoke<T>(command, args);
    } catch (error) {
        throw toDomException(error);
    }
}

export const isNotFound = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError';

export const fsx = {
    allow: (root: string) => call<void>('fsx_allow', { root }),
    allowFile: (path: string) => call<void>('fsx_allow_file', { path }),
    stat: (path: string) => call<NativeStat>('fsx_stat', { path }),
    /** The stat, or null when nothing is there. */
    statOrNull: async (path: string): Promise<NativeStat | null> => {
        try {
            return await call<NativeStat>('fsx_stat', { path });
        } catch (error) {
            if (isNotFound(error)) return null;
            throw error;
        }
    },
    list: (path: string) => call<NativeEntry[]>('fsx_list', { path }),
    read: (path: string, offset?: number, length?: number) => call<ArrayBuffer>('fsx_read', { path, offset, length }),
    mkdir: (path: string) => call<void>('fsx_mkdir', { path }),
    remove: (path: string, recursive: boolean) => call<void>('fsx_remove', { path, recursive }),
    writeOpen: (path: string, keepExisting: boolean) => call<number>('fsx_write_open', { path, keepExisting }),
    write: async (session: number, position: number, bytes: Uint8Array) => {
        try {
            await invoke('fsx_write', bytes, { headers: { 'x-session': String(session), 'x-position': String(position) } });
        } catch (error) {
            throw toDomException(error);
        }
    },
    writeTruncate: (session: number, size: number) => call<void>('fsx_write_truncate', { session, size }),
    writeClose: (session: number) => call<void>('fsx_write_close', { session }),
    writeAbort: (session: number) => call<void>('fsx_write_abort', { session }),
    diskFree: (path: string) => call<number>('fsx_disk_free', { path }),
};
