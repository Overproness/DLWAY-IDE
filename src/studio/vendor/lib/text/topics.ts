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

/** `documents`: each as its list of words (already cleaned). Words that occur fewer than `minCount` times in all are left out. */
export function fitLda(documents: readonly (readonly string[])[], options: LdaOptions & { minCount?: number } = { topics: 5 }): TopicModel {
  const K = Math.max(1, Math.trunc(options.topics));
  const alpha = options.alpha ?? 50 / K / 10; // a modest prior: documents lean towards few topics
  const beta = options.beta ?? 0.01;
  const iterations = options.iterations ?? 200;
  const random = makeRandom(options.seed ?? 42);
  const counts = new Map<string, number>();
  for (const d of documents) for (const w of d) counts.set(w, (counts.get(w) ?? 0) + 1);
  const vocabulary = [...counts.entries()].filter(([, c]) => c >= (options.minCount ?? 1)).map(([w]) => w).sort();
  const index = new Map(vocabulary.map((w, i) => [w, i]));
  const V = vocabulary.length;
  const docs = documents.map((d) => d.filter((w) => index.has(w)).map((w) => index.get(w) as number));
  const topicOf = docs.map((d) => d.map(() => Math.floor(random() * K)));
  const nDocTopic = docs.map(() => new Array<number>(K).fill(0));
  const nTopicWord = Array.from({ length: K }, () => new Array<number>(V).fill(0));
  const nTopic = new Array<number>(K).fill(0);
  docs.forEach((d, i) => d.forEach((w, n) => {
    const z = topicOf[i][n];
    nDocTopic[i][z]++;
    nTopicWord[z][w]++;
    nTopic[z]++;
  }));
  const weights = new Array<number>(K);
  for (let it = 0; it < iterations; it++) {
    docs.forEach((d, i) => d.forEach((w, n) => {
      const z = topicOf[i][n];
      nDocTopic[i][z]--;
      nTopicWord[z][w]--;
      nTopic[z]--;
      let total = 0;
      for (let k = 0; k < K; k++) {
        total += (nDocTopic[i][k] + alpha) * ((nTopicWord[k][w] + beta) / (nTopic[k] + V * beta));
        weights[k] = total;
      }
      let r = random() * total;
      let next = 0;
      while (next < K - 1 && r > weights[next]) next++;
      topicOf[i][n] = next;
      nDocTopic[i][next]++;
      nTopicWord[next][w]++;
      nTopic[next]++;
    }));
  }
  const topicWord = nTopicWord.map((row, k) => row.map((c) => (c + beta) / (nTopic[k] + V * beta)));
  const docTopic = nDocTopic.map((row, i) => row.map((c) => (c + alpha) / (docs[i].length + K * alpha)));
  let logLikelihood = 0;
  docs.forEach((d, i) => d.forEach((w) => {
    let p = 0;
    for (let k = 0; k < K; k++) p += docTopic[i][k] * topicWord[k][w];
    logLikelihood += Math.log(p);
  }));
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
