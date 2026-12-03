// Splitting text: into words (with a dictionary for Chinese and Japanese, which have no spaces), into sentences (not fooled by "Dr." or "5 p.m."), and into n-grams, with the cleaning steps text mining starts with: lower case, no punctuation,
// no numbers, no words that are too short, no stop words, and the Porter stem.

import { stopwordSet, type StopLanguage } from "./stopwords";
import { porterStem } from "./porter";

const ABBREVIATIONS = new Set(["dr", "mr", "mrs", "ms", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "p.m", "a.m", "inc", "ltd", "co", "no", "fig", "approx", "mt"]);

/** Words as written, in order, without punctuation. Chinese and Japanese are segmented by the platform's dictionary. */
export function words(text: string, locale = "und"): string[] {
  const segmenter = new Intl.Segmenter(locale, { granularity: "word" });
  const out: string[] = [];
  for (const s of segmenter.segment(text)) if (s.isWordLike) out.push(s.segment);
  return out;
}

/** Sentences, with the full stop of an abbreviation (Dr., 5 p.m.) kept inside its sentence. */
export function sentences(text: string, locale = "und"): string[] {
  const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
  const raw = [...segmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);
  const out: string[] = [];
  for (const piece of raw) {
    const previous = out[out.length - 1];
    const lastWord = previous ? /([\p{L}.]+)\.\s*$/u.exec(previous)?.[1]?.toLowerCase() : undefined;
    if (previous && lastWord && ABBREVIATIONS.has(lastWord) && !/[!?]$/.test(previous)) out[out.length - 1] = `${previous} ${piece}`;
    else out.push(piece);
  }
  return out;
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

/** Words after the cleaning steps asked for. Apostrophes stay inside a word (don't), and are dropped from its ends. */
export function cleanTokens(text: string, options: CleanOptions = {}): string[] {
  const lowercase = options.lowercase !== false;
  const stop = options.stopwords ? stopwordSet(options.stopwords) : null;
  const extra = new Set((options.extraStopwords ?? []).map((w) => w.toLowerCase()));
  const out: string[] = [];
  for (let w of words(text, options.locale)) {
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

/** Runs of `n` consecutive tokens, joined by a space. */
export function ngrams(tokens: readonly string[], n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(" "));
  return out;
}
