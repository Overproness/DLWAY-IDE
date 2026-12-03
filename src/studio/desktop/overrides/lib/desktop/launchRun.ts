// "Train on GPU" / "Open in DLWAY Desktop" inside DLWAY Desktop: there is no other app to hand the project to.
// The project folder is already the open folder; the IDE's Portable Projects panel takes the link, checks the
// project's Python, offers to install what is missing, and starts the run (src-tauri portable_* commands).
//
// `lib/portable/desktop.ts` calls this from `launchDesktop` (patched in at build time by scripts/vite-studio.mjs).
import { invoke } from '@tauri-apps/api/core';
import { currentFolder } from '../../../host/project';

export async function launchOnThisComputer(url: string): Promise<'answered' | 'no-answer'> {
    const root = currentFolder();
    if (!root) return 'no-answer';
    try {
        // Registers the folder under its dlway.json id, so the panel finds it without asking.
        await invoke('portable_open', { path: root });
        await invoke('portable_deliver_link', { url });
        return 'answered';
    } catch (error) {
        console.warn('The project could not be opened in the Portable Projects panel:', error);
        return 'no-answer';
    }
}
