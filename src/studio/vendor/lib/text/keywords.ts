// Keywords and phrases: RAKE (Rose, Engel, Cramer & Cowley 2010: candidate phrases are the runs of words between stop words and punctuation, scored by how often their words occur and how many words they sit with), the most
// frequent n-grams, and a chi-squared score of how much a term goes with one class of document.

import { chiSquareIndependence } from "../stats/tests";
import { cleanTokensEach, ngrams, type CleanOptions } from "./tokenize";
import { stopwordSet, type StopLanguage } from "./stopwords";

export interface RakePhrase {
  phrase: string;
  score: number;
  /** How many times the phrase occurs in the text. */
  count: number;
}

const RAKE_BREAKS = /[.!?,;:\n\r()"“”]+|\s[-–—]\s/;

/** The phrases of one text (the runs of words between stop words and punctuation), each handed to `visit`. */
function eachRakePhrase(text: string, stop: ReadonlySet<string>, minLength: number, visit: (phrase: string[]) => void): void {
  // Sentence and clause breaks split a phrase, as do stop words.
  for (const part of text.toLowerCase().split(RAKE_BREAKS)) {
    let current: string[] = [];
    for (const raw of part.split(/\s+/)) {
      const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (w === "" || stop.has(w) || /^\p{N}+([.,]\p{N}+)?$/u.test(w) || w.length < minLength) {
        if (current.length) visit(current);
        current = [];
      } else current.push(w);
    }
    if (current.length) visit(current);
  }
}

/**
 * RAKE phrases of a whole set of texts, as if they were one text (`rake(texts.join(".\n"))`: a full stop and a new line end every phrase), best score first.
 * The words' counts are added up text by text and each distinct phrase is kept once with its count, so a column of a million texts holds its distinct phrases,
 * not every phrase of every text.
 */
export function rakeCorpus(texts: readonly string[], options: { language?: StopLanguage; minLength?: number; maxWords?: number } = {}): RakePhrase[] {
  const stop = stopwordSet(options.language ?? "en");
  const maxWords = options.maxWords ?? 4;
  const minLength = options.minLength ?? 1;
  const frequency = new Map<string, number>();
  const degree = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const text of texts) {
    eachRakePhrase(text, stop, minLength, (phrase) => {
      for (const w of phrase) {
        frequency.set(w, (frequency.get(w) ?? 0) + 1);
        degree.set(w, (degree.get(w) ?? 0) + phrase.length - 1);
      }
      if (phrase.length > maxWords) return;
      const key = phrase.join(" ");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
  }
  // The degree of a word counts itself too: deg(w) = (the words it sits with) + freq(w).
  const wordScore = (w: string): number => ((degree.get(w) ?? 0) + (frequency.get(w) ?? 0)) / (frequency.get(w) ?? 1);
  const scored: RakePhrase[] = [];
  for (const [key, count] of counts) scored.push({ phrase: key, score: key.split(" ").reduce((sum, w) => sum + wordScore(w), 0), count });
  return scored.sort((a, b) => b.score - a.score || b.count - a.count || (a.phrase < b.phrase ? -1 : 1));
}

/** RAKE phrases of one text or a whole corpus (join the texts), best score first. */
export function rake(text: string, options: { language?: StopLanguage; minLength?: number; maxWords?: number } = {}): RakePhrase[] {
  return rakeCorpus([text], options);
}

export interface NgramCount {
  ngram: string;
  count: number;
  /** Documents it occurs in. */
  documents: number;
}

/** How topNgrams cleans each text into its words (the desktop splits the texts it cannot send to Rust the same way). */
export const ngramCleaning = (n: number, language?: StopLanguage | null): CleanOptions => ({ stopwords: n === 1 ? language ?? null : null, removeNumbers: true, minLength: 2 });

/** The most frequent n-grams of a set of texts, after the cleaning steps given. */
export function topNgrams(texts: readonly string[], n: number, options: { language?: StopLanguage | null; limit?: number; minCount?: number } = {}): NgramCount[] {
  // `last` is the last document the n-gram was counted in: the texts are read in order, so that is enough to count each document once.
  const counts = new Map<string, { count: number; documents: number; last: number }>();
  const clean = ngramCleaning(n, options.language);
  let d = -1;
  for (const tokens of cleanTokensEach(texts, clean)) {
    d++;
    for (const g of ngrams(tokens, n)) {
      const c = counts.get(g);
      if (c === undefined) counts.set(g, { count: 1, documents: 1, last: d });
      else {
        c.count++;
        if (c.last !== d) {
          c.last = d;
          c.documents++;
        }
      }
    }
  }
  return [...counts.entries()]
    .map(([ngram, c]) => ({ ngram, count: c.count, documents: c.documents }))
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

/** How chiSquareTerms cleans each text into its words (the desktop splits the texts it cannot send to Rust the same way). */
export const chiSquareCleaning = (language?: StopLanguage | null): CleanOptions => ({ stopwords: language ?? null, removeNumbers: true, minLength: 2 });

/** Up to this many classes, chiSquareTerms counts documents in a table; with more it keeps each term's list of documents. */
const DENSE_CLASSES = 64;

/** Terms ranked by the chi-squared statistic of "the document has the term" against "the document is in this class" (a 2 × 2 table per term and class, no continuity correction). */
export function chiSquareTerms(texts: readonly string[], labels: readonly string[], options: { language?: StopLanguage | null; minDocuments?: number; limit?: number } = {}): TermAssociation[] {
  const clean = chiSquareCleaning(options.language);
  const classes = [...new Set(labels)];
  const classIndex = new Map(classes.map((c, k) => [c, k]));
  const K = classes.length;
  // Per term (numbered in the order each is first met): its number of documents, and its documents in each class. A few classes: one growing table of K counts
  // a term. Many (a column of ids chosen as the label): that table would be bigger than the documents themselves, so each term keeps its list of documents.
  const dense = K <= DENSE_CLASSES;
  const termIds = new Map<string, number>();
  let termDocuments = new Int32Array(dense ? 1024 : 0);
  let termClassDocuments = new Int32Array(dense ? 1024 * Math.max(K, 1) : 0);
  const termDocumentLists: number[][] = [];
  let d = -1;
  for (const tokens of cleanTokensEach(texts, clean)) {
    d++;
    const k = classIndex.get(labels[d]);
    for (const t of new Set(tokens)) {
      let id = termIds.get(t);
      if (id === undefined) {
        id = termIds.size;
        termIds.set(t, id);
        if (!dense) termDocumentLists.push([]);
        else if (id >= termDocuments.length) {
          const grown = new Int32Array(termDocuments.length * 2);
          grown.set(termDocuments);
          termDocuments = grown;
          const grownClasses = new Int32Array(termClassDocuments.length * 2);
          grownClasses.set(termClassDocuments);
          termClassDocuments = grownClasses;
        }
      }
      if (!dense) termDocumentLists[id].push(d);
      else {
        termDocuments[id]++;
        if (k !== undefined) termClassDocuments[id * K + k]++;
      }
    }
  }
  const n = texts.length;
  const classSize = new Array<number>(K).fill(0);
  const classOf = new Int32Array(dense ? 0 : n).fill(-1);
  labels.forEach((label, d) => {
    const k = classIndex.get(label);
    if (k === undefined) return;
    classSize[k]++;
    if (!dense && d < n) classOf[d] = k;
  });
  const counts = new Int32Array(dense ? 0 : K);
  const out: TermAssociation[] = [];
  for (const [term, id] of termIds) {
    const list = dense ? null : termDocumentLists[id];
    const documents = list ? list.length : termDocuments[id];
    if (documents < (options.minDocuments ?? 2)) continue;
    if (list) for (const d of list) if (classOf[d] >= 0) counts[classOf[d]]++;
    let best: TermAssociation | null = null;
    for (let k = 0; k < K; k++) {
      const a = list ? counts[k] : termClassDocuments[id * K + k]; // term, class
      const b = documents - a; // term, other class
      const cc = classSize[k] - a; // no term, class
      const dd = n - documents - cc; // no term, other
      if (a + b === 0 || cc + dd === 0 || a + cc === 0 || b + dd === 0) continue;
      const r = chiSquareIndependence([[a, b], [cc, dd]]);
      // Only a term that goes with the class more than chance (not one that avoids it).
      if (a / (a + b) <= classSize[k] / n) continue;
      if (!best || r.chiSquare > best.chiSquare) best = { term, class: classes[k], chiSquare: r.chiSquare, p: r.p, precision: a / documents };
    }
    if (list) for (const d of list) if (classOf[d] >= 0) counts[classOf[d]] = 0;
    if (best) out.push(best);
  }
  return out.sort((x, y) => y.chiSquare - x.chiSquare || (x.term < y.term ? -1 : 1)).slice(0, options.limit ?? 50);
}
