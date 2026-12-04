// Keeps the Studio's AI connections in line with the IDE's AI set-up (docs/native-port/14 step 1); see aiProfiles.ts.
import { readProviderSettings, writeProviderSettings, type AISettingsV2 } from '@/lib/ai/settings';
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
            await loadStoredCredentials(next.profiles.map((profile) => profile.credentialRef));
        } catch (error) {
            console.warn('[studio] the AI connections could not be taken from the IDE', error);
        }
    });
    return running;
}
