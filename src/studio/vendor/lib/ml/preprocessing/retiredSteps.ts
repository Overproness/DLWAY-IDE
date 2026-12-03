// Steps that are no longer offered in any palette but still run when a saved graph or recipe holds one. Their settings panel says so, and where to go instead, so nobody builds a
// new graph around them and nobody is surprised that the step is not in the palette any more.

export const RETIRED_STEP_NOTES: Record<string, string> = {
  "split-dataset": "Splitting the rows into train, validation and test is done in Data Hub now (Structure, then Splits), so a split made in two places cannot drift apart. This step stays in your graph and keeps running as it is. For a new split, use Data Hub.",
};

/** What to tell somebody who opens the settings of a step, or null for a step that is still offered. */
export function retiredStepNote(transformId: string): string | null {
  return RETIRED_STEP_NOTES[transformId] ?? null;
}
