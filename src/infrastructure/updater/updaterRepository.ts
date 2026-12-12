// Adapter over the updater and process plugins. Where updates come from and which signature is accepted:
// src-tauri/tauri.conf.json, plugins.updater.
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';

export interface PendingUpdate {
    version: string;
    currentVersion: string;
    /** The release's notes, in Markdown. */
    notes: string;
    date: string | null;
    download(onProgress: (received: number, total: number) => void): Promise<void>;
    install(): Promise<void>;
}

/** The newer version that is published, or null when this one is the latest. */
export async function findUpdate(): Promise<PendingUpdate | null> {
    const update = await check();
    if (!update) return null;
    return {
        version: update.version,
        currentVersion: update.currentVersion,
        notes: update.body ?? '',
        date: update.date ?? null,
        download: (onProgress) => {
            let received = 0;
            let total = 0;
            return update.download((event) => {
                if (event.event === 'Started') total = event.data.contentLength ?? 0;
                else if (event.event === 'Progress') received += event.data.chunkLength;
                else received = total || received;
                onProgress(received, total);
            });
        },
        install: () => update.install(),
    };
}

/** Linux only in practice: on Windows `install()` ends the app and the installer starts the new one. */
export const restartApp = (): Promise<void> => relaunch();
