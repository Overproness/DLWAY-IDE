// Topic modelling by latent Dirichlet allocation (Blei, Ng & Jordan 2003), fitted by collapsed Gibbs sampling (Griffiths & Steyvers 2004): every word of every document is given a topic, over and over, in proportion to
// how much the document likes that topic and how much the topic likes the word. Seeded, so the same texts and seed give the same topics.

import { makeRandom } from "../ml/explain/random";

export interface TopicModel {
  topics: number;
  vocabulary: string[];
  /** topicWord[k][w]: the probability of word w in topic k. */
  topicWord: number[][];
  /** docTopic[d][k]: the share of document d about topic k. */
  docTopic: number[][];
  /** The log-likelihood of the words given the final assignments (higher is better; compare models of the same texts). */
  logLikelihood: number;
}

export interface LdaOptions {
  topics: number;
  alpha?: number;
  beta?: number;
  iterations?: number;
  seed?: number;
}

/** The words of many documents as numbers: each distinct word once, and every document's words as ids into that list, one document after another in one array. */
export interface LdaCorpus {
  /** Every distinct word, in the order it was first met. */
  words: string[];
  /** The documents' words as ids into `words`. */
  ids: Int32Array;
  /** Document d's words are `ids[offsets[d]]` up to (not including) `ids[offsets[d + 1]]`. */
  offsets: Int32Array;
}

/**
 * Collects documents as they are made, a word at a time into one array of ids, instead of holding a list of strings for every document: a million short
 * reviews are 12 million words, which as strings take several times what the numbers do.
 */
export class LdaCorpusBuilder {
  private readonly index = new Map<string, number>();
  private readonly words: string[] = [];
  private ids = new Int32Array(1 << 16);
  private length = 0;
  private offsets = new Int32Array(1 << 12);
  private documents = 0;

  /** The next document, as its words in order. */
  add(document: readonly string[]): void {
    if (this.length + document.length > this.ids.length) {
      const grown = new Int32Array(Math.max(this.ids.length * 2, this.length + document.length));
      grown.set(this.ids.subarray(0, this.length));
      this.ids = grown;
    }
    for (const w of document) {
      let id = this.index.get(w);
      if (id === undefined) {
        id = this.words.length;
        this.index.set(w, id);
        this.words.push(w);
      }
      this.ids[this.length++] = id;
    }
    if (this.documents + 2 > this.offsets.length) {
      const grown = new Int32Array(this.offsets.length * 2);
      grown.set(this.offsets.subarray(0, this.documents + 1));
      this.offsets = grown;
    }
    this.offsets[++this.documents] = this.length;
  }

  build(): LdaCorpus {
    return { words: this.words, ids: this.ids.slice(0, this.length), offsets: this.offsets.slice(0, this.documents + 1) };
  }
}

/** `documents`: each as its list of words (already cleaned). Words that occur fewer than `minCount` times in all are left out. */
export function fitLda(documents: readonly (readonly string[])[], options: LdaOptions & { minCount?: number } = { topics: 5 }): TopicModel {
  const builder = new LdaCorpusBuilder();
  for (const d of documents) builder.add(d);
  return fitLdaCorpus(builder.build(), options);
}

