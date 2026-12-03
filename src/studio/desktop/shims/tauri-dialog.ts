// `@tauri-apps/plugin-dialog` inside the Studio frame: the dialogs are opened by the IDE window's bridge.
import * as real from '../../../../node_modules/@tauri-apps/plugin-dialog/dist-js/index.js';
import { ipc } from '../../../infrastructure/tauri/ipc';

function dialogs() {
    try {
        const top = window.parent !== window ? window.parent.__dlwayTauri : undefined;
        if (top) return top.dialog;
    } catch {
        // see ipc()
    }
    return { open: real.open as unknown as (o?: Record<string, unknown>) => Promise<string | string[] | null>, save: real.save as unknown as (o?: Record<string, unknown>) => Promise<string | null> };
}

void ipc;
export const open = ((options?: Record<string, unknown>) => dialogs().open(options)) as typeof real.open;
export const save = ((options?: Record<string, unknown>) => dialogs().save(options)) as typeof real.save;
