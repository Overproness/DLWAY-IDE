// Keeps the person's AI choice (local, cloud, both or none) and makes the app follow it: the chosen model, the model
// list, the Studio's model on this computer, and Rust, which checks every model request (domain/ai/access.rs). A
// business installation's enterprise policy (`offline_only`, set by IT) turns cloud AI off for good.
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import {
    AI_ACCESS_KEY,
    AI_POLICY_CACHE_KEY,
    LEGACY_AI_SKIPPED_KEY,
    blockedMessage,
    currentAiAccess,
    modelAllowed,
    type AiAccess,
    type EffectiveAiAccess,
} from '../../domain/ai/aiAccess';

/** Dispatched on window whenever the access changes. */
export const AI_ACCESS_EVENT = 'dlway:ai-access';
/** Asks the app to show the AI access dialog (a message was sent while AI is off). */
export const AI_ACCESS_PROMPT_EVENT = 'dlway:ai-access-prompt';

/** The Studio's own "model on this computer" (lib/ai/offline.ts in the web), cleared when local AI is off. */
const STUDIO_LOCAL_MODEL_KEYS = ['dlway:ai-local-model', 'dlway:ai-local-model-name'];

export function getAiAccess(): EffectiveAiAccess {
    return currentAiAccess();
}

function write(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        /* storage unavailable: the choice holds for this session through Rust and the store */
    }
}

/** Tells Rust, which refuses any model request the access does not allow. */
async function syncToRust(access: EffectiveAiAccess): Promise<void> {
    await invoke('set_ai_access', { local: access.local, cloud: access.cloud }).catch(() => {});
}

/** Clears whatever the access no longer allows: the agent's model, the Studio's local model. */
export function enforceAiAccess(access: EffectiveAiAccess = getAiAccess()): void {
    const st = useStore.getState() as unknown as { agentModel?: string; ollamaUrl?: string; setAgentModel?: (m: string) => void };
    if (st.agentModel && !modelAllowed(st.agentModel, access, st.ollamaUrl)) {
        st.setAgentModel?.('');
        write('agentModel', '');
    }
    if (!access.local) for (const key of STUDIO_LOCAL_MODEL_KEYS) write(key, null);
}

/** Reads the enterprise policy (business installations) and caches whether it blocks cloud AI. */
export async function loadManagedPolicy(): Promise<boolean> {
    try {
        const policy = await invoke<{ offline_only?: boolean }>('enterprise_get_policy');
        const blocked = !!policy?.offline_only;
        write(AI_POLICY_CACHE_KEY, blocked ? '1' : null);
        return blocked;
    } catch {
        return getAiAccess().cloudLocked;
    }
}

/** At start-up, before any model is picked or any server is asked for its models. */
export async function initAiAccess(): Promise<EffectiveAiAccess> {
    await loadManagedPolicy();
    const access = getAiAccess();
    await syncToRust(access);
    enforceAiAccess(access);
    window.dispatchEvent(new CustomEvent(AI_ACCESS_EVENT, { detail: access }));
    return access;
}

/** The person's choice. Cloud AI stays off on a business installation whatever is passed. */
export async function setAiAccess(next: AiAccess): Promise<EffectiveAiAccess> {
    write(AI_ACCESS_KEY, JSON.stringify({ local: next.local, cloud: next.cloud }));
    // The first-run setup's older flag follows, so its screen shows the same choice.
    write(LEGACY_AI_SKIPPED_KEY, next.local || next.cloud ? null : '1');
    const access = getAiAccess();
    await syncToRust(access);
    enforceAiAccess(access);
    const st = useStore.getState() as unknown as { refreshAvailableModels?: (p?: string) => Promise<void> };
    void st.refreshAvailableModels?.();
    window.dispatchEvent(new CustomEvent(AI_ACCESS_EVENT, { detail: access }));
    return access;
}

/** Why a message cannot be sent now (null when it can), and asks the app to show the choices. */
export function aiSendBlocked(): string | null {
    const st = useStore.getState() as unknown as { agentModel?: string; ollamaUrl?: string };
    const message = blockedMessage(getAiAccess(), st.agentModel ?? '', st.ollamaUrl);
    if (message) window.dispatchEvent(new Event(AI_ACCESS_PROMPT_EVENT));
    return message;
}

export function openAiAccessPrompt(): void {
    window.dispatchEvent(new Event(AI_ACCESS_PROMPT_EVENT));
}
