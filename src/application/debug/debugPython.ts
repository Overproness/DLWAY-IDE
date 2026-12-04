// F5 on a Python file (docs/native-port/15 item 4, docs/mvs/04-ide-core.md C-3): debugpy, in the project's
// environment, through the IDE's debug adapter channel. Rust starts `python -m debugpy.adapter` and sends initialize
// and launch; when the adapter says `initialized`, bootstrapDebugRuntime sends the breakpoints and configurationDone.
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import { saveActiveFile } from '../editor/saveFile';
import { usePythonStore } from '../python/pythonStore';
import { openPythonView } from '../python/runFile';
import { expectConfigurationOnInitialized } from './bootstrapDebugRuntime';
import { confirmed } from '../../infrastructure/tauri/confirm';

export async function debugActivePythonFile(): Promise<void> {
    const store = useStore.getState();
    const tab = store.tabs.find((t) => t.id === store.activeTabId);
    const root = store.activeRoot;
    if (!tab || (tab.type && tab.type !== 'file') || !/\.py$/i.test(tab.path) || !root) {
        window.alert('Open a Python (.py) file in a project folder to debug it.');
        return;
    }
    const python = usePythonStore.getState().current;
    if (!python) {
        usePythonStore.getState().requestPython();
        openPythonView();
        return;
    }
    if (tab.isModified) await saveActiveFile();
    store.setActiveSidebarView?.('run-view');
    useStore.getState().setActivePanelTab('DEBUG CONSOLE');
    try {
        expectConfigurationOnInitialized();
        await invoke('debug_start_python', { root, program: tab.path, args: [], cwd: root });
        useStore.getState().setDebugging(true, `Python: ${tab.filename}`);
    } catch (error) {
        const text = String(error);
        if (text.startsWith('debugpy|')) {
            const managed = python.managed;
            const ask = managed
                ? `debugpy is not installed in ${python.name || python.python}. Install it now (about 5 MB)?`
                : `debugpy is not installed in ${python.python}. This environment is not one DLWAY made: install debugpy into it (about 5 MB)?`;
            if (await confirmed(ask)) {
                if (!(await usePythonStore.getState().install(['debugpy']))) return;
                expectConfigurationOnInitialized();
                await invoke('debug_start_python', { root, program: tab.path, args: [], cwd: root });
                useStore.getState().setDebugging(true, `Python: ${tab.filename}`);
            }
            return;
        }
        useStore.getState().addDebugOutput?.(`Could not start debugging: ${text}`);
        window.alert(`Could not start debugging: ${text}`);
    }
}
