// A DLWAY project is the folder open in the IDE (docs/mvs/02-studio-host.md H-14). The Studio keeps the
// project's records in its own database, keyed by project id; its files (dataset blobs, exports, runs, the
// portable project) are written inside the folder through the file access layer.
import { directoryHandleFor, fsx, joinPath } from '../platform/fs';
import { createProjectId, ensureProject, setActiveProjectId } from '@/lib/project-store';
import { publishWorkspace } from '@/lib/workspace-store';

const FOLDERS_KEY = 'dlway.desktop.folders';

interface FolderEntry {
    id: string;
    path: string;
}

type FolderTable = Record<string, FolderEntry>;

function readFolders(): FolderTable {
    try {
        const raw = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? '{}') as Record<string, string | FolderEntry>;
        // Older builds stored just the id, keyed by the lower-cased path.
        return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, typeof value === 'string' ? { id: value, path: key } : value]));
    } catch {
        return {};
    }
}

const normalise = (root: string) => root.replace(/\\/g, '/').replace(/\/+$/, '');
export const folderName = (root: string) => normalise(root).split('/').pop() || 'project';

let currentRoot: string | null = null;

/** The folder the Studio is bound to, or null when none is open. */
export const currentFolder = () => currentRoot;

/** The folder a project id belongs to. */
export function folderForProject(projectId: string): string | null {
    return Object.values(readFolders()).find((entry) => entry.id === projectId)?.path ?? null;
}

/** Remember a folder the person chose for a project (the web's "connect folder" flow). */
export function rememberProjectFolder(projectId: string, path: string): void {
    const folders = readFolders();
    folders[normalise(path).toLowerCase()] = { id: projectId, path };
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders));
}

/** Open (or create) the Studio project for a folder; null closes the project. */
export function bindProject(root: string | null): void {
    currentRoot = root;
    if (!root) {
        setActiveProjectId(null);
        publishWorkspace({ projectId: null, projectName: 'No project', projectOpened: false, hasDiskAccess: false });
        return;
    }
    const folders = readFolders();
    const key = normalise(root).toLowerCase();
    const name = folderName(root);
    const id = folders[key]?.id ?? createProjectId(name);
    if (!folders[key] || folders[key].path !== root) rememberProjectFolder(id, root);
    ensureProject(id, name);
    setActiveProjectId(id);
    publishWorkspace({ projectId: id, projectName: name, projectOpened: true, hasDiskAccess: false });
    void prepareFolder(root, id, name);
}

/** Let the Studio use the folder, and keep what it stores there out of git. */
async function prepareFolder(root: string, projectId: string, name: string): Promise<void> {
    try {
        await fsx.allow(root);
        const dlway = joinPath(root, '.dlway');
        await fsx.mkdir(dlway);
        if (!(await fsx.statOrNull(joinPath(dlway, '.gitignore')))) {
            const handle = await (await directoryHandleFor(dlway)).getFileHandle('.gitignore', { create: true });
            const writable = await handle.createWritable();
            await writable.write('# DLWAY keeps dataset copies and caches here; they can be rebuilt.\nstore/\ncache/\n');
            await writable.close();
        }
        // The folder may have been switched again while this ran.
        if (currentRoot === root) publishWorkspace({ projectId, projectName: name, projectOpened: true, hasDiskAccess: true });
    } catch (error) {
        console.warn('The project folder could not be prepared for the Studio:', error);
    }
}
