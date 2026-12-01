/**
 * Tauri adapter for the chat panel (src/components/copilot).
 *
 * Components never call `invoke` directly (scripts/check-architecture.mjs);
 * every backend touch the panel needs goes through here.
 */
import { invoke } from '../../tauri_bridge';
import { agBrainSaveMedia } from '../antigravity/antigravityClient';

export interface ProcessedAttachment {
    name: string;
    path: string;
    gist?: string;
    thumbnail?: string;
    data?: string;
}

export interface MemorySlot {
    id: string;
    category: string;
    content: string;
    tags?: string[];
    metadata?: unknown;
    timestamp: number;
}

type Unlisten = () => void;

/** Subscribe to a backend event. Resolves to an unsubscribe function. */
export async function onBackendEvent<T = any>(event: string, handler: (payload: T) => void): Promise<Unlisten> {
    try {
        const { listen } = await import('@tauri-apps/api/event');
        return await listen<T>(event, (e) => handler(e.payload));
    } catch {
        return () => { /* not running under Tauri */ };
    }
}

export async function emitBackendEvent(event: string, payload: unknown): Promise<void> {
    try {
        const { emit } = await import('@tauri-apps/api/event');
        await emit(event, payload);
    } catch { /* not running under Tauri */ }
}

/** Native file picker → files summarized ("neural gist") by the given embedding model. */
export async function pickAndProcessAttachments(embeddingModel: string): Promise<ProcessedAttachment[]> {
    const results = await invoke<ProcessedAttachment[]>('select_and_process_attachment', { model: embeddingModel });
    return Array.isArray(results) ? results : [];
}

export async function listMemorySlots(): Promise<MemorySlot[]> {
    const slots = await invoke<MemorySlot[]>('get_all_memory_slots');
    return Array.isArray(slots) ? slots : [];
}

/** Write a chat code block to disk, snapshotting the workspace first (best-effort). */
export async function applyCodeToFile(path: string, content: string): Promise<void> {
    await invoke('git_auto_checkpoint', { description: `apply chat block → ${path}` }).catch(() => null);
    await invoke('write_file_content', { path, content });
}

export async function setBackendYoloMode(enabled: boolean): Promise<void> {
    await invoke('set_yolo_mode', { enabled }).catch(() => { /* backend optional in web dev */ });
}

/** Plan-mode gate: the agent waits on AWAITING_APPROVAL until resumed or stopped. */
export async function approvePendingPlan(): Promise<void> {
    await invoke('resume_ai_agent');
}

export async function rejectPendingPlan(): Promise<void> {
    await invoke('stop_ai_agent');
}

/** Save a PNG (base64, no data: prefix) as an Antigravity brain artifact; returns its path. */
export async function saveScreenCapture(root: string, cascadeId: string, pngBase64: string): Promise<string> {
    return agBrainSaveMedia(root, cascadeId, pngBase64, 'Screen capture');
}

export async function startWebuiLogin(providerAccount: string): Promise<void> {
    await invoke('start_webui_login', { request: { provider: providerAccount } });
}

export async function toggleWebuiWindow(sessionId: string): Promise<void> {
    await invoke('toggle_webui_window_visibility', { sessionId });
}
