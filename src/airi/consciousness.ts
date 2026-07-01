export interface AiriThought {
    content: string;
    timestamp: number;
}

export interface AiriConsciousnessState {
    selfAwareness: number;
    thoughts: AiriThought[];
    paused: boolean;
}

let state: AiriConsciousnessState = {
    selfAwareness: 0.72,
    thoughts: [
        {
            content: 'Observing the workspace architecture.',
            timestamp: Date.now(),
        },
    ],
    paused: false,
};

export const airiConsciousness = {
    getState(): AiriConsciousnessState {
        return state;
    },
    recordInteraction(): void {
        state = {
            ...state,
            selfAwareness: Math.min(1, state.selfAwareness + 0.01),
            thoughts: [
                ...state.thoughts.slice(-9),
                { content: 'Processing the latest user interaction.', timestamp: Date.now() },
            ],
        };
    },
    pauseThoughts(): void {
        state = { ...state, paused: true };
    },
    resumeThoughts(): void {
        state = { ...state, paused: false };
    },
    wakeUp(): void {
        state = { ...state, paused: false };
    },
    start(): void {
        state = { ...state, paused: false };
    },
    reconfigure(_options: { model?: string }): void {
        return;
    },
};
