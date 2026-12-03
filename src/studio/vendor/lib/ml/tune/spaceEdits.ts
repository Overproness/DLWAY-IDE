// What a person can change about a search space before running it: leave a setting out, narrow or widen a number's range, and choose which categories to
// try. A setting that is left out is not searched; it keeps the value the model has now. That matters for a category other settings depend on (gamma
// depends on the kernel): left out, it becomes a single choice, the model's own, so the settings that depend on it still know where they stand.

import type { ParamSpec, ParamValue, SearchSpace } from "./types";

export interface SpecEdit {
  off?: boolean;
  min?: number;
  max?: number;
  choices?: ParamValue[];
}

export type SpaceEdits = Record<string, SpecEdit>;

type Config = Record<string, string | number>;

/** Why an edit to a setting cannot be used, or null. */
export function editProblem(spec: ParamSpec, edit: SpecEdit | undefined): string | null {
  if (!edit || edit.off) return null;
  if (spec.kind === "categorical") return edit.choices && edit.choices.length === 0 ? "Choose at least one value to try." : null;
  const min = edit.min ?? spec.min;
  const max = edit.max ?? spec.max;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return "Enter a number.";
  if (min >= max) return "The smallest value must be below the largest.";
  if (spec.log && min <= 0) return "A logarithmic range must start above 0.";
  if (spec.kind === "int" && (!Number.isInteger(min) || !Number.isInteger(max))) return "Use whole numbers.";
  return null;
}

/** The space with the edits applied. Edits that cannot be used (see `editProblem`) are ignored. */
export function applyEdits(space: SearchSpace, edits: SpaceEdits, current: Config): SearchSpace {
  return {
    params: space.params.flatMap((spec): ParamSpec[] => {
      const edit = edits[spec.name];
      if (edit?.off) {
        if (spec.kind !== "categorical") return [];
        const now = current[spec.name];
        const kept = now !== undefined && spec.choices.some((c) => String(c) === String(now)) ? spec.choices.find((c) => String(c) === String(now))! : spec.choices[0];
        return [{ ...spec, choices: [kept] }];
      }
      if (!edit || editProblem(spec, edit)) return [spec];
      if (spec.kind === "categorical") return [edit.choices ? { ...spec, choices: spec.choices.filter((c) => edit.choices!.includes(c)) } : spec];
      return [{ ...spec, min: edit.min ?? spec.min, max: edit.max ?? spec.max }];
    }),
  };
}
