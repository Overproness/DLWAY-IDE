// Splitting text: into words (with a dictionary for Chinese and Japanese, which have no spaces), into sentences (not fooled by "Dr." or "5 p.m."), and into n-grams, with the cleaning steps text mining starts with: lower case, no punctuation,
// no numbers, no words that are too short, no stop words, and the Porter stem.

import { stopwordSet, type StopLanguage } from "./stopwords";
import { porterStem } from "./porter";

const ABBREVIATIONS = new Set(["dr", "mr", "mrs", "ms", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "p.m", "a.m", "inc", "ltd", "co", "no", "fig", "approx", "mt"]);

// One segmenter for each locale and granularity, kept: making one is the dearest part of segmenting a short text (a million reviews took three times as long,
// and held more memory, with a new one for each).
const SEGMENTERS = new Map<string, Intl.Segmenter>();
function segmenterFor(locale: string, granularity: "word" | "sentence"): Intl.Segmenter {
  const key = `${granularity}|${locale}`;
  let segmenter = SEGMENTERS.get(key);
  if (segmenter === undefined) {
    segmenter = new Intl.Segmenter(locale, { granularity });
    SEGMENTERS.set(key, segmenter);
  }
  return segmenter;
}

/** Words as written, in order, without punctuation. Chinese and Japanese are segmented by the platform's dictionary. */
export function words(text: string, locale = "und"): string[] {
  const out: string[] = [];
  for (const s of segmenterFor(locale, "word").segment(text)) if (s.isWordLike) out.push(s.segment);
  return out;
}

// A column of texts is cut a chunk at a time, in one pass over the texts joined with a paragraph separator, not one `segment()` call a text. Every call makes native objects (a
// copy of the platform's break iterator and of the text) that the page's garbage collector hardly feels, so over a million short reviews the renderer held 5 to 9 GB of them
// while the JavaScript heap stayed under 1 GB, and a second step could end the window (docs/mvs/spikes.md, "Where the page's memory goes"). The separator is a break in every
// rule of Unicode's word and sentence cutting (UAX #29: the word rules 3a and 3b, the sentence rule 4, and no rule looks across it), so each text is cut as it is alone;
// `__tests__/text/cutEach.test.ts` holds that to cutting each alone, over random texts of every script with marks, joiners, lone surrogates and line breaks.
const CHUNK_TEXTS = 500;
const CHUNK_CHARACTERS = 200_000;
const SEPARATOR = "\u2029";

/** A column of texts: a missing cell (null, undefined) has no words. */
export type TextColumn = ArrayLike<string | null | undefined>;

/** For each text, the pieces of it the segmenter finds that `keep` accepts (as the pieces' text), in order. */
function* cutEach(texts: TextColumn, locale: string, granularity: "word" | "sentence", keep: (piece: Intl.SegmentData) => boolean): Generator<string[]> {
  const segmenter = segmenterFor(locale, granularity);
  for (let from = 0; from < texts.length; ) {
    let to = from;
    let characters = 0;
    const starts: number[] = [];
    const parts: string[] = [];
    while (to < texts.length && to - from < CHUNK_TEXTS && (to === from || characters < CHUNK_CHARACTERS)) {
      const text = texts[to] ?? "";
      starts.push(characters);
      parts.push(text);
      characters += text.length + 1;
      to++;
    }
    const lists: string[][] = starts.map(() => []);
    let k = 0;
    for (const piece of segmenter.segment(parts.join(SEPARATOR))) {
      while (k + 1 < starts.length && piece.index >= starts[k + 1]) k++;
      if (keep(piece)) lists[k].push(piece.segment);
    }
    yield* lists;
    from = to;
  }
}

/** `words` of each text of a column, in order, cut a chunk of texts at a time (the same words; far less memory over a large column). */
export function wordsEach(texts: TextColumn, locale = "und"): Generator<string[]> {
  return cutEach(texts, locale, "word", (piece) => piece.isWordLike === true);
}

/** The sentences of a text from its pieces: trimmed, with the full stop of an abbreviation (Dr., 5 p.m.) kept inside its sentence. */
function joinAbbreviations(pieces: readonly string[]): string[] {
  const raw = pieces.map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const piece of raw) {
    const previous = out[out.length - 1];
    const lastWord = previous ? /([\p{L}.]+)\.\s*$/u.exec(previous)?.[1]?.toLowerCase() : undefined;
    if (previous && lastWord && ABBREVIATIONS.has(lastWord) && !/[!?]$/.test(previous)) out[out.length - 1] = `${previous} ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Sentences, with the full stop of an abbreviation (Dr., 5 p.m.) kept inside its sentence. */
export function sentences(text: string, locale = "und"): string[] {
  return joinAbbreviations([...segmenterFor(locale, "sentence").segment(text)].map((s) => s.segment));
}

/** `sentences` of each text of a column, in order, cut a chunk of texts at a time (the same sentences; far less memory over a large column). */
export function* sentencesEach(texts: TextColumn, locale = "und"): Generator<string[]> {
  for (const pieces of cutEach(texts, locale, "sentence", () => true)) yield joinAbbreviations(pieces);
}

export interface CleanOptions {
  lowercase?: boolean;
  removeNumbers?: boolean;
  /** Words shorter than this are dropped. */
  minLength?: number;
  stopwords?: StopLanguage | null;
  extraStopwords?: readonly string[];
  /** English only. */
  stem?: boolean;
  locale?: string;
}

const NUMERIC = /^[\p{N}.,%/:-]+$/u;

/** The cleaning steps asked for, applied to a text's words. */
function cleanWords(found: readonly string[], options: CleanOptions, lowercase: boolean, stop: ReadonlySet<string> | null, extra: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let w of found) {
    if (lowercase) w = w.toLowerCase();
    w = w.replace(/^['’]+|['’]+$/g, "");
    if (w === "") continue;
    if (options.removeNumbers && NUMERIC.test(w)) continue;
    if (options.minLength && Array.from(w).length < options.minLength) continue;
    const key = w.toLowerCase().replace(/’/g, "'");
    if (stop?.has(key) || extra.has(key)) continue;
    out.push(options.stem ? porterStem(w) : w);
  }
  return out;
}

/** Words after the cleaning steps asked for. Apostrophes stay inside a word (don't), and are dropped from its ends. */
export function cleanTokens(text: string, options: CleanOptions = {}): string[] {
  const stop = options.stopwords ? stopwordSet(options.stopwords) : null;
  const extra = new Set((options.extraStopwords ?? []).map((w) => w.toLowerCase()));
  return cleanWords(words(text, options.locale), options, options.lowercase !== false, stop, extra);
}

/** `cleanTokens` of each text of a column, in order, cut a chunk of texts at a time (the same tokens; far less memory over a large column). */
export function* cleanTokensEach(texts: TextColumn, options: CleanOptions = {}): Generator<string[]> {
  const stop = options.stopwords ? stopwordSet(options.stopwords) : null;
  const extra = new Set((options.extraStopwords ?? []).map((w) => w.toLowerCase()));
  const lowercase = options.lowercase !== false;
  for (const found of wordsEach(texts, options.locale)) yield cleanWords(found, options, lowercase, stop, extra);
}

/** Runs of `n` consecutive tokens, joined by a space. */
export function ngrams(tokens: readonly string[], n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(" "));
  return out;
}
