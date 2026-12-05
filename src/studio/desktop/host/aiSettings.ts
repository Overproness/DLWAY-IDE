// Keeps the Studio's AI connections in line with the IDE's AI set-up (docs/native-port/14 step 1); see aiProfiles.ts.
import { readProviderSettings, writeProviderSettings, type AISettingsV2 } from '@/lib/ai/settings';
import { getLocalModelName, getLocalModelOrigin, loopbackOrigin, setLocalModelName, setLocalModelOrigin } from '@/lib/ai/offline';
import { loadStoredCredentials } from '../overrides/lib/ai/credentials';
import { hostIde } from '../bridge';
import { studioSettingsFrom, type StudioAiSettings } from './aiProfiles';

let running: Promise<void> = Promise.resolve();

/** Reads the IDE's choice and writes the Studio's connections from it. Calls queue, so two never interleave. */
export function syncAiFromIde(): Promise<void> {
    running = running.then(async () => {
        const ide = hostIde();
        if (!ide?.aiChoice) return;
        try {
            const choice = await ide.aiChoice();
            const current = readProviderSettings() as StudioAiSettings | null;
            const next = studioSettingsFrom(choice, current);
            if (JSON.stringify(next) !== JSON.stringify(current)) writeProviderSettings(next as unknown as AISettingsV2);
            syncLocalModel(choice);
            await loadStoredCredentials(next.profiles.map((profile) => profile.credentialRef));
        } catch (error) {
            console.warn('[studio] the AI connections could not be taken from the IDE', error);
        }
    });
    return running;
}

/**
 * The Studio's "model on this computer" (lib/ai/offline.ts), which the Model Builder's canvas bar asks when its own
 * grammar does not read a request: the IDE's Ollama, with the agent's model when that is an Ollama one, else the
 * first model Ollama has. The web sets it in its Settings, which the desktop does not include.
 */
export function syncLocalModel(choice: { ollamaUrl: string; provider: string; model: string; ollamaModels: string[] }): void {
    const origin = choice.ollamaUrl ? loopbackOrigin(choice.ollamaUrl) : null;
    const model = choice.provider === 'ollama' && choice.model ? choice.model : (choice.ollamaModels[0] ?? null);
    if (origin && model) {
        if (getLocalModelOrigin() !== origin) setLocalModelOrigin(origin);
        if (getLocalModelName() !== model) setLocalModelName(model);
    } else if (getLocalModelOrigin()) {
        setLocalModelOrigin(null);
        setLocalModelName(null);
    }
}
