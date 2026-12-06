// How alike texts are: TF-IDF vectors compared by cosine similarity (1 identical, 0 nothing in common), the nearest other text to each one, and groups of near-duplicates joined by a similarity threshold.

import { cleanTokensEach, type CleanOptions } from "./tokenize";
import type { StopLanguage } from "./stopwords";

export interface Vectors {
  vocabulary: string[];
  /** Sparse rows: [term index, weight] sorted by term, each scaled to length 1. */
  rows: [number, number][][];
}

/** How the texts are cleaned into words (the desktop splits the texts it cannot send to Rust the same way). */
export const similarityCleaning = (language?: StopLanguage | null): CleanOptions => ({ stopwords: language ?? null, minLength: 1 });

/** TF-IDF vectors (smooth idf, raw term counts, rows scaled to length 1 — scikit-learn's TfidfVectorizer defaults). */
export function tfidfVectors(texts: readonly string[], options: { language?: StopLanguage | null } = {}): Vectors {
  const clean = similarityCleaning(options.language);
  const docs = [...cleanTokensEach(texts, clean)];
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const vocabulary = [...df.keys()].sort();
  const index = new Map(vocabulary.map((w, i) => [w, i]));
  const N = docs.length;
  const rows = docs.map((d) => {
    const tf = new Map<number, number>();
    for (const w of d) tf.set(index.get(w) as number, (tf.get(index.get(w) as number) ?? 0) + 1);
    const entries = [...tf.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => [i, c * (Math.log((1 + N) / (1 + (df.get(vocabulary[i]) as number))) + 1)] as [number, number]);
    const length = Math.sqrt(entries.reduce((s, [, v]) => s + v * v, 0));
    return length > 0 ? entries.map(([i, v]) => [i, v / length] as [number, number]) : entries;
  });
  return { vocabulary, rows };
}

export function cosine(a: readonly [number, number][], b: readonly [number, number][]): number {
  let i = 0;
  let j = 0;
  let dot = 0;
  while (i < a.length && j < b.length) {
    if (a[i][0] === b[j][0]) dot += a[i++][1] * b[j++][1];
    else if (a[i][0] < b[j][0]) i++;
    else j++;
  }
  return dot;
}

export interface Similarity {
  /** The most similar other text, or −1 when there is none (an empty text). */
  nearest: number[];
  similarity: number[];
  /** A group number (from 1) for every text; texts in a chain of similarity above the threshold share one, a text alone has its own. */
  group: number[];
  groupSize: number[];
}

export function similarity(texts: readonly string[], threshold: number, options: { language?: StopLanguage | null } = {}): Similarity {
  const { rows } = tfidfVectors(texts, options);
  const n = rows.length;
  const nearest = new Array<number>(n).fill(-1);
  const best = new Array<number>(n).fill(0);
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const s = cosine(rows[a], rows[b]);
      if (s > best[a] || (nearest[a] < 0 && s >= best[a])) {
        best[a] = s;
        nearest[a] = b;
      }
      if (s > best[b] || (nearest[b] < 0 && s >= best[b])) {
        best[b] = s;
        nearest[b] = a;
      }
      if (s >= threshold) parent[find(a)] = find(b);
    }
  }
  const ids = new Map<number, number>();
  const group = parent.map((_, i) => {
    const root = find(i);
    if (!ids.has(root)) ids.set(root, ids.size + 1);
    return ids.get(root) as number;
  });
  const sizes = new Map<number, number>();
  group.forEach((g) => sizes.set(g, (sizes.get(g) ?? 0) + 1));
  return { nearest, similarity: best, group, groupSize: group.map((g) => sizes.get(g) as number) };
}
