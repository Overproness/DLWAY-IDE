// Pyright follows the project's environment (docs/native-port/15 item 3, docs/mvs/04-ide-core.md C-13): Rust starts
// the Python language server with the environment first on PATH; when the environment changes, the server is stopped
// and started again for the open Python file, so imports installed there resolve.
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import { ensureLanguageServerForFile } from '../lsp/bootstrapLanguageServer';
import { usePythonStore } from './pythonStore';

let installed = false;

export function lspFollowsPythonEnvironment(): void {
    if (installed) return;
    installed = true;
    let python = usePythonStore.getState().current?.python ?? null;
    usePythonStore.subscribe((state) => {
        const next = state.current?.python ?? null;
        if (next === python) return;
        const had = python;
        python = next;
        if (had === null && next === null) return;
        void restartPythonLanguageServer(false);
    });
}

/**
 * Stops the Python language servers and starts one again for the open Python file ("Python: Restart Language
 * Server"). After a change of environment only a server that was running is started again.
 */
export async function restartPythonLanguageServer(always = true): Promise<boolean> {
    const stopped = await invoke<string[]>('lsp_restart_python').catch(() => []);
    if (!always && stopped.length === 0) return false;
    const { tabs, activeTabId, activeRoot } = useStore.getState();
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || !activeRoot || !/\.py$/i.test(tab.path)) return stopped.length > 0;
    await ensureLanguageServerForFile({ root: activeRoot, path: tab.path, languageId: 'python', version: 1, text: tab.content });
    return true;
}
