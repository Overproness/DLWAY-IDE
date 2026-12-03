"use client";

import { useState } from "react";
import { Pill } from "../datahub/ui/hub";
import { setMemoryBudgetGb } from "./memoryBudget";
import { MicroLabel } from "./ui";
import { TRAINING_PRESETS, presetApplied, type TrainingPreset } from "./presetDefinitions";
import type { TrainingSettings } from "./types";

/** The presets of the Training dialog. Choosing one fills in the settings below it; the line under the buttons says what it set. */
export function TrainingPresets({ training, setTraining, disabled }: { training: TrainingSettings; setTraining: (patch: Partial<TrainingSettings>) => void; disabled?: boolean }) {
  const [chosen, setChosen] = useState<TrainingPreset | null>(null);
  const choose = (preset: TrainingPreset) => {
    setTraining(preset.patch);
    if (preset.memoryBudgetGb !== undefined) setMemoryBudgetGb("browser", preset.memoryBudgetGb);
    setChosen(preset);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <MicroLabel>Presets</MicroLabel>
      <span role="group" aria-label="Presets" className="flex flex-wrap gap-1">
        {TRAINING_PRESETS.map((preset) => (
          <Pill key={preset.id} active={presetApplied(training, preset)} disabled={disabled} onClick={() => choose(preset)} title={preset.description}>
            {preset.label}
          </Pill>
        ))}
      </span>
      {chosen && <span className="text-[11.5px] leading-snug text-muted-foreground">{chosen.description} Change any setting below to suit.</span>}
    </div>
  );
}
