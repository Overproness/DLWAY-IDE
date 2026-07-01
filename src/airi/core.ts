export interface AiriInitializeOptions {
    workspacePath?: string;
    ollamaHost?: string;
    ollamaHeaders?: Record<string, string>;
    fullAutonomyEnabled?: boolean;
    selfLearningEnabled?: boolean;
    memoryEnabled?: boolean;
    voiceEnabled?: boolean;
    consciousnessEnabled?: boolean;
    biologyEnabled?: boolean;
    autonomousWorkEnabled?: boolean;
    selfHealingEnabled?: boolean;
}

export const airi = {
    actionSystemInstance: {
        async execute(request: { type: string; args?: unknown }) {
            return {
                success: true,
                action: request.type,
                result: null,
            };
        },
    },
    decision: {
        async makeDecision(_prompt: string, actions: string[]) {
            return {
                chosen: { action: actions[0] ?? 'observe' },
            };
        },
    },
    async initialize(_options: AiriInitializeOptions = {}) {
        return;
    },
    start() {
        return;
    },
    stop() {
        return;
    },
};
