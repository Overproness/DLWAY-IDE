// Tells the Studio's workers where the open project keeps its stored files (src/public/studio-tfjs-worker.js): the
// store folder and the asset protocol's base, on a BroadcastChannel, whenever a worker asks. A worker cannot ask
// Tauri itself, and the web's workers read the origin-private file system, which the desktop does not use for a
// project's data (overrides/lib/desktop/storageRoot.ts).
import { convertFileSrc } from '@tauri-apps/api/core';
import { joinPath } from '../platform/fs/handles';
import { currentFolder } from './project';

export const STORE_CHANNEL = 'dlway-studio-store';

export interface StoreAnswer {
    kind: 'store';
    /** `<project>/.dlway/store`, or null with no project open. */
    store: string | null;
    /** The asset protocol's address for a path: this, then the path with encodeURIComponent. */
    assetBase: string;
}

export function storeAnswer(folder: string | null): StoreAnswer {
    return { kind: 'store', store: folder ? joinPath(folder, '.dlway/store') : null, assetBase: convertFileSrc('') };
}

/** Answers the workers' questions. Returns the function that stops it. */
export function answerWorkersAboutTheStore(): () => void {
    if (typeof BroadcastChannel === 'undefined') return () => {};
    const channel = new BroadcastChannel(STORE_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
        if ((event.data as { kind?: string } | null)?.kind === 'ask') channel.postMessage(storeAnswer(currentFolder()));
    };
    return () => channel.close();
}
