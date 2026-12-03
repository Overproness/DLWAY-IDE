// Three starting points for a laptop that is short of memory, time or power (module plan M14 §3.4). A preset is only settings: it changes the fields you can see in this dialog,
// nothing is hidden, and you can change any of them afterwards. What a preset sets is shown when it is chosen.

import type { TrainingSettings } from "./types";

export interface TrainingPreset {
  id: "quick" | "low-memory" | "low-power";
  label: string;
  /** What it sets, in a sentence, for the line under the buttons. */
  description: string;
  patch: Partial<TrainingSettings>;
  /** A memory budget for the browser runtime, in GB (memoryBudget.ts), set along with the training fields. */
  memoryBudgetGb?: number;
}

export const TRAINING_PRESETS: readonly TrainingPreset[] = [
  {
    id: "quick",
    label: "Quick check",
    description: "One epoch, no checkpoints, no early stopping: does the model run at all, before an hour is spent on it. It uses all the data; a sample is not offered yet.",
    patch: { epochs: 1, checkpointFrequency: 0, earlyStoppingEnabled: false, resume: false },
  },
  {
    id: "low-memory",
    label: "Low memory",
    description: "Batch size 16 and a 2 GB memory budget for the browser, so the memory check says what does not fit and suggests how to shrink it.",
    patch: { batchSize: 16 },
    memoryBudgetGb: 2,
  },
  {
    id: "low-power",
    label: "Low power",
    description: "Saves progress after every epoch and stops early after 3 epochs with no improvement, so a dying battery or a long night costs little.",
    patch: { checkpointFrequency: 1, earlyStoppingEnabled: true, earlyStoppingPatience: 3 },
  },
];

/** Whether the settings already say what a preset says. */
export function presetApplied(training: TrainingSettings, preset: TrainingPreset): boolean {
  return (Object.entries(preset.patch) as [keyof TrainingSettings, unknown][]).every(([key, value]) => training[key] === value);
}
