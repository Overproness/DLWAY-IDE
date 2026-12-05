// Notebook actions in the command palette (docs/native-port/15 item 10, C-12), with VS Code's command ids: they act on
// the notebook in the active tab (its editor listens for NOTEBOOK_COMMAND_EVENT), and "Create: New Jupyter Notebook"
// makes Untitled.ipynb in the open folder.
import { useStore } from '../../store';
import { fileRepository } from '../../infrastructure/editor/TauriFileRepository';
import { parseNotebook, serializeNotebook } from '../../domain/notebook/nbformat';
import { openFile } from '../editor/openFile';

export const NOTEBOOK_COMMAND_EVENT = 'dlway:notebook-command';
export type NotebookAction = 'runAll' | 'interrupt' | 'restart' | 'clearOutputs';

export interface NotebookCommandDetail {
    path: string;
    action: NotebookAction;
}

/** False when the active tab is not a notebook. */
export function notebookCommand(action: NotebookAction): boolean {
    const { tabs, activeTabId } = useStore.getState();
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || tab.type !== 'notebook') return false;
    window.dispatchEvent(new CustomEvent<NotebookCommandDetail>(NOTEBOOK_COMMAND_EVENT, { detail: { path: tab.path, action } }));
    return true;
}

const exists = (path: string) => fileRepository.read(path).then(() => true, () => false);

/** Untitled.ipynb (or Untitled-2.ipynb…) in the open folder, opened in the notebook editor. */
export async function newNotebook(): Promise<string | null> {
    const root = useStore.getState().activeRoot;
    if (!root) return null;
    const base = root.replace(/[\\/]+$/, '');
    let path = `${base}/Untitled.ipynb`;
    for (let n = 2; await exists(path); n++) path = `${base}/Untitled-${n}.ipynb`;
    await fileRepository.write(path, serializeNotebook(parseNotebook('')));
    await openFile(path);
    return path;
}
