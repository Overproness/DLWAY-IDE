import { invoke } from '../../tauri_bridge';
import { normalizeOllamaUrl } from '../../store/utils';
import { COMMUNITYAI_CLOUD_OLLAMA_URL } from '../../store/inferenceSlice';

const PROBE_TIMEOUT_MS = 8000;

/** True when requests go to the hosted Ollama gateway, not a server the user runs. */
export function isManagedCloudOllama(url: string, mode?: string): boolean {
    return mode === 'cloud' || url.replace(/\/+$/, '') === COMMUNITYAI_CLOUD_OLLAMA_URL;
}

/**
 * Ask an Ollama server for its model list. Goes through Rust to avoid CORS.
 * Leaves the backend pointed at `url`.
 */
export async function probeOllamaEndpoint(url: string): Promise<{ ok: boolean; error: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await invoke('set_ollama_url', { url: normalizeOllamaUrl(url) });
        await Promise.race([
            invoke('ollama_native_get', { path: '/api/tags' }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('timed out after 8s')), PROBE_TIMEOUT_MS);
            }),
        ]);
        return { ok: true, error: '' };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    } finally {
        clearTimeout(timer);
    }
}
