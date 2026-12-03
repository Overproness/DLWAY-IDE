/**
 * Which agent runs a chat turn. `sentient` is the built-in one and the default; the others are
 * command-line agents that run as separate processes, only when the user picks them.
 */
export const AGENT_BACKENDS = ['sentient', 'claurst', 'opencode'] as const;

export type AgentBackend = (typeof AGENT_BACKENDS)[number];

export const AGENT_BACKEND_LABELS: Record<AgentBackend, string> = {
    sentient: 'Sentient',
    claurst: 'Claurst',
    opencode: 'OpenCode',
};

/** The saved choice, or the built-in agent when there is none or it is unknown. */
export function loadAgentBackend(saved: string | null | undefined): AgentBackend {
    return AGENT_BACKENDS.find((b) => b === saved) ?? 'sentient';
}
