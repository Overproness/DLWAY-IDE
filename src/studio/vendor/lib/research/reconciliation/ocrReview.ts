// Values read from page images.
//
// OCR confuses exactly the characters a reproduction depends on (a learning rate of 1e-3 comes back
// as le-3, a five as an S), and a misread number that is accepted without a look becomes a training
// setting. So a value whose only support is text read from page images waits for a reader to check
// it against the page. It does not block generation: it is marked, listed in Review, and confirmed
// there, one at a time or all at once.

import type { EvidenceRef, Experiment } from "../types";

const IMAGE_METHODS: ReadonlySet<EvidenceRef["method"]> = new Set(["ocr", "vision"]);

/** True when everything that supports a value was read from page images. */
export function readFromImages(evidence: readonly EvidenceRef[]): boolean {
  return evidence.length > 0 && evidence.every((ref) => IMAGE_METHODS.has(ref.method));
}

/**
 * The experiment with its image-read values marked `needs-review`. A reader's own choices are left
 * alone, and a value the reader confirmed before stays confirmed when a new analysis reports that
 * same value again from the same kind of evidence.
 */
export function markImageReadings(experiment: Experiment, previous?: Experiment): Experiment {
  let parameters = experiment.parameters;
  for (const [path, value] of Object.entries(experiment.parameters)) {
    if (value.status !== "accepted" || value.origin !== "reported" || !readFromImages(value.evidence)) continue;
    const before = previous?.parameters[path];
    const confirmed = before?.confirmedAt !== undefined && JSON.stringify(before.effectiveValue) === JSON.stringify(value.effectiveValue);
    if (parameters === experiment.parameters) parameters = { ...parameters };
    parameters[path] = confirmed ? { ...value, confirmedAt: before!.confirmedAt } : { ...value, status: "needs-review" };
  }
  return parameters === experiment.parameters ? experiment : { ...experiment, parameters };
}

/** The values of a specification that still wait to be checked against their pages. */
export function readingsToCheck(experiments: readonly Experiment[]): { experimentId: string; path: string }[] {
  return experiments.flatMap((experiment) =>
    Object.entries(experiment.parameters)
      .filter(([, value]) => value.status === "needs-review")
      .map(([path]) => ({ experimentId: experiment.id, path })),
  );
}

/** The experiments with the given values confirmed as read correctly. */
export function confirmReadings(experiments: Experiment[], which: readonly { experimentId: string; path: string }[], at: number): Experiment[] {
  return experiments.map((experiment) => {
    const paths = which.filter((item) => item.experimentId === experiment.id).map((item) => item.path);
    if (!paths.length) return experiment;
    const parameters = { ...experiment.parameters };
    for (const path of paths) {
      const value = parameters[path];
      if (value?.status === "needs-review") parameters[path] = { ...value, status: "accepted", confirmedAt: at };
    }
    return { ...experiment, parameters };
  });
}
