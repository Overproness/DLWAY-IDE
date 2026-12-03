// Keywords and phrases: RAKE (Rose, Engel, Cramer & Cowley 2010: candidate phrases are the runs of words between stop words and punctuation, scored by how often their words occur and how many words they sit with), the most
// frequent n-grams, and a chi-squared score of how much a term goes with one class of document.

import { chiSquareIndependence } from "../stats/tests";
import { cleanTokens, ngrams } from "./tokenize";
import { stopwordSet, type StopLanguage } from "./stopwords";

export interface RakePhrase {
  phrase: string;
  score: number;
  /** How many times the phrase occurs in the text. */
  count: number;
}

/** RAKE phrases of one text or a whole corpus (join the texts), best score first. */
export function rake(text: string, options: { language?: StopLanguage; minLength?: number; maxWords?: number } = {}): RakePhrase[] {
  const stop = stopwordSet(options.language ?? "en");
  const maxWords = options.maxWords ?? 4;
  const phrases: string[][] = [];
  // Sentence and clause breaks split a phrase, as do stop words.
  for (const part of text.toLowerCase().split(/[.!?,;:\n\r()"“”]+|\s[-–—]\s/)) {
    let current: string[] = [];
    for (const raw of part.split(/\s+/)) {
      const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (w === "" || stop.has(w) || /^\p{N}+([.,]\p{N}+)?$/u.test(w) || w.length < (options.minLength ?? 1)) {
        if (current.length) phrases.push(current);
        current = [];
      } else current.push(w);
    }
    if (current.length) phrases.push(current);
  }
  const frequency = new Map<string, number>();
  const degree = new Map<string, number>();
  for (const phrase of phrases) {
    for (const w of phrase) {
      frequency.set(w, (frequency.get(w) ?? 0) + 1);
      degree.set(w, (degree.get(w) ?? 0) + phrase.length - 1);
    }
  }
  // The degree of a word counts itself too: deg(w) = (the words it sits with) + freq(w).
  const wordScore = (w: string): number => ((degree.get(w) ?? 0) + (frequency.get(w) ?? 0)) / (frequency.get(w) ?? 1);
  const scored = new Map<string, RakePhrase>();
  for (const phrase of phrases) {
    if (phrase.length > maxWords) continue;
    const key = phrase.join(" ");
    const existing = scored.get(key);
    if (existing) existing.count++;
    else scored.set(key, { phrase: key, score: phrase.reduce((s, w) => s + wordScore(w), 0), count: 1 });
  }
  return [...scored.values()].sort((a, b) => b.score - a.score || b.count - a.count || (a.phrase < b.phrase ? -1 : 1));
}

export interface NgramCount {
  ngram: string;
  count: number;
  /** Documents it occurs in. */
  documents: number;
}

/** The most frequent n-grams of a set of texts, after the cleaning steps given. */
export function topNgrams(texts: readonly string[], n: number, options: { language?: StopLanguage | null; limit?: number; minCount?: number } = {}): NgramCount[] {
  const counts = new Map<string, { count: number; docs: Set<number> }>();
  texts.forEach((text, d) => {
    const tokens = cleanTokens(text, { stopwords: n === 1 ? options.language ?? null : null, removeNumbers: true, minLength: 2 });
    for (const g of ngrams(tokens, n)) {
      const c = counts.get(g) ?? { count: 0, docs: new Set<number>() };
      c.count++;
      c.docs.add(d);
      counts.set(g, c);
    }
  });
  return [...counts.entries()]
    .map(([ngram, c]) => ({ ngram, count: c.count, documents: c.docs.size }))
    .filter((c) => c.count >= (options.minCount ?? 1))
    .sort((a, b) => b.count - a.count || (a.ngram < b.ngram ? -1 : 1))
    .slice(0, options.limit ?? 50);
}

export interface TermAssociation {
  term: string;
  /** The class the term goes with most (more often than chance in its documents). */
  class: string;
  chiSquare: number;
  p: number;
  /** Documents of that class with the term / documents with the term. */
  precision: number;
}

/** Terms ranked by the chi-squared statistic of "the document has the term" against "the document is in this class" (a 2 × 2 table per term and class, no continuity correction). */
export function chiSquareTerms(texts: readonly string[], labels: readonly string[], options: { language?: StopLanguage | null; minDocuments?: number; limit?: number } = {}): TermAssociation[] {
  const classes = [...new Set(labels)];
  const termDocs = new Map<string, Set<number>>();
  texts.forEach((text, d) => {
    for (const t of new Set(cleanTokens(text, { stopwords: options.language ?? null, removeNumbers: true, minLength: 2 }))) {
      const s = termDocs.get(t) ?? new Set<number>();
      s.add(d);
      termDocs.set(t, s);
    }
  });
  const n = texts.length;
  const classSize = new Map(classes.map((c) => [c, labels.filter((l) => l === c).length]));
  const out: TermAssociation[] = [];
  for (const [term, docs] of termDocs) {
    if (docs.size < (options.minDocuments ?? 2)) continue;
    let best: TermAssociation | null = null;
    for (const c of classes) {
      const a = [...docs].filter((d) => labels[d] === c).length; // term, class
      const b = docs.size - a; // term, other class
      const cc = (classSize.get(c) as number) - a; // no term, class
      const dd = n - docs.size - cc; // no term, other
      if (a + b === 0 || cc + dd === 0 || a + cc === 0 || b + dd === 0) continue;
      const r = chiSquareIndependence([[a, b], [cc, dd]]);
      // Only a term that goes with the class more than chance (not one that avoids it).
      if (a / (a + b) <= (classSize.get(c) as number) / n) continue;
      if (!best || r.chiSquare > best.chiSquare) best = { term, class: c, chiSquare: r.chiSquare, p: r.p, precision: a / docs.size };
    }
    if (best) out.push(best);
  }
  return out.sort((x, y) => y.chiSquare - x.chiSquare || (x.term < y.term ? -1 : 1)).slice(0, options.limit ?? 50);
}
