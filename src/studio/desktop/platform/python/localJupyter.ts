// "This computer" (docs/native-port/06): the Studio's Jupyter client, which the web points at a Kaggle, Colab or
// own Jupyter server, is connected to a local server Rust runs for the project's Python. It connects by itself when
// the folder is trusted and has a Python environment, and steps aside when the person connects another server.
import { useRemoteRuntimeStore } from '@/lib/runtime/remoteRuntimeStore';
import { pyenv } from '../../../../infrastructure/pyenv/api';

interface Local {
    url: string;
    name: string;
    root: string;
}

let local: Local | null = null;
let running: Promise<void> = Promise.resolve();

/** The local server, when the Studio is connected to it (for its label). */
export const localRuntime = (): Readonly<Local> | null => local;

const ours = (baseUrl: string | undefined) => !!local && !!baseUrl && baseUrl.replace(/\/$/, '') === local.url.replace(/\/$/, '');

async function sync(root: string | null): Promise<void> {
    const store = useRemoteRuntimeStore.getState();
    if (!store.hydrated) await store.hydrate().catch(() => {});
    const connected = useRemoteRuntimeStore.getState().config?.baseUrl;
    if (!root) {
        if (ours(connected)) useRemoteRuntimeStore.getState().disconnect();
        local = null;
        await pyenv.jupyterStop().catch(() => {});
        return;
    }
    // A server the person chose themselves stays.
    if (connected && !ours(connected)) return;
    let info;
    try {
        info = await pyenv.jupyterStart(root);
    } catch {
        // No Python set up, or the folder is not trusted: nothing to connect. The Studio's own messages say so.
        if (ours(connected)) useRemoteRuntimeStore.getState().disconnect();
        local = null;
        return;
    }
    const current = useRemoteRuntimeStore.getState();
    if (local && local.url === info.url && local.root === root && current.status === 'ready' && ours(current.config?.baseUrl)) return;
    local = { url: info.url, name: info.displayName, root };
    await current.connect(info.url, { token: info.token, transport: 'direct', syncProject: false }).catch((error: unknown) => {
        console.warn('[studio] could not connect to Python on this computer', error);
    });
}

/** Brings the connection in line with the project (call on open, on a folder switch, when Python or trust changes). */
export function connectThisComputer(root: string | null): Promise<void> {
    running = running.then(() => sync(root)).catch((error) => console.warn('[studio] this computer', error));
    return running;
}
