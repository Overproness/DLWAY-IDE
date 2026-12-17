// The IDE's AI set-up as the Studio frame asks for it (src/studio/desktop/bridge.ts `IdeAiChoice`;
// docs/native-port/14 step 1). Keys are not part of it: Rust keeps them in the system keychain.
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import type { IdeAiChoice } from '../../studio/desktop/bridge';
import { currentAiAccess, isLocalProvider, type AiAccess } from '../../domain/ai/aiAccess';

/** Settings that are addresses or ids, not keys (Rust: domain/services/ai_keys.rs `is_secret`). */
const NOT_A_KEY = /(_base_url|_url|_voice_id|_model|_region|_project|_endpoint|_version|_mode)$/i;

/** What the Studio may use follows Settings → AI access: with local AI off it is told of no Ollama (and so clears its own
 *  model on this computer); with cloud AI off it is told of no keys. */
export function aiChoiceFrom(state: { agentModel?: string; ollamaUrl?: string; availableModels?: { id: string; provider: string }[] }, saved: Record<string, unknown>, access: AiAccess = currentAiAccess()): IdeAiChoice {
    const models = state.availableModels ?? [];
    // The agent's model is kept as "Provider|model" ("Ollama|qwen3.5:9b"), or as a bare model id (an Ollama one).
    const stored = state.agentModel ?? '';
    const bar = stored.indexOf('|');
    const model = bar >= 0 ? stored.slice(bar + 1).trim() : stored;
    const found = models.find((m) => m.id === model && (bar < 0 || m.provider?.toLowerCase() === stored.slice(0, bar).trim().toLowerCase())) ?? models.find((m) => m.id === model);
    const provider = (bar >= 0 ? stored.slice(0, bar).trim() : (found?.provider ?? (model ? 'ollama' : ''))).toLowerCase();
    const keys = Object.entries(saved).filter(([name, value]) => typeof value === 'string' && value !== '' && !NOT_A_KEY.test(name)).map(([name]) => name);
    const baseUrls = Object.fromEntries(Object.entries(saved).filter(([name, value]) => /_base_url$/i.test(name) && typeof value === 'string' && value !== '')) as Record<string, string>;
    const ollamaUrl = state.ollamaUrl || 'http://localhost:11434';
    const modelOk = model !== '' && (isLocalProvider(provider, ollamaUrl) ? access.local : access.cloud);
    return {
        ollamaUrl: access.local ? ollamaUrl : '',
        model: modelOk ? model : '',
        provider: modelOk ? provider : '',
        ollamaModels: access.local ? models.filter((m) => m.provider?.toLowerCase() === 'ollama').map((m) => m.id) : [],
        keys: access.cloud ? keys : [],
        baseUrls: access.cloud ? baseUrls : {},
    };
}

export async function currentAiChoice(): Promise<IdeAiChoice> {
    const saved = await invoke<Record<string, unknown>>('get_api_keys').catch(() => ({}));
    return aiChoiceFrom(useStore.getState() as never, saved ?? {});
}

/** Calls `changed` (debounced) when the model, the Ollama address, the model list or the saved keys change. */
export function watchAiChoice(changed: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
        clearTimeout(timer);
        timer = setTimeout(changed, 300);
    };
    const pick = (s: ReturnType<typeof useStore.getState>) => {
        const state = s as unknown as { agentModel?: string; ollamaUrl?: string; availableModels?: unknown[] };
        return `${state.agentModel}|${state.ollamaUrl}|${state.availableModels?.length ?? 0}`;
    };
    let last = pick(useStore.getState());
    const stopStore = useStore.subscribe((state) => {
        const next = pick(state);
        if (next !== last) {
            last = next;
            later();
        }
    });
    // Settings → AI access changed (application/ai/aiAccessService.ts AI_ACCESS_EVENT).
    window.addEventListener('dlway:ai-access', later);
    let stopKeys: (() => void) | undefined;
    let stopped = false;
    void import('@tauri-apps/api/event')
        .then(({ listen }) => listen('ai-keys-changed', later))
        .then((stop) => (stopped ? stop() : (stopKeys = stop)))
        .catch(() => {});
    return () => {
        stopped = true;
        clearTimeout(timer);
        stopStore();
        window.removeEventListener('dlway:ai-access', later);
        stopKeys?.();
    };
}
