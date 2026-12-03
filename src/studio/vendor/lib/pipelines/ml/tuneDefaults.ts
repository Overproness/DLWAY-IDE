// What a new "Tune classical model" step starts with. Kept apart from the adapter so the palette can offer the step without loading the search code.
export const DEFAULT_TUNE_CLASSICAL_CONFIG = { method: "tpe" as const, trials: 30, validation: "validation" as const, seed: 1 };

// What a new "Tune neural network" step starts with. A network takes the GPU for itself, so far fewer trials than a classical search; a poor trial is stopped early.
export const DEFAULT_TUNE_NEURAL_CONFIG = { method: "tpe" as const, trials: 12, stopPoorTrials: "median" as const, seed: 1 };
