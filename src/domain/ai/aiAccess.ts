// Which AI the person allows: models on this computer (Ollama and other local servers), cloud models (with their own
// API key), both, or none. A business installation (its enterprise policy has `offline_only`, set by IT) never allows
// cloud models, whatever the person chooses. Pure, so the rules can be tested; storage and enforcement live in
// application/ai/aiAccessService.ts and, for every model request, in Rust (domain/ai/access.rs).

export interface AiAccess {
    /** Models on this computer or the person's own network: Ollama, llama.cpp, the Apple Neural Engine. */
    local: boolean;
    /** Hosted providers reached with the person's API key: Anthropic, OpenAI, Google and the rest. */
    cloud: boolean;
}

export interface EffectiveAiAccess extends AiAccess {
    /** Cloud AI is off because the installation is managed by an organisation; the person cannot turn it on. */
    cloudLocked: boolean;
}

/** Where the choice is kept (localStorage). */
export const AI_ACCESS_KEY = 'dlway.ai.access';
/** The first-run setup's older "no AI" flag, still honoured when nothing newer was saved. */
export const LEGACY_AI_SKIPPED_KEY = 'dlway.ai.skipped';
/** Before anyone chooses, both kinds are allowed (the first-run setup asks straight away). */
export const DEFAULT_AI_ACCESS: AiAccess = { local: true, cloud: true };

/** The saved choice; the legacy "no AI" flag means both off. Anything unreadable falls back to the default. */
export function parseAiAccess(raw: string | null | undefined, legacySkipped?: string | null): AiAccess {
    if (raw) {
        try {
            const v = JSON.parse(raw) as Partial<AiAccess>;
            if (typeof v.local === 'boolean' && typeof v.cloud === 'boolean') return { local: v.local, cloud: v.cloud };
        } catch {
            /* fall through */
        }
    }
    if (legacySkipped === '1') return { local: false, cloud: false };
    return { ...DEFAULT_AI_ACCESS };
}

export function effectiveAiAccess(chosen: AiAccess, managed: { cloudBlocked: boolean }): EffectiveAiAccess {
    return { local: chosen.local, cloud: chosen.cloud && !managed.cloudBlocked, cloudLocked: managed.cloudBlocked };
}

export const aiEnabled = (access: AiAccess): boolean => access.local || access.cloud;

/** Providers that run on this computer (or a server of the person's own) rather than a hosted cloud service. */
const LOCAL_PROVIDERS = new Set(['ollama', 'llama-cpp', 'llamacpp', 'deepseek-ane', 'ane', 'lmstudio', 'vllm', 'localai']);

/** A loopback or private-network address: the person's own machine or network, not a cloud service. */
export function isPrivateAddress(url: string | null | undefined): boolean {
    if (!url) return true; // no address given: the local default (127.0.0.1)
    let host: string;
    try {
        host = new URL(url.includes('://') ? url : `http://${url}`).hostname.toLowerCase();
    } catch {
        return false;
    }
    host = host.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.local') || host === '::1' || host === '0.0.0.0') return true;
    const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** "Ollama|phi4-mini:latest" or a bare model id (an Ollama one) → provider and model. */
export function splitModelTag(tag: string): { provider: string; model: string } {
    const bar = tag.indexOf('|');
    if (bar < 0) return { provider: tag.trim() ? 'ollama' : '', model: tag.trim() };
    return { provider: tag.slice(0, bar).trim().toLowerCase(), model: tag.slice(bar + 1).trim() };
}

/** Whether a provider is local. Ollama counts as local only at a loopback or private address (a hosted Ollama gateway is cloud). */
export function isLocalProvider(provider: string, ollamaUrl?: string | null): boolean {
    const p = provider.trim().toLowerCase();
    if (!LOCAL_PROVIDERS.has(p)) return false;
    return p === 'ollama' ? isPrivateAddress(ollamaUrl) : true;
}

/** Whether a model the person picked may be used under this access. An empty tag is never usable. */
export function modelAllowed(tag: string, access: AiAccess, ollamaUrl?: string | null): boolean {
    const { provider, model } = splitModelTag(tag);
    if (!model) return false;
    return isLocalProvider(provider, ollamaUrl) ? access.local : access.cloud;
}

/** The providers the model picker may list: local ones only when local AI is on, the others only when cloud AI is on. */
export function providerListed(provider: string, access: AiAccess, ollamaUrl?: string | null): boolean {
    return isLocalProvider(provider, ollamaUrl) ? access.local : access.cloud;
}

/** What the chat says when a message cannot go to any model. */
export function blockedMessage(access: EffectiveAiAccess, tag: string, ollamaUrl?: string | null): string | null {
    if (!aiEnabled(access)) {
        return access.cloudLocked
            ? '**AI is turned off.** Turn on AI on this computer in **Settings → AI access** to use the assistant. Cloud AI is turned off by your organization.'
            : '**AI is turned off.** You chose to work without AI. Turn on cloud AI (with your own API key) or AI on this computer in **Settings → AI access** whenever you want it.';
    }
    const { provider, model } = splitModelTag(tag);
    if (!model) return '**No model selected.** Pick a model in the chat panel, or add one in **Settings → AI access**.';
    if (isLocalProvider(provider, ollamaUrl) && !access.local) {
        return '**AI on this computer is turned off.** Pick a cloud model, or turn on local AI in **Settings → AI access**.';
    }
    if (!isLocalProvider(provider, ollamaUrl) && !access.cloud) {
        return access.cloudLocked
            ? '**Cloud AI is turned off by your organization.** Pick a model on this computer instead.'
            : '**Cloud AI is turned off.** Pick a model on this computer, or turn on cloud AI in **Settings → AI access**.';
    }
    return null;
}

/** Kept by the app after it reads the enterprise policy, so code that runs before Rust answers already knows. */
export const AI_POLICY_CACHE_KEY = 'dlway.ai.cloudBlockedByPolicy';

/** The effective access from what is saved in this window's storage. */
export function readEffectiveAiAccess(storage: Pick<Storage, 'getItem'> | null | undefined): EffectiveAiAccess {
    try {
        if (!storage) return effectiveAiAccess(DEFAULT_AI_ACCESS, { cloudBlocked: false });
        return effectiveAiAccess(parseAiAccess(storage.getItem(AI_ACCESS_KEY), storage.getItem(LEGACY_AI_SKIPPED_KEY)), {
            cloudBlocked: storage.getItem(AI_POLICY_CACHE_KEY) === '1',
        });
    } catch {
        return effectiveAiAccess(DEFAULT_AI_ACCESS, { cloudBlocked: false });
    }
}

/** The same, from the browser's localStorage when there is one. */
export function currentAiAccess(): EffectiveAiAccess {
    let storage: Storage | null = null;
    try {
        storage = typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        storage = null;
    }
    return readEffectiveAiAccess(storage);
}

/** Whether inline completion may ask a model: the per-feature Autocomplete model when one is set, else the agent's. */
export function completionAllowed(state: {
    agentModel?: string;
    ollamaUrl?: string;
    modelSelectionOfFeature?: Record<string, { providerName?: string; modelName?: string } | undefined>;
}, access: AiAccess = currentAiAccess()): boolean {
    if (!aiEnabled(access)) return false;
    const feature = state.modelSelectionOfFeature?.['Autocomplete'];
    const tag = feature?.modelName ? `${feature.providerName ?? 'ollama'}|${feature.modelName}` : state.agentModel ?? '';
    return modelAllowed(tag, access, state.ollamaUrl);
}
