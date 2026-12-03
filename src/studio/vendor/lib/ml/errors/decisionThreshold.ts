// The cut-off chosen in error analysis's threshold explorer, kept on the model so that Deployment uses it (module plan M13 §4: "Use this threshold" records it on the model for
// Deployment's signature, where Deployment supports a threshold; otherwise it is advice).
//
// Kept as `decisionThreshold` in the model asset's metadata: the value, the class it is a cut-off for, and where it came from. Deployment's signature reads it for a model that
// answers with ONE probability (a sigmoid output): the page and the Python apps call the second class when that probability is at least the cut-off. A model with two outputs
// (softmax) names the larger of its two scores, so for it the cut-off is shown as advice and changes nothing.

export const DECISION_THRESHOLD_KEY = "decisionThreshold";

export interface DecisionThreshold {
  /** 0 to 1: a row is called `positiveClass` when the model gives that class at least this. */
  value: number;
  positiveClass: string;
  /** How it was chosen. */
  criterion: "f1" | "youden" | "manual";
  /** The evaluation it was read from, and its name, for "chosen on … from …". */
  evaluationId?: string;
  evaluationName?: string;
  /** Milliseconds since 1970. */
  chosenAt: number;
}

/** The recorded cut-off, or null when there is none or what is there is not one. */
export function readDecisionThreshold(metadata: Record<string, unknown> | undefined | null): DecisionThreshold | null {
  const raw = metadata?.[DECISION_THRESHOLD_KEY];
  if (!raw || typeof raw !== "object") return null;
  const value = (raw as { value?: unknown }).value;
  const positiveClass = (raw as { positiveClass?: unknown }).positiveClass;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1 || typeof positiveClass !== "string" || !positiveClass) return null;
  const criterion = (raw as { criterion?: unknown }).criterion;
  const chosenAt = (raw as { chosenAt?: unknown }).chosenAt;
  const evaluationId = (raw as { evaluationId?: unknown }).evaluationId;
  const evaluationName = (raw as { evaluationName?: unknown }).evaluationName;
  return {
    value,
    positiveClass,
    criterion: criterion === "f1" || criterion === "youden" ? criterion : "manual",
    chosenAt: typeof chosenAt === "number" ? chosenAt : 0,
    ...(typeof evaluationId === "string" ? { evaluationId } : {}),
    ...(typeof evaluationName === "string" ? { evaluationName } : {}),
  };
}

/**
 * The cut-off on the probability of `labels[1]` (what a single-probability output gives) that the recorded choice means, or null when the choice is about a class this output
 * does not have. A cut-off chosen for the first class is turned round: calling `labels[0]` when its probability is at least t is calling `labels[1]` when p ≥ 1 − t (rows exactly
 * on the line aside).
 */
export function thresholdForLabels(choice: DecisionThreshold, labels: readonly [string, string]): number | null {
  if (choice.positiveClass === labels[1]) return choice.value;
  if (choice.positiveClass === labels[0]) return Math.round((1 - choice.value) * 1e6) / 1e6;
  return null;
}

export function describeChoice(choice: DecisionThreshold): string {
  const how = choice.criterion === "f1" ? "the best F1" : choice.criterion === "youden" ? "the best Youden index" : "chosen by hand";
  const when = choice.chosenAt ? new Date(choice.chosenAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;
  return `${choice.value.toFixed(2)} for “${choice.positiveClass}” (${how}${choice.evaluationName ? `, from ${choice.evaluationName}` : ""}${when ? `, ${when}` : ""})`;
}
