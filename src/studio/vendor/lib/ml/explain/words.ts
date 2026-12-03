// Explaining a head on a text encoder, word by word. SHAP and permutation importance work on the columns of a table; a head tuned on an encoder reads one
// text, so the useful question is "which words made it answer that?". The method is the plainest one there is: leave a word out, ask again, and see how far
// the answer moves. A word whose removal makes the chance of the class fall pushed toward it; one whose removal makes it rise pushed against it.
//
// Leaving one out is not SHAP. The effects do not add up to the answer (a word that only matters beside another word, "not" and "good", shows less than it
// should), and the screen says so. What it gives in return is cheap and easy to check by hand: n + 1 readings of one text.
//
// Kernel SHAP over words (`shapWords`) is the other way, asked for: each word is a feature that is in the text or taken out of it, and with every word out the
// head reads an empty text. Its effects add up to the answer less the empty text's, and it shares the credit of words that only matter together, at the price of
// hundreds of readings.
//
// Pure: the model is reached through `score`, which turns texts into the head's raw outputs. ./textHead.ts supplies the real one.

import { answerReader, NUMBER_TARGET } from "./answers";
import { kernelShap } from "./kernelShap";

/** A text with more words than this is refused: every word is another reading through the encoder. */
export const MAX_WORDS = 80;
/** Kernel SHAP over words reads many more variants of the text, so it takes shorter ones. */
export const MAX_SHAP_WORDS = 64;

export interface TextWord {
  word: string;
  /** Where the word starts and ends in the text. */
  start: number;
  end: number;
}

/** The words of a text: runs of anything that is not a space. Punctuation stays with the word it touches, so a person reads the words they wrote. */
export function splitWords(text: string): TextWord[] {
  const words: TextWord[] = [];
  for (const match of text.matchAll(/\S+/g)) words.push({ word: match[0], start: match.index, end: match.index + match[0].length });
  return words;
}

/** The text without one word, with the gap it leaves closed. */
export function withoutWord(text: string, word: Pick<TextWord, "start" | "end">): string {
  return `${text.slice(0, word.start)} ${text.slice(word.end)}`.replace(/\s+/g, " ").trim();
}

export interface WordEffect extends TextWord {
  /** The chance of the explained class with the word in, less the chance with it left out. Above 0: the word pushed toward the class. */
  effect: number;
}

export interface WordExplanation {
  method: "leave-one-out" | "kernel-shap";
  /** Kernel SHAP only: the chance of the class when every word is taken out (the effects add up to the answer less this). */
  base?: number;
  text: string;
  /** The class the effects are about ("the number" for a head that predicts one). */
  positiveClass: string;
  classNames: string[];
  /** Set for a head that predicts a number: effects, probabilities and prediction are then the number itself, not chances. */
  output?: "number";
  /** The head's answer for the whole text, one chance per class. */
  probabilities: number[];
  /** The class the head gave the whole text. */
  predicted: string;
  /** The chance of `positiveClass` for the whole text. */
  prediction: number;
  words: WordEffect[];
}

export interface ExplainWordsInput {
  text: string;
  classNames: string[];
  /** The class to explain. The one the head gave the whole text when omitted: "why did it say that?". */
  positiveClass?: string;
  /** "number" for a head that predicts a number: effects are changes in it. */
  output?: "number";
  /** The head's raw output for each text, in order. Called once, with the whole text first and then each text with one word left out. */
  score: (texts: string[]) => Promise<number[][]>;
  signal?: AbortSignal;
}

export async function explainWords(input: ExplainWordsInput): Promise<WordExplanation> {
  const text = input.text.replace(/\s+/g, " ").trim();
  const words = splitWords(text);
  if (words.length < 2) throw new Error("Write at least two words: with one, leaving a word out leaves nothing to read.");
  if (words.length > MAX_WORDS) throw new Error(`This text has ${words.length} words. Each word is another reading through the encoder, so up to ${MAX_WORDS} are read at once: use a shorter passage, a sentence or two.`);
  const reader = answerReader(input.classNames, input.output);
  if (input.output !== "number" && input.positiveClass !== undefined && !input.classNames.includes(input.positiveClass)) throw new Error(`The model has no class "${input.positiveClass}".`);
  if (input.signal?.aborted) throw new DOMException("Cancelled.", "AbortError");

  // A text that is the same with two different words left out (a word said twice in a row) is read once.
  const variants = words.map((word) => withoutWord(text, word));
  const unique = [...new Set([text, ...variants])];
  const rows = await input.score(unique);
  if (rows.length !== unique.length) throw new Error(`The model answered ${rows.length} time(s) for ${unique.length} text(s).`);
  if (!rows.every(reader.fits)) throw new Error(`The model gave ${rows[0]?.length ?? 0} output value(s) per text, but it records ${reader.classNames.length} classes.`);
  const decoded = new Map(unique.map((t, i) => [t, reader.decode(rows[i])]));

  const whole = decoded.get(text)!;
  const positiveClass = input.output === "number" ? NUMBER_TARGET : (input.positiveClass ?? whole.label);
  const column = reader.classNames.indexOf(positiveClass);
  const chance = (t: string) => decoded.get(t)!.probabilities[column];
  const prediction = chance(text);
  return {
    method: "leave-one-out",
    text,
    positiveClass,
    classNames: reader.classNames,
    probabilities: whole.probabilities,
    predicted: whole.label,
    prediction,
    ...(input.output ? { output: input.output } : {}),
    words: words.map((word, i) => ({ ...word, effect: prediction - chance(variants[i]) })),
  };
}

