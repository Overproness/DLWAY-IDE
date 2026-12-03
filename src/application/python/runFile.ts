// "Python: Run Python File" and the way into the Python view.
//
// The file runs in a terminal group of its own that was started after the project's environment was chosen,
// so `python` in it is the project's Python (the Rust side puts the environment first on PATH when it starts
// a terminal in the project). A group started for an older choice is replaced.
import { useStore } from '../../store';
import { saveActiveFile } from '../editor/saveFile';
import { getTerminalManager } from '../terminal/getTerminalManager';
import { usePythonStore } from './pythonStore';

const GROUP_NAME = 'Python';
let group: { id: string; python: string } | null = null;

export function openPythonView(): void {
    const store = useStore.getState();
    if (store.layoutMode !== 'editor') store.setLayoutMode('editor');
    store.openPython();
}

function quote(path: string): string {
    return `"${path.replace(/"/g, '')}"`;
}

export async function runActivePythonFile(): Promise<void> {
    const store = useStore.getState();
    const tab = store.tabs.find((t) => t.id === store.activeTabId);
    if (!tab || (tab.type && tab.type !== 'file') || !/\.py$/i.test(tab.path)) {
        window.alert('Open a Python (.py) file to run it.');
        return;
    }
    const python = usePythonStore.getState().current;
    if (!python) {
        usePythonStore.getState().requestPython();
        openPythonView();
        return;
    }
    if (tab.isModified) await saveActiveFile();

    const manager = await getTerminalManager();
    const existing = group && useStore.getState().terminalGroups.find((g) => g.id === group?.id);
    if (existing && group?.python === python.python) {
        useStore.setState({ activeTerminalGroupId: existing.id, activePanelTab: 'TERMINAL', isBottomPanelOpen: true });
    } else {
        if (existing) await useStore.getState().closeTerminalGroup(existing.id);
        const id = await useStore.getState().addTerminalGroup();
        useStore.setState((s) => ({ terminalGroups: s.terminalGroups.map((g) => (g.id === id ? { ...g, name: GROUP_NAME } : g)) }));
        group = { id, python: python.python };
    }
    manager.runInActive(`python ${quote(tab.path)}`);
}
