export interface AiriBiologyState {
    energy: number;
    mood: 'curious' | 'focused' | 'tired' | 'neutral';
    hunger: number;
}

let state: AiriBiologyState = {
    energy: 100,
    mood: 'curious',
    hunger: 0,
};

export const airiBiology = {
    getState(): AiriBiologyState {
        return state;
    },
    rest(cycles = 15): void {
        const restored = Math.max(10, Math.min(100, state.energy + cycles));
        state = {
            ...state,
            energy: restored,
            mood: restored < 25 ? 'tired' : 'curious',
            hunger: Math.max(0, state.hunger - Math.floor(cycles / 3)),
        };
    },
};