/** `fitLda` over documents already collected as numbers (`LdaCorpusBuilder`). The same model for the same documents and options, in a good deal less memory. */
export function fitLdaCorpus(corpus: LdaCorpus, options: LdaOptions & { minCount?: number } = { topics: 5 }): TopicModel {
  const K = Math.max(1, Math.trunc(options.topics));
  const alpha = options.alpha ?? 50 / K / 10; // a modest prior: documents lean towards few topics
  const beta = options.beta ?? 0.01;
  const iterations = options.iterations ?? 200;
  const random = makeRandom(options.seed ?? 42);
  const minCount = options.minCount ?? 1;
  const D = corpus.offsets.length - 1;
  // The words that occur often enough, in alphabetical order; a word's number in that list is what the model counts by.
  const occurrences = new Int32Array(corpus.words.length);
  for (let t = 0; t < corpus.ids.length; t++) occurrences[corpus.ids[t]]++;
  const kept: number[] = [];
  for (let id = 0; id < corpus.words.length; id++) if (occurrences[id] >= minCount) kept.push(id);
  // Distinct words, so the order is the one `Array.prototype.sort` gives strings (by UTF-16 code unit).
  kept.sort((a, b) => (corpus.words[a] < corpus.words[b] ? -1 : 1));
  const vocabulary = kept.map((id) => corpus.words[id]);
  const V = vocabulary.length;
  const slot = new Int32Array(corpus.words.length).fill(-1);
  kept.forEach((id, i) => (slot[id] = i));
  // The documents' words left once the rare ones are out, in one array with the start of each document.
  const words = new Int32Array(corpus.ids.length);
  const starts = new Int32Array(D + 1);
  let N = 0;
  for (let d = 0; d < D; d++) {
    for (let t = corpus.offsets[d]; t < corpus.offsets[d + 1]; t++) {
      const w = slot[corpus.ids[t]];
      if (w >= 0) words[N++] = w;
    }
    starts[d + 1] = N;
  }
  const topicOf = new Int32Array(N);
  for (let t = 0; t < N; t++) topicOf[t] = Math.floor(random() * K);
  const nDocTopic = new Int32Array(D * K);
  const nTopicWord = new Int32Array(K * V);
  const nTopic = new Int32Array(K);
  for (let d = 0; d < D; d++) {
    for (let t = starts[d]; t < starts[d + 1]; t++) {
      const z = topicOf[t];
      nDocTopic[d * K + z]++;
      nTopicWord[z * V + words[t]]++;
      nTopic[z]++;
    }
  }
  const weights = new Float64Array(K);
  for (let it = 0; it < iterations; it++) {
    for (let d = 0; d < D; d++) {
      const base = d * K;
      for (let t = starts[d]; t < starts[d + 1]; t++) {
        const w = words[t];
        const z = topicOf[t];
        nDocTopic[base + z]--;
        nTopicWord[z * V + w]--;
        nTopic[z]--;
        let total = 0;
        for (let k = 0; k < K; k++) {
          total += (nDocTopic[base + k] + alpha) * ((nTopicWord[k * V + w] + beta) / (nTopic[k] + V * beta));
          weights[k] = total;
        }
        const r = random() * total;
        let next = 0;
        while (next < K - 1 && r > weights[next]) next++;
        topicOf[t] = next;
        nDocTopic[base + next]++;
        nTopicWord[next * V + w]++;
        nTopic[next]++;
      }
    }
  }
  const topicWord = Array.from({ length: K }, (_, k) => {
    const row = new Array<number>(V);
    for (let w = 0; w < V; w++) row[w] = (nTopicWord[k * V + w] + beta) / (nTopic[k] + V * beta);
    return row;
  });
  const docTopic: number[][] = new Array(D);
  for (let d = 0; d < D; d++) {
    const row = new Array<number>(K);
    for (let k = 0; k < K; k++) row[k] = (nDocTopic[d * K + k] + alpha) / (starts[d + 1] - starts[d] + K * alpha);
    docTopic[d] = row;
  }
  let logLikelihood = 0;
  for (let d = 0; d < D; d++) {
    for (let t = starts[d]; t < starts[d + 1]; t++) {
      let p = 0;
      for (let k = 0; k < K; k++) p += docTopic[d][k] * topicWord[k][words[t]];
      logLikelihood += Math.log(p);
    }
  }
  return { topics: K, vocabulary, topicWord, docTopic, logLikelihood };
}

/** The `count` most probable words of each topic. */
export function topWords(model: TopicModel, count = 10): { word: string; probability: number }[][] {
  return model.topicWord.map((row) => row.map((p, w) => ({ word: model.vocabulary[w], probability: p })).sort((a, b) => b.probability - a.probability || (a.word < b.word ? -1 : 1)).slice(0, count));
}

/** The topic shares of a new document under a fitted model (a few passes of folding in). */
export function inferTopics(model: TopicModel, words: readonly string[], options: { alpha?: number; iterations?: number; seed?: number } = {}): number[] {
  const K = model.topics;
  const alpha = options.alpha ?? 50 / K / 10;
  const index = new Map(model.vocabulary.map((w, i) => [w, i]));
  const ids = words.filter((w) => index.has(w)).map((w) => index.get(w) as number);
  if (ids.length === 0) return new Array<number>(K).fill(1 / K);
  const random = makeRandom(options.seed ?? 42);
  const z = ids.map(() => Math.floor(random() * K));
  const n = new Array<number>(K).fill(0);
  z.forEach((t) => n[t]++);
  for (let it = 0; it < (options.iterations ?? 50); it++) {
    ids.forEach((w, i) => {
      n[z[i]]--;
      let total = 0;
      const cum = new Array<number>(K);
      for (let k = 0; k < K; k++) {
        total += (n[k] + alpha) * model.topicWord[k][w];
        cum[k] = total;
      }
      const r = random() * total;
      let next = 0;
      while (next < K - 1 && r > cum[next]) next++;
      z[i] = next;
      n[next]++;
    });
  }
  return n.map((c) => (c + alpha) / (ids.length + K * alpha));
}
