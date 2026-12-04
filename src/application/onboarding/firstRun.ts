// One first-run setup (docs/native-port/15 item 8, docs/mvs/04-ide-core.md C-7): look and keys, AI, Python, Git,
// then a way to start. Every step can be skipped, "no AI" is a real choice, and the palette runs it again.
// It replaces the two older wizards (Ollama models, agent persona); the Ollama one still opens from the AI step
// to download a model.

export const FIRST_RUN_EVENT = 'dlway:first-run';
export const OLLAMA_SETUP_EVENT = 'dlway:ollama-setup';
export const OLLAMA_SETUP_CLOSED_EVENT = 'dlway:ollama-setup-closed';

export const FIRST_RUN_KEY = 'dlway.firstRun.done';
/** The person chose to work without AI: nothing asks them for a model. */
export const AI_SKIPPED_KEY = 'dlway.ai.skipped';
/** Set by the two older wizards; someone who went through both has seen the setup already. */
const LEGACY_KEYS = ['ollamaWizard.completed', 'agent.setup.done'];

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** True on the first start (and never in a window whose storage cannot be read). */
export function shouldShowFirstRun(store: Storage | null = storage()): boolean {
    if (!store) return false;
    if (store.getItem(FIRST_RUN_KEY) === '1') return false;
    if (LEGACY_KEYS.every((key) => store.getItem(key) === '1')) {
        store.setItem(FIRST_RUN_KEY, '1');
        return false;
    }
    return true;
}

export function markFirstRunDone(store: Storage | null = storage()): void {
    // The older wizards' keys too, so that neither of them comes back on its own.
    for (const key of [FIRST_RUN_KEY, ...LEGACY_KEYS]) store?.setItem(key, '1');
}

export function setAiSkipped(skipped: boolean, store: Storage | null = storage()): void {
    if (skipped) store?.setItem(AI_SKIPPED_KEY, '1');
    else store?.removeItem(AI_SKIPPED_KEY);
}

export function aiSkipped(store: Storage | null = storage()): boolean {
    return store?.getItem(AI_SKIPPED_KEY) === '1';
}

export function openFirstRun(): void {
    window.dispatchEvent(new Event(FIRST_RUN_EVENT));
}

export function openOllamaSetup(): void {
    window.dispatchEvent(new Event(OLLAMA_SETUP_EVENT));
}

/** The cloud providers offered in the setup (the rest are in Settings → AI Models), with the key's keychain name. */
export const CLOUD_PROVIDERS: readonly { id: string; label: string; keyName: string; keyUrl: string }[] = [
    { id: 'anthropic', label: 'Anthropic (Claude)', keyName: 'anthropic', keyUrl: 'https://console.anthropic.com/settings/keys' },
    { id: 'openAI', label: 'OpenAI', keyName: 'openai', keyUrl: 'https://platform.openai.com/api-keys' },
    { id: 'gemini', label: 'Google Gemini', keyName: 'google', keyUrl: 'https://aistudio.google.com/app/apikey' },
    { id: 'openRouter', label: 'OpenRouter', keyName: 'openrouter', keyUrl: 'https://openrouter.ai/keys' },
    { id: 'groq', label: 'Groq', keyName: 'groq', keyUrl: 'https://console.groq.com/keys' },
    { id: 'deepseek', label: 'DeepSeek', keyName: 'deepseek', keyUrl: 'https://platform.deepseek.com/api_keys' },
    { id: 'mistral', label: 'Mistral', keyName: 'mistral', keyUrl: 'https://console.mistral.ai/api-keys/' },
];
