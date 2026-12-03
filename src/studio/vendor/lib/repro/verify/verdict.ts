// The verdict on a run that was done again (M4, §5.3 and §5.4): Identical, Reproduced within tolerance, or Not reproduced, with the numbers it rests on and, when it was not
// reproduced, the causes the recorded environments support. Every cause is a recorded difference between the two runs; none is a guess.

import type { Capsule } from "../capsule/schema";
import { compareCapsules, type Comparison } from "./compare";
import { diffEnvironment, selectTolerance, type EnvironmentDifference, type Tolerance } from "./tolerance";

export type Verdict = "identical" | "reproduced" | "not-reproduced" | "could-not-run";

export const VERDICT_LABEL: Record<Verdict, string> = {
  identical: "Identical",
  reproduced: "Reproduced within tolerance",
  "not-reproduced": "Not reproduced",
  "could-not-run": "Could not run",
};

export interface Verification {
  verdict: Verdict;
  tolerance: Tolerance;
  comparison: Comparison | null;
  differences: EnvironmentDifference[];
  causes: string[];
  /** One or two sentences, in the words the person is shown. */
  summary: string;
}

/** The record kept on the original run for each time it was verified. */
export interface VerificationRecord extends Verification {
  id: string;
  at: number;
  /** The run that repeated it. Null for a verification that could not run. */
  repeatedRunId: string | null;
  originalHash: string;
  repeatedHash: string | null;
}

const describe = (difference: EnvironmentDifference): string => {
  switch (difference.field) {
    case "backend": return `The backend changed from ${difference.was} to ${difference.now}.`;
    case "gpu": return `The GPU changed from ${difference.was} to ${difference.now}.`;
    case "tfjs": return `TensorFlow.js changed from ${difference.was} to ${difference.now}.`;
    case "dlway": return `DLWAY changed from ${difference.was} to ${difference.now}.`;
    case "browser": return `The browser changed from ${difference.was} to ${difference.now}.`;
    case "flags": return `TensorFlow.js was set up differently (${difference.was} became ${difference.now}).`;
    case "python": return `Python changed from ${difference.was} to ${difference.now}.`;
    case "packages": return `The Python libraries changed from ${difference.was} to ${difference.now}.`;
    case "device": return `The device changed from ${difference.was} to ${difference.now}.`;
  }
};

/** Judges a run against the run it repeats. `sameCode` is whether the script was the original's own. */
export function judge(original: Capsule, repeated: Capsule, options: { tolerance?: Tolerance; sameCode?: boolean; predictions?: { rows: number; agreement: number } | null; sameOutputs?: boolean } = {}): Verification {
  const differences = diffEnvironment(original.environment, repeated.environment);
  const sameCode = options.sameCode ?? (!!original.code && !!repeated.code && original.code.hash === repeated.code.hash);
  const tolerance = options.tolerance ?? selectTolerance(original.environment, repeated.environment, { capsuleVersion: original.capsuleVersion, seeded: original.training.seeded, sameCode });
  const comparison = compareCapsules(original, repeated, tolerance, options.predictions ?? null);

  const dataChanged = !!original.data?.contentHash && !!repeated.data?.contentHash && original.data.contentHash !== repeated.data.contentHash;
  // Where the same numbers are to be expected to the last bit (the same CPU), other weights are a failure however near the metrics are.
  const exactButDifferent = tolerance.name === "exact" && comparison.weights === "different";
  // Where the weights cannot be compared byte for byte (a Python checkpoint), every epoch's numbers and every held-out answer being the same is what identical means.
  const identicalOutputs = comparison.weights === "unknown" && options.sameOutputs === true;
  const verdict: Verdict = (comparison.weights === "equal" || identicalOutputs) && !dataChanged ? "identical" : comparison.withinTolerance && !dataChanged && !exactButDifferent ? "reproduced" : "not-reproduced";

  const causes: string[] = [];
  if (verdict === "not-reproduced") {
    if (dataChanged) causes.push("The data the run read is not the data the original read (their hashes differ).");
    if (original.capsuleVersion === 0) causes.push("The original run did not record its script, its data or where it ran, so this run used today's code and can only be similar to it.");
    else if (!original.training.seeded) causes.push("The original run was not seeded, so no later run can give its numbers exactly.");
    if (original.code && repeated.code && original.code.hash !== repeated.code.hash) causes.push("The script that ran is not the script the original ran.");
    for (const difference of differences) causes.push(describe(difference));
    if (comparison.curves.original !== comparison.curves.repeated) causes.push(`The original ran ${comparison.curves.original} epochs and this run ${comparison.curves.repeated}: one of them stopped early.`);
    if (differences.length === 0 && causes.length === 0 && comparison.weights === "different" && tolerance.name === "exact") causes.push("The same code, data, seed and backend gave other weights: something in this run is not repeatable. This is worth reporting.");
    if (causes.length === 0) causes.push("No difference between where the two runs ran was recorded that explains it.");
  }

  const summary =
    verdict === "identical"
      ? identicalOutputs
        ? "The run came out with exactly the same numbers: every epoch's figures and every answer on the held-out rows. Its saved file cannot be compared byte for byte."
        : "The run came out with exactly the same weights."
      : verdict === "reproduced"
        ? `The run came out the same within the tolerance for this case (${tolerance.name.replace(/-/g, " ")}): ${comparison.metrics.map((m) => `${m.name} ${m.original.toFixed(4)} and ${m.repeated.toFixed(4)}`).join(", ")}.`
        : "The run did not come out the same as the original.";
  return { verdict, tolerance, comparison, differences, causes, summary };
}

/** A verification that was not run, and why. */
export function couldNotRun(reason: string, tolerance: Tolerance): Verification {
  return { verdict: "could-not-run", tolerance, comparison: null, differences: [], causes: [reason], summary: reason };
}
