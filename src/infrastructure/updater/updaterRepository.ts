// Adapter over the updater, process and dialog plugins. Where updates come from and which signature is accepted:
// src-tauri/tauri.conf.json, plugins.updater.
//
// The dialogs use the plugin's own functions: in this app `window.confirm` is replaced by the dialog plugin and returns
// a promise, so it cannot be used as a yes/no answer without awaiting it.
import { ask, message } from '@tauri-apps/plugin-dialog';
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';

export interface PendingUpdate {
    version: string;
    currentVersion: string;
    download(): Promise<void>;
    install(): Promise<void>;
}

const TITLE = 'DLWAY Update';

/** The newer version that is published, or null when this one is the latest. */
export const findUpdate = (): Promise<PendingUpdate | null> => check();

/** Linux only in practice: on Windows `install()` ends the app and the installer starts the new one. */
export const restartApp = (): Promise<void> => relaunch();

export const askUser = (question: string, yes: string): Promise<boolean> => ask(question, { title: TITLE, okLabel: yes, cancelLabel: 'Later' });

export const tellUser = async (text: string, kind: 'info' | 'error' = 'info'): Promise<void> => {
    await message(text, { title: TITLE, kind });
};
