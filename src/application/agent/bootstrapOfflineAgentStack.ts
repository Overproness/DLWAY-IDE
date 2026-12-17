import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import { applyLocalOllamaAgentDefaults } from '../../lib/localOllamaAgentDefaults';
import { currentAiAccess } from '../../domain/ai/aiAccess';

const MIGRATION_KEY = 'ide.offline-agent-boot-v1';

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

/** One-time defaults for local inference and hardware acceleration. */
export function applyOfflineAgentDefaults(): void {
    if (typeof localStorage === 'undefined') return;
    if (localStorage.getItem(MIGRATION_KEY)) return;

    const cloudOnboarded = localStorage.getItem('COMMUNITYAI.cloudOnboarded') === '1';
    if (!cloudOnboarded && localStorage.getItem('ollamaServerMode') !== 'cloud') {
        localStorage.setItem('ollamaServerMode', 'local');
        localStorage.setItem('inferenceBackend', 'ollama');
    }

    localStorage.setItem('indexing.enabled', '1');
    localStorage.setItem('ollamaConnectionMode', 'proxy');

    if (!localStorage.getItem('agent.mode')) {
        localStorage.setItem('agent.mode', 'Agent');
    }
    localStorage.setItem('agent.plannerEnabled', '0');

    localStorage.setItem(MIGRATION_KEY, '1');
}

/**
 * Boot local agent stack: ANE, workspace index, offline model pick.
 */
function syncStoreFromOfflineDefaults(): void {
    const store = useStore.getState();
    try {
        const mode = localStorage.getItem('ollamaServerMode') as 'local' | 'cloud' | 'remote' | null;
        if (mode && store.ollamaServerMode !== mode) {
            store.setOllamaServerMode?.(mode);
        }
        const agentMode = localStorage.getItem('agent.mode');
        if (agentMode && store.agentMode !== agentMode) {
            store.setAgentMode?.(agentMode);
        }
    } catch { /* */ }
}

export async function bootstrapOfflineAgentStack(opts?: { heavy?: boolean }): Promise<void> {
    applyOfflineAgentDefaults();
    syncStoreFromOfflineDefaults();

    const store = useStore.getState();

    if (store.ollamaServerMode === 'local') {
        applyLocalOllamaAgentDefaults(store);
    }

    const mode = (() => {
        try { return localStorage.getItem('agent.mode') || store.agentMode; } catch { return store.agentMode; }
    })();
    if (['Bug' + 'Bounty', 'Bug ' + 'Bounty', 'Red' + 'Team', 'Red ' + 'Team'].includes(mode)) {
        try { localStorage.setItem('agent.mode', 'Agent'); } catch { /* */ }
        store.setAgentMode?.('Agent');
    }

    if (!opts?.heavy) return;

    // No Ollama probe and no model pick when the person turned AI on this computer off.
    const localAllowed = currentAiAccess().local;
    if (localAllowed && store.ollamaServerMode === 'local') {
        void store.syncOllamaEndpoint?.();
    }

    if (isMac) {
        try {
            await invoke('ane_init_inference', {});
        } catch { /* lazy ANE */ }
    }

    const indexingOn = (() => {
        try { return localStorage.getItem('indexing.enabled') !== '0'; } catch { return true; }
    })();
    if (indexingOn && store.activeRoot) {
        // Potato mode: the explicit full-repo index walk stays user-initiated
        // (Indexing panel / vector search) instead of running on every boot.
        const { isLiteMode } = await import('../../lib/systemProfile');
        if (!(await isLiteMode())) {
            void invoke('trigger_workspace_index').catch(() => {});
        }
    }

    const currentModel = (store.agentModel || '').trim();
    if (localAllowed && !currentModel && store.inferenceBackend === 'ollama' && store.ollamaServerMode === 'local') {
        try {
            const best = await invoke<string>('detect_best_model');
            if (best) {
                const tag = `Ollama|${best}`;
                store.setAgentModel?.(tag);
                try { localStorage.setItem('agentModel', tag); } catch { /* */ }
            }
        } catch { /* Ollama offline */ }
    }
}


