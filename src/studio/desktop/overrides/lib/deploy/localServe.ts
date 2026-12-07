// Desktop override of the web's lib/deploy/localServe.ts (same exports): the ONNX file a PyTorch run wrote into the project's folder, served on 127.0.0.1 by the
// native ONNX Runtime server (src-tauri/src/domain/infer/serve.rs; GET / describes the model, POST /predict scores rows). Only this computer can reach it.
import { invoke } from '@tauri-apps/api/core';
import { currentFolder } from '../../../host/project';

export interface LocalServer {
    id: string;
    url: string;
}

interface Served {
    id: string;
    url: string;
}

/** True when a project folder is open: the run's file is in it. */
export function canServeLocally(): boolean {
    return currentFolder() !== null;
}

export async function serveProjectFile(path: string): Promise<LocalServer> {
    const root = currentFolder();
    if (!root) throw new Error('Open the project folder to serve its model.');
    const separator = root.includes('\\') ? '\\' : '/';
    const model = `${root.replace(/[\\/]+$/, '')}${separator}${path.split('/').join(separator)}`;
    try {
        const served = await invoke<Served>('serve_onnx_start', { model, port: null, device: null });
        return { id: served.id, url: served.url };
    } catch (error) {
        throw new Error(typeof error === 'string' ? error : error instanceof Error ? error.message : 'The model could not be served.');
    }
}

export async function stopServing(id: string): Promise<void> {
    await invoke<boolean>('serve_onnx_stop', { id });
}
