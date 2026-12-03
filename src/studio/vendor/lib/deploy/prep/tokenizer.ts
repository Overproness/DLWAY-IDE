// How a text was turned into numbers in the preparation a model was trained behind: PrepFlow's Text Tokenization step, with the vocabulary it fitted. A text model whose training text went
// through it reads the ids that step made, so a page that takes typed text has to make the same ids: the scheme, the vocabulary (for the whitespace scheme) and the length.

import type { TextTokenizer } from "../signature/types";
import type { PrepSource } from "./lower";

export interface PrepTokenizer extends TextTokenizer {
  /** The length the ids were padded or cut to. */
  sequenceLength: number;
}

/** The tokenizer of a preparation with exactly one Text Tokenization step, or null (none, or several, which is not a thing to guess between). */
export function tokenizerFromPrep(source: PrepSource): PrepTokenizer | null {
  const steps = source.pipeline.steps.filter((s) => s.enabled && s.transformId === "tokenize");
  if (steps.length !== 1) return null;
  const state = source.pipeline.fittedStates[steps[0].id]?.state as { scheme?: string; vocabMap?: Record<string, number>; vocabSize?: number; sequenceLength?: number } | undefined;
  if (!state || typeof state.scheme !== "string" || typeof state.vocabSize !== "number") return null;
  return {
    scheme: state.scheme,
    vocabSize: state.vocabSize,
    sequenceLength: typeof state.sequenceLength === "number" ? state.sequenceLength : 128,
    ...(state.scheme === "whitespace" && state.vocabMap ? { vocab: state.vocabMap } : {}),
  };
}
