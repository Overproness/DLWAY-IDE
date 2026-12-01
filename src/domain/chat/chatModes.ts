/**
 * Agent mode catalog for the chat panel's mode picker.
 *
 * Mode ids are the strings the agent engine and system prompt already
 * understand (`agentMode` in the store). Custom modes are addressed as
 * `custom:<id>`.
 */

export type ModeAutonomy = 'read-only' | 'autonomous' | 'maximum';

export interface ChatModeInfo {
    id: string;
    label: string;
    /** One line, shown under the label in the picker. */
    description: string;
    /** Codicon name (without the `codicon-` prefix). */
    icon: string;
    autonomy: ModeAutonomy;
}

export const CHAT_MODES: ChatModeInfo[] = [
    { id: 'Harness', label: 'Harness', description: 'Agent with verify gates and a lean context window', icon: 'shield', autonomy: 'autonomous' },
    { id: 'Agent', label: 'Agent', description: 'Edits files and runs commands until the task is done', icon: 'hubot', autonomy: 'autonomous' },
    { id: 'Fast', label: 'Fast', description: 'Shortest path to a working change', icon: 'zap', autonomy: 'autonomous' },
    { id: 'Verification', label: 'Verification', description: 'Tests and checks existing work, writes walkthroughs', icon: 'beaker', autonomy: 'autonomous' },
    { id: 'Autonomous', label: 'Autonomous', description: 'Elevated privileges for long unattended runs', icon: 'rocket', autonomy: 'maximum' },
    { id: 'Sentient', label: 'Sentient', description: 'Non-stop until every objective is complete', icon: 'flame', autonomy: 'maximum' },
    { id: 'Planning', label: 'Planning', description: 'Explores the code and writes a plan — no edits', icon: 'list-ordered', autonomy: 'read-only' },
    { id: 'Chat', label: 'Chat', description: 'Conversation only — never calls tools', icon: 'comment', autonomy: 'read-only' },
];

export interface CustomModeLike {
    id: string;
    label: string;
    readOnly?: boolean;
}

export interface ResolvedMode {
    id: string;
    label: string;
    icon: string;
    autonomy: ModeAutonomy;
    isCustom: boolean;
}

/** Resolve the store's `agentMode` string into display info. */
export function resolveMode(mode: string | null | undefined, customModes: CustomModeLike[] = []): ResolvedMode {
    const raw = (mode || '').trim() || 'Harness';
    const customId = raw.match(/^custom:(.+)$/i)?.[1];
    if (customId) {
        const custom = customModes.find((c) => c.id === customId);
        return {
            id: raw,
            label: custom?.label || customId,
            icon: 'person',
            autonomy: custom?.readOnly ? 'read-only' : 'autonomous',
            isCustom: true,
        };
    }
    const lower = raw.toLowerCase();
    // `Execution` is a legacy alias of Agent.
    const known = CHAT_MODES.find((m) => m.id.toLowerCase() === lower)
        || (lower === 'execution' ? CHAT_MODES.find((m) => m.id === 'Agent') : undefined);
    if (known) {
        return { id: known.id, label: known.label, icon: known.icon, autonomy: known.autonomy, isCustom: false };
    }
    const readOnly = lower === 'chat' || lower.startsWith('planning');
    return { id: raw, label: raw, icon: 'circle-filled', autonomy: readOnly ? 'read-only' : 'autonomous', isCustom: false };
}

export const AUTONOMY_LABEL: Record<ModeAutonomy, string> = {
    'read-only': 'Read-only',
    autonomous: 'Autonomous',
    maximum: 'Full autonomy',
};
