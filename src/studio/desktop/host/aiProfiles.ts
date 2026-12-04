// The Studio's AI connections, made from the IDE's AI set-up (docs/native-port/14 step 1). The web has a settings
// screen for them; the desktop does not include it, so the IDE's choice (Settings → Models & API Keys, and the model
// the agent uses) becomes the Studio's: one connection for Ollama on this computer and one per provider with a saved
// key, the one the IDE's agent uses active. Pure, so it can be tested without the Studio.
import type { IdeAiChoice } from '../bridge';

/** The shape of a connection in the Studio's settings (vendor lib/ai/settings.ts, profileSchema). */
export interface StudioProfile {
    id: string;
    name: string;
    provider: 'anthropic' | 'anthropic-compatible' | 'openai' | 'gemini' | 'deepseek' | 'openai-compatible';
    endpoint: string;
    model: string;
    credentialRef: string;
    rememberKey: boolean;
    testedAt: number | null;
    imageInput?: { ok: boolean; at: number; model: string; endpoint: string; message?: string };
}

export interface StudioAiSettings {
    version: 2;
    profiles: StudioProfile[];
    activeProfileId: string;
    preferences: Record<string, unknown>;
    research: { inheritCopilot: true; maxRequests: number; maxTokens: number; shareImages: boolean };
}

/** The connection for Ollama. Its credential is a fixed word Ollama ignores (see overrides/lib/ai/credentials.ts). */
export const LOCAL_CREDENTIAL = 'ide.local';
const OLLAMA_ID = 'ide-ollama';

/** IDE key name → the Studio provider that speaks to it, and where. */
const CLOUD: Record<string, { provider: StudioProfile['provider']; label: string; endpoint: string; baseUrlKey?: string }> = {
    anthropic: { provider: 'anthropic', label: 'Anthropic', endpoint: 'https://api.anthropic.com', baseUrlKey: 'anthropic_base_url' },
    openai: { provider: 'openai', label: 'OpenAI', endpoint: 'https://api.openai.com/v1', baseUrlKey: 'openai_base_url' },
    google: { provider: 'gemini', label: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta', baseUrlKey: 'google_base_url' },
    deepseek: { provider: 'deepseek', label: 'DeepSeek', endpoint: 'https://api.deepseek.com' },
    groq: { provider: 'openai-compatible', label: 'Groq', endpoint: 'https://api.groq.com/openai/v1' },
    openrouter: { provider: 'openai-compatible', label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1' },
    mistral: { provider: 'openai-compatible', label: 'Mistral', endpoint: 'https://api.mistral.ai/v1' },
    xai: { provider: 'openai-compatible', label: 'xAI', endpoint: 'https://api.x.ai/v1' },
};

/** The IDE says "gemini" or "google" for the same provider. */
const keyNameOf = (provider: string) => (provider === 'gemini' ? 'google' : provider);

/** `http://localhost:11434/`, `…/v1` or `…/api` → the OpenAI-style address Ollama answers on. */
export function ollamaEndpoint(url: string): string {
    const base = (url.trim() || 'http://localhost:11434').replace(/\/+$/, '').replace(/\/(v1|api)$/, '');
    return `${base}/v1`;
}

/** Keeps what the Studio learned about a connection (tested, reads images) while it stays the same. */
function keepFacts(next: StudioProfile, previous: StudioProfile | undefined): StudioProfile {
    if (!previous || previous.provider !== next.provider || previous.endpoint !== next.endpoint || previous.model !== next.model) return next;
    return { ...next, testedAt: previous.testedAt, ...(previous.imageInput ? { imageInput: previous.imageInput } : {}) };
}

export function studioSettingsFrom(choice: IdeAiChoice, current: StudioAiSettings | null): StudioAiSettings {
    const previous = new Map((current?.profiles ?? []).map((p) => [p.id, p]));
    const profiles: StudioProfile[] = [];
    const ollamaModel = choice.provider === 'ollama' ? choice.model : (choice.ollamaModels[0] ?? '');
    profiles.push(
        keepFacts(
            { id: OLLAMA_ID, name: 'Ollama (this computer)', provider: 'openai-compatible', endpoint: ollamaEndpoint(choice.ollamaUrl), model: ollamaModel, credentialRef: LOCAL_CREDENTIAL, rememberKey: true, testedAt: null },
            previous.get(OLLAMA_ID),
        ),
    );
    for (const key of choice.keys) {
        const cloud = CLOUD[key];
        if (!cloud) continue;
        const id = `ide-${key}`;
        const endpoint = (cloud.baseUrlKey && choice.baseUrls[cloud.baseUrlKey]?.trim().replace(/\/+$/, '')) || cloud.endpoint;
        const model = keyNameOf(choice.provider) === key ? choice.model : (previous.get(id)?.model ?? '');
        profiles.push(keepFacts({ id, name: `${cloud.label} (DLWAY settings)`, provider: cloud.provider, endpoint, model, credentialRef: `ide.${key}`, rememberKey: true, testedAt: null }, previous.get(id)));
    }
    // Connections made in the Studio itself (none on the desktop today) are kept when they are usable.
    for (const profile of current?.profiles ?? []) if (!profile.id.startsWith('ide-') && profile.model) profiles.push(profile);
    const wanted = choice.provider && choice.provider !== 'ollama' ? `ide-${keyNameOf(choice.provider)}` : OLLAMA_ID;
    const activeProfileId = profiles.some((p) => p.id === wanted) ? wanted : OLLAMA_ID;
    return {
        version: 2,
        profiles,
        activeProfileId,
        preferences: current?.preferences ?? {},
        research: current?.research ?? { inheritCopilot: true, maxRequests: 60, maxTokens: 250000, shareImages: false },
    };
}
