// Studio settings chosen in the IDE's Settings → DLWAY Studio (src/infrastructure/studio/studioPreferences.ts). The
// IDE window and this frame share their storage (same origin), and a change made there reaches this frame as a
// `storage` event, so an open Studio follows it without a reload.
import { useEffect, useState } from 'react';

const EDITOR_SETTINGS_KEY = 'studio:editorSettings';
const AI_KEYS = new Set(['dlway:ai-switches', 'dlway.desktop.ai-policy']);

export type EdaMode = 'off' | 'quick' | 'complete';

function readEdaMode(): EdaMode {
    try {
        const value = (JSON.parse(localStorage.getItem(EDITOR_SETTINGS_KEY) ?? '{}') as { edaMode?: unknown }).edaMode;
        return value === 'off' || value === 'complete' ? value : 'quick';
    } catch {
        return 'quick';
    }
}

/** The Data Hub's overview mode (the web keeps it in its editor settings), following changes from Settings. */
export function useEdaMode(): EdaMode {
    const [mode, setMode] = useState(readEdaMode);
    useEffect(() => {
        const onStorage = (event: StorageEvent) => {
            if (event.key === EDITOR_SETTINGS_KEY || event.key === null) setMode(readEdaMode());
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);
    return mode;
}

/** Applies AI switches changed in Settings: what is now off stops its requests, and every AI gate looks again. */
export function installAiSwitchSync(): () => void {
    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && !AI_KEYS.has(event.key)) return;
        void Promise.all([import('@/lib/ai/switches'), import('@/lib/ai/policy-state')]).then(([switches, state]) => {
            for (const feature of switches.readAiRestrictions().off) state.abortAiFeature(feature);
            state.notifyAiPolicy();
        });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
}
