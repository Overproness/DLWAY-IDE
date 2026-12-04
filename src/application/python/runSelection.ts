// "Python: Run Selection/Line in Python Terminal" (Shift+Enter in a Python file; docs/native-port/15 item 2,
// docs/mvs/04-ide-core.md C-4): the selection, or the line under the cursor, runs in a Python REPL in a terminal of
// its own, started in the project's environment, so variables persist between runs as in VS Code.
import { useStore } from '../../store';
import { getTerminalManager } from '../terminal/getTerminalManager';
import { openPythonView } from './runFile';
import { usePythonStore } from './pythonStore';

const GROUP_NAME = 'Python REPL';
let repl: { id: string; python: string } | null = null;

/** The text the REPL is sent: one line as it is; several lines as one `exec` of the decoded block (a REPL reads a
 * blank line inside a function as its end, and indentation as an error). */
export function replInput(code: string): string {
    const text = code.replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (!text.includes('\n')) return text.trim();
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    return `exec(compile(__import__('base64').b64decode('${encoded}').decode('utf-8'), '<selection>', 'exec'))`;
}

export async function runPythonSelection(code: string): Promise<void> {
    if (!code.trim()) return;
    const python = usePythonStore.getState().current;
    if (!python) {
        usePythonStore.getState().requestPython();
        openPythonView();
        return;
    }
    const manager = await getTerminalManager();
    const existing = repl && useStore.getState().terminalGroups.find((g) => g.id === repl?.id);
    if (existing && repl?.python === python.python) {
        useStore.setState({ activeTerminalGroupId: existing.id, activePanelTab: 'TERMINAL', isBottomPanelOpen: true });
    } else {
        if (existing) await useStore.getState().closeTerminalGroup(existing.id);
        const id = await useStore.getState().addTerminalGroup();
        useStore.setState((s) => ({ terminalGroups: s.terminalGroups.map((g) => (g.id === id ? { ...g, name: GROUP_NAME } : g)), isBottomPanelOpen: true, activePanelTab: 'TERMINAL' }));
        repl = { id, python: python.python };
        // The terminal starts with the project's environment first on PATH (trusted folders only).
        manager.runInActive('python -q');
        await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    manager.runInActive(replInput(code));
}
