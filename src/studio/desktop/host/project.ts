// A DLWAY project is the folder open in the IDE (docs/mvs/02-studio-host.md H-14). The Studio keeps the
// project's records in its own database, keyed by project id; its files (dataset blobs, exports, runs, the
// portable project) are written inside the folder through the file access layer.
import { directoryHandleFor, fsx, joinPath } from '../platform/fs';
import { createProjectId, ensureProject, setActiveProjectId } from '@/lib/project-store';
import { publishWorkspace } from '@/lib/workspace-store';
import { loadWebRecords, projectRecords, save as saveRecords } from '../platform/records';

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

const folderListeners = new Set<(root: string | null) => void>();

/** Called after the Studio is bound to another folder (or to none). Returns a function that stops it. */
export function onFolderChange(listener: (root: string | null) => void): () => void {
    folderListeners.add(listener);
    return () => folderListeners.delete(listener);
}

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

/** The project's records are only kept in the folder inside the app (a plain browser has no Rust side). */
const inTheApp = () => typeof window !== 'undefined' && window.parent !== window && !!window.parent.__dlwayTauri;

/** The folder whose records were last brought in line, so switching back and forth does not repeat the work. */
let recordsLoadedFor: string | null = null;

/**
 * Before the Studio reads a project: brings its records in line with what the folder holds (.dlway/project.db).
 * Returns true when the app's working copy changed, so anything already read from it must be read again.
 */
export async function loadProjectRecords(root: string): Promise<boolean> {
    const key = normalise(root).toLowerCase();
    if (!inTheApp() || recordsLoadedFor === key) return false;
    try {
        await fsx.allow(root);
        const records = await projectRecords();
        const { projectId, changed } = await records.prepare(root);
        // A copied or moved folder keeps its project.
        if (projectId) rememberProjectFolder(projectId, root);
        // A folder the Web Studio wrote since this app last saw it (.dlway/records.json).
        const fromWeb = await loadWebRecords(root, projectId);
        if (fromWeb) rememberProjectFolder(fromWeb, root);
        recordsLoadedFor = key;
        return changed || fromWeb !== null;
    } catch (error) {
        console.warn("The project's records could not be read from its folder:", error);
        return false;
    }
}

/** Open (or create) the Studio project for a folder; null closes the project. */
export function bindProject(root: string | null): void {
    const changed = currentRoot !== root;
    currentRoot = root;
    if (changed) for (const listener of [...folderListeners]) listener(root);
    if (!root) {
        recordsLoadedFor = null;
        if (inTheApp()) void projectRecords().then((records) => records.detach());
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
    if (inTheApp())
        void prepareFolder(root, id, name)
            .then(() => projectRecords())
            .then((records) => {
                records.attach(root, id, name);
                saveRecords();
            });
    else void prepareFolder(root, id, name);
}

/** Data, records and this computer's choices stay out of Git; exported bundles (.dlway/bundles) do not. */
const IGNORED = ['store/', 'cache/', 'project.db', 'project.db*', 'records.json', 'records.lock', 'studio-desktop.json'];

async function keepOutOfGit(dlway: string): Promise<void> {
    const file = joinPath(dlway, '.gitignore');
    const existing = (await fsx.statOrNull(file)) ? new TextDecoder().decode(await fsx.read(file)) : '';
    const have = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
    const missing = IGNORED.filter((line) => !have.has(line));
    if (missing.length === 0) return;
    const header = existing ? existing.replace(/\n*$/, '\n') : '# DLWAY keeps dataset copies, records and caches here.\n';
    const handle = await (await directoryHandleFor(dlway)).getFileHandle('.gitignore', { create: true });
    const writable = await handle.createWritable();
    await writable.write(`${header}${missing.join('\n')}\n`);
    await writable.close();
}

/** Let the Studio use the folder, and keep what it stores there out of git. */
async function prepareFolder(root: string, projectId: string, name: string): Promise<void> {
    try {
        await fsx.allow(root);
        const dlway = joinPath(root, '.dlway');
        await fsx.mkdir(dlway);
        await keepOutOfGit(dlway);
        // The folder may have been switched again while this ran.
        if (currentRoot === root) publishWorkspace({ projectId, projectName: name, projectOpened: true, hasDiskAccess: true });
    } catch (error) {
        console.warn('The project folder could not be prepared for the Studio:', error);
    }
}
