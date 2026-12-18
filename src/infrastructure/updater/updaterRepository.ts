// Adapter over the updater and process plugins. Where updates come from and which signature is accepted:
// src-tauri/tauri.conf.json, plugins.updater.
import { invoke } from '@tauri-apps/api/core';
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

const RELEASES = 'https://github.com/Overproness/DLWAY-IDE/releases';

/** How this copy was installed (src-tauri application/commands/system.rs): "deb", "rpm", "appimage", "nsis", "app", or
 *  "unknown" for a package the app cannot update itself, such as the Arch package, which pacman updates. */
async function installedBundleType(): Promise<string> {
    try {
        return await invoke<string>('installed_bundle_type');
    } catch {
        return 'unknown';
    }
}

/** Why this copy cannot install an update itself, with what to do instead; empty when it can. */
export function manualUpdateReason(bundleType: string, version: string, platform: string): string {
    if (bundleType !== 'unknown' || !/linux/i.test(platform)) return '';
    return (
        `This copy of DLWAY was installed by your system's package manager, which also updates it. ` +
        `On Arch Linux: download dlway-${version}-1-x86_64.pkg.tar.zst from ${RELEASES}/tag/v${version} and run ` +
        `"sudo pacman -U dlway-${version}-1-x86_64.pkg.tar.zst".`
    );
}

/** The newer version that is published, or null when this one is the latest. */
export async function findUpdate(): Promise<PendingUpdate | null> {
    const update = await check();
    if (!update) return null;
    const manual = manualUpdateReason(await installedBundleType(), update.version, navigator.userAgent);
    if (manual) {
        // The updater would fetch a package this install cannot use (it falls back to the AppImage).
        return {
            version: update.version,
            currentVersion: update.currentVersion,
            notes: update.body ?? '',
            date: update.date ?? null,
            download: async () => {
                throw new Error(manual);
            },
            install: async () => {
                throw new Error(manual);
            },
        };
    }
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
