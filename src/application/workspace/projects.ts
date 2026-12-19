// Projects (folders) as the person sees them: open one, close it, take it off the recent list, show it in the file manager, or
// move it to the Trash. Used by the project switcher in the title bar and the recent list on the welcome screen.
import { useStore } from '../../store';
import { confirmDialog, showMessage } from '../ui/appDialogs';
import { folderExists, moveFolderToTrash, revealFolder } from '../../infrastructure/workspace/projectFolders';
import { showToast } from '../../components/ToastManager';

const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
const norm = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
const inside = (file: string, folder: string) => norm(file) === norm(folder) || norm(file).startsWith(`${norm(folder)}/`);

/** Opens a project. A folder that is gone is offered for removal from the recent list instead. */
export async function openProject(path: string): Promise<void> {
    const store = useStore.getState();
    if (store.activeRoot && norm(store.activeRoot) === norm(path)) return;
    if (!(await folderExists(path))) {
        const drop = await confirmDialog(`${path}\n\nIt was moved, renamed or deleted. Take it off the recent projects?`, { title: `“${nameOf(path)}” is not there any more`, okLabel: 'Remove from list', cancelLabel: 'Keep' });
        if (drop) store.removeRecentWorkspace(path);
        return;
    }
    if (store.activeRoot && !(await closeProject())) return;
    store.setActiveRoot(path);
    await store.addWorkspaceFolder(path);
}

/** Closes the open project: its editor tabs (after asking about unsaved changes) and the folder. Resolves false when the person
 *  chose to keep it open. */
export async function closeProject(): Promise<boolean> {
    const store = useStore.getState();
    const root = store.activeRoot;
    if (!root) return true;
    const ofProject = store.tabs.filter((tab) => typeof tab.path === 'string' && inside(tab.path, root));
    const unsaved = ofProject.filter((tab) => tab.isModified);
    if (unsaved.length > 0) {
        const names = unsaved.slice(0, 5).map((tab) => tab.filename).join(', ') + (unsaved.length > 5 ? ` and ${unsaved.length - 5} more` : '');
        const go = await confirmDialog(`${names} ${unsaved.length === 1 ? 'has' : 'have'} changes that are not saved. Closing the project discards them.`, {
            title: `Close “${nameOf(root)}” without saving?`,
            okLabel: 'Close without saving',
            kind: 'error',
        });
        if (!go) return false;
    }
    for (const tab of ofProject) useStore.getState().closeTab(tab.id);
    await useStore.getState().removeWorkspaceFolder(root).catch(() => {});
    useStore.getState().closeFolder();
    return true;
}

export function removeFromRecent(path: string): void {
    useStore.getState().removeRecentWorkspace(path);
}

export async function revealProject(path: string): Promise<void> {
    try {
        await revealFolder(path);
    } catch (error) {
        void showMessage(reason(error), { title: 'Could not show the folder', kind: 'warning' });
    }
}

/** Moves a project's folder to the Trash after asking, closing it first when it is the open one. */
export async function deleteProject(path: string): Promise<boolean> {
    const name = nameOf(path);
    const go = await confirmDialog(`${path}\n\nThe whole folder goes to the Trash, with its data, models and runs. You can restore it from there.`, {
        title: `Move “${name}” to the Trash?`,
        okLabel: 'Move to Trash',
        kind: 'error',
    });
    if (!go) return false;
    const store = useStore.getState();
    if (store.activeRoot && norm(store.activeRoot) === norm(path) && !(await closeProject())) return false;
    try {
        await moveFolderToTrash(path);
    } catch (error) {
        void showMessage(reason(error), { title: `“${name}” was not moved`, kind: 'error' });
        return false;
    }
    useStore.getState().removeRecentWorkspace(path);
    showToast(`Moved “${name}” to the Trash.`, 'success');
    return true;
}

/** Which of these folders are still there, for marking missing ones in the recent list. */
export async function missingProjects(paths: string[]): Promise<Set<string>> {
    const answers = await Promise.all(paths.map(async (path) => [path, await folderExists(path)] as const));
    return new Set(answers.filter(([, there]) => !there).map(([path]) => path));
}