/** The text made of the words that are present, in order. */
export function textWithWords(words: readonly Pick<TextWord, "word">[], present: readonly boolean[]): string {
  return words.filter((_, i) => present[i]).map((word) => word.word).join(" ");
}

/** How many texts Kernel SHAP over this many words reads: every combination when they are few, else 2 × words + 512 sampled ones, and the whole and empty texts. */
export function shapReadings(words: number): number {
  return Math.min(2 ** words - 2, 2 * words + 512) + 2;
}

export interface ShapWordsInput extends ExplainWordsInput {
  seed?: number;
}

/** Kernel SHAP over the words of one text. */
export async function shapWords(input: ShapWordsInput): Promise<WordExplanation> {
  const text = input.text.replace(/\s+/g, " ").trim();
  const words = splitWords(text);
  if (words.length < 2) throw new Error("Write at least two words: with one, there is nothing to share the answer between.");
  if (words.length > MAX_SHAP_WORDS) throw new Error(`This text has ${words.length} words. SHAP over words reads hundreds of variants of it, so it takes up to ${MAX_SHAP_WORDS}: use a shorter passage, or leave one word out at a time.`);
  const reader = answerReader(input.classNames, input.output);
  if (input.output !== "number" && input.positiveClass !== undefined && !input.classNames.includes(input.positiveClass)) throw new Error(`The model has no class "${input.positiveClass}".`);
  if (input.signal?.aborted) throw new DOMException("Cancelled.", "AbortError");

  const read = new Map<string, number[]>();
  const answers = async (texts: string[]): Promise<number[][]> => {
    const unseen = [...new Set(texts)].filter((t) => !read.has(t));
    if (unseen.length) {
      const rows = await input.score(unseen);
      if (rows.length !== unseen.length) throw new Error(`The model answered ${rows.length} time(s) for ${unseen.length} text(s).`);
      if (!rows.every(reader.fits)) throw new Error(`The model gave ${rows[0]?.length ?? 0} output value(s) per text, but it records ${reader.classNames.length} classes.`);
      unseen.forEach((t, i) => read.set(t, rows[i]));
    }
    return texts.map((t) => read.get(t)!);
  };

  const full = words.map(() => true);
  const [first] = await answers([textWithWords(words, full)]);
  const whole = reader.decode(first);
  const positiveClass = input.output === "number" ? NUMBER_TARGET : (input.positiveClass ?? whole.label);
  const column = reader.classNames.indexOf(positiveClass);
  const chance = (row: number[]) => reader.decode(row).probabilities[column];

  // One feature per word: 1 when the word is in the text, 0 when it is taken out. The background is the empty text.
  const shap = await kernelShap(
    async (rows) => (await answers(rows.map((row) => textWithWords(words, row.map((cell) => cell === 1))))).map(chance),
    [words.map(() => 1)],
    [words.map(() => 0)],
    { samples: 2 * words.length + 512, seed: input.seed ?? 1, signal: input.signal },
  );

  return {
    method: "kernel-shap",
    base: shap.base,
    text,
    positiveClass,
    classNames: reader.classNames,
    probabilities: whole.probabilities,
    predicted: whole.label,
    prediction: shap.predictions[0],
    ...(input.output ? { output: input.output } : {}),
    words: words.map((word, i) => ({ ...word, effect: shap.values[0][i] })),
  };
}

/** The words that mattered most, by how far they moved the answer either way. */
export function strongestWords(explanation: Pick<WordExplanation, "words">, count = 5): WordEffect[] {
  return [...explanation.words].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, count);
}
