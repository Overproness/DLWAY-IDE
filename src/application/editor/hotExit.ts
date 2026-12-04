// Nothing typed is lost (docs/native-port/15 item 6, docs/mvs/04-ide-core.md C-10): while a file or notebook tab has
// unsaved changes its text is kept in <DLWAY home>/backups (Rust), removed once it is saved or closed; after a crash
// the next start offers to bring the text back. Window errors are written to the log file too.
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { backupClear, backupList, backupRemove, backupWrite, logWrite } from '../../infrastructure/editor/diagnosticsRepository';
import { fileRepository } from '../../infrastructure/editor/TauriFileRepository';
import { detectLanguage } from './openFile';
import { confirmed } from '../../infrastructure/tauri/confirm';

const DELAY_MS = 1500;
const backedUp = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let installed = false;

const keeps = (tab: EditorTab) => (!tab.type || tab.type === 'file' || tab.type === 'notebook') && !!tab.path && !tab.path.includes('://');

export function installHotExit(): void {
    if (installed) return;
    installed = true;
    useStore.subscribe((state, previous) => {
        if (state.tabs === previous.tabs) return;
        const modified = new Map(state.tabs.filter((t) => keeps(t) && t.isModified).map((t) => [t.path, t.content]));
        for (const [path, content] of modified) {
            if (backedUp.get(path) === content) continue;
            clearTimeout(timers.get(path));
            timers.set(
                path,
                setTimeout(() => {
                    timers.delete(path);
                    backedUp.set(path, content);
                    void backupWrite(path, content).catch(() => {});
                }, DELAY_MS),
            );
        }
        for (const path of [...backedUp.keys(), ...timers.keys()]) {
            if (modified.has(path)) continue;
            clearTimeout(timers.get(path));
            timers.delete(path);
            if (backedUp.delete(path)) void backupRemove(path).catch(() => {});
        }
    });

    window.addEventListener('error', (event) => {
        void logWrite('error', `${event.message} at ${event.filename}:${event.lineno}`).catch(() => {});
    });
    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason instanceof Error ? `${event.reason.message}\n${event.reason.stack ?? ''}` : String(event.reason);
        void logWrite('error', `Unhandled promise rejection: ${reason}`).catch(() => {});
    });
}

/** At start: unsaved text from a session that did not end normally is offered back. */
export async function offerRecovery(): Promise<void> {
    const backups = await backupList().catch(() => []);
    if (backups.length === 0) return;
    const names = backups.map((b) => b.path.replace(/\\/g, '/').split('/').pop()).join(', ');
    const restore = await confirmed(`DLWAY closed before ${backups.length === 1 ? 'a file was' : `${backups.length} files were`} saved: ${names}.\n\nOpen ${backups.length === 1 ? 'it' : 'them'} with the unsaved changes? (Cancel discards them.)`);
    if (!restore) {
        await backupClear().catch(() => {});
        return;
    }
    for (const backup of backups) {
        const onDisk = await fileRepository.read(backup.path).catch(() => null);
        if (onDisk === backup.content) {
            void backupRemove(backup.path);
            continue;
        }
        const filename = backup.path.replace(/\\/g, '/').split('/').pop() ?? backup.path;
        const id = `tab-${Date.now()}-${Math.random()}`;
        const notebook = /\.ipynb$/i.test(filename);
        const tab: EditorTab = { id, filename, path: backup.path, content: backup.content, isModified: true, language: notebook ? 'json' : detectLanguage(filename), ...(notebook ? { type: 'notebook' as const } : {}) };
        useStore.setState((state) => ({ tabs: [...state.tabs.filter((t) => t.path !== backup.path), tab], activeTabId: id }));
        backedUp.set(backup.path, backup.content);
    }
}
