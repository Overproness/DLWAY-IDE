import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';

const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md'];
const LOG_FILE = 'MEMORY.md';
/** MEMORY.md only grows, so just its most recent part goes into the system prompt. */
const MAX_LOG_CHARS = 8000;

/** Read the workspace's memory files into the store, where the system prompt picks them up. */
export async function loadProjectMemory(root: string): Promise<void> {
    const read = await Promise.all(
        MEMORY_FILES.map(async (name) => {
            const raw = await invoke<string>('read_file', { path: `${root}/${name}` }).catch(() => '');
            const content = String(raw || '').trim();
            return { name, content: name === LOG_FILE ? content.slice(-MAX_LOG_CHARS) : content };
        }),
    );
    const found = read.filter((f) => f.content);
    useStore.getState().setProjectMemory(
        found.map((f) => `## ${f.name}\n\n${f.content}`).join('\n\n'),
        found.map((f) => f.name),
    );
}

let pending: Promise<unknown> = Promise.resolve();

/** Append an entry to the workspace's MEMORY.md. Writes are queued so none overwrites another. */
export function appendProjectMemory(root: string, entry: string): Promise<void> {
    const write = pending.then(() => append(root, entry));
    pending = write.catch(() => { });
    return write;
}

async function append(root: string, entry: string): Promise<void> {
    // Never write into src-tauri: Tauri's dev watcher restarts the app when a file there changes.
    const folder = root.replace(/[\\/]+$/, '').replace(/[\\/]src-tauri$/, '');
    const path = `${folder}/${LOG_FILE}`;
    // Treat the log as empty only when it is really absent. If it exists and cannot be
    // read, the read throws and nothing is written over it.
    const files = await invoke<{ name: string }[]>('list_directory', { path: folder });
    const exists = files.some((f) => f.name.toLowerCase() === LOG_FILE.toLowerCase());
    const current = exists ? String(await invoke<string>('read_file', { path })).trimEnd() : '';
    await invoke('write_file', { path, content: `${current ? `${current}\n\n` : ''}${entry}\n` });
}
