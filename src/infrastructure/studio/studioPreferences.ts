// Studio settings kept in the storage the IDE window shares with the Studio frame (same origin), under the keys the
// web Studio reads (docs/native-port/14 step 3, docs/mvs/modules/21-settings.md §2). The frame listens for changes
// (StudioApp.tsx), so a choice made in Settings applies to an open Studio at once.

/** components/studio/StudioShell.tsx in the web Studio: its editor settings, of which the desktop uses `edaMode`. */
const EDITOR_SETTINGS_KEY = 'studio:editorSettings';
/** lib/ai/switches.ts: the features turned off, read before every Studio AI request. */
const AI_SWITCH_KEY = 'dlway:ai-switches';
/** desktop/overrides/lib/ai/server-policy.ts: the same restrictions as the Studio's AI routes see them. */
const AI_POLICY_KEY = 'dlway.desktop.ai-policy';

export type EdaMode = 'off' | 'quick' | 'complete';

const readJson = (key: string): Record<string, unknown> => {
    try {
        const value = JSON.parse(localStorage.getItem(key) ?? '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
};

export function edaMode(): EdaMode {
    const value = readJson(EDITOR_SETTINGS_KEY).edaMode;
    return value === 'off' || value === 'complete' ? value : 'quick';
}

export function setEdaMode(mode: EdaMode): void {
    localStorage.setItem(EDITOR_SETTINGS_KEY, JSON.stringify({ ...readJson(EDITOR_SETTINGS_KEY), edaMode: mode }));
}

/** lib/ai/policy.ts AI_FEATURES, in the order the web's settings list them. */
export const STUDIO_AI_FEATURES = ['all', 'model', 'globalAgent', 'copilot', 'research', 'inline', 'assist'] as const;
export type StudioAiFeature = (typeof STUDIO_AI_FEATURES)[number];

/** What a feature needs on as well (lib/ai/policy.ts featureDependencies). */
export function studioAiDependencies(feature: StudioAiFeature): StudioAiFeature[] {
    if (feature === 'all') return ['all'];
    if (feature === 'assist') return ['all', 'assist'];
    return [...new Set<StudioAiFeature>(['all', 'model', ...(feature === 'inline' ? (['copilot'] as const) : []), feature])];
}

const offList = (value: unknown): StudioAiFeature[] =>
    Array.isArray(value) ? value.filter((v): v is StudioAiFeature => (STUDIO_AI_FEATURES as readonly string[]).includes(v)) : [];

/** The Studio AI features turned off for every project. */
export function studioAiOff(): StudioAiFeature[] {
    const switches = offList(readJson(AI_SWITCH_KEY).off);
    const policy = readJson(AI_POLICY_KEY).restrictions as Record<string, unknown> | undefined;
    return [...new Set([...switches, ...offList(policy?.off)])];
}

/** Turns a Studio AI feature on or off for every project, in both places the Studio checks. */
export function setStudioAiFeature(feature: StudioAiFeature, on: boolean): void {
    const update = (list: StudioAiFeature[]) => (on ? list.filter((f) => f !== feature) : [...new Set([...list, feature])]);
    const switches = readJson(AI_SWITCH_KEY);
    localStorage.setItem(
        AI_SWITCH_KEY,
        JSON.stringify({ off: update(offList(switches.off)), projects: switches.projects && typeof switches.projects === 'object' ? switches.projects : {} }),
    );
    const policy = readJson(AI_POLICY_KEY);
    const restrictions = (policy.restrictions && typeof policy.restrictions === 'object' ? policy.restrictions : {}) as Record<string, unknown>;
    localStorage.setItem(
        AI_POLICY_KEY,
        JSON.stringify({ ...policy, restrictions: { ...restrictions, off: update(offList(restrictions.off)), projects: restrictions.projects ?? {} }, controls: policy.controls ?? {} }),
    );
}
