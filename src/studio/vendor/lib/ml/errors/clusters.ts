// Failure clusters: group the evaluated rows by what the model "sees" (its penultimate-layer embedding, or for a classical model the standardised
// input features) and rank the groups by how often the model is wrong in them. A cluster the model fails in far more often than elsewhere is a kind of
// input it cannot handle ("dark, low-contrast images").
//
// The clusters come from k-means on the full embedding, with k from 2 to 10 chosen by the best silhouette (ties go to the smaller k). Silhouette is
// quadratic in the rows, so it is measured on a seeded sample of at most `silhouetteRows`; the final k-means runs on every row (up to `maxRows`).
// Any 2-D map drawn of the embedding is for display only: it never decides a cluster.

import { kmeans, silhouette } from "../clustering";
import { makeRandom } from "../explain/random";
import { wilsonInterval } from "@/lib/stats/nonparametric";
import { isWrong, type FeatureColumn, type RowPredictions } from "./types";

export interface ClusterOptions {
  seed?: number;
  minK?: number;
  maxK?: number;
  /** Rows clustered at most; more are sampled (seeded). Default 20,000. */
  maxRows?: number;
  /** Rows the silhouette is measured on. Default 1,500. */
  silhouetteRows?: number;
  /** Examples listed per cluster. Default 6. */
  examples?: number;
}

export interface FailureCluster {
  id: number;
  size: number;
  /** Wrong rows (classification). */
  errors: number;
  errorRate: number;
  interval: [number, number];
  /** Error rate of all the clustered rows, for comparison. */
  overallErrorRate: number;
  /** Class mix of the cluster against all rows: shares that differ most first. */
  classMix: { label: string; share: number; overall: number }[];
  /** Features that most set the cluster apart (standardised difference of means), largest first. Empty without features. */
  distinguishing: { feature: string; difference: number }[];
  /** Indexes into the predictions of rows closest to the cluster's centre. */
  examples: number[];
  /** The most common mix-up inside the cluster. */
  commonConfusion: { actual: string; predicted: string; count: number } | null;
}

export interface ClusterResult {
  k: number;
  /** Silhouette of the chosen k (on the sample). */
  silhouette: number | null;
  /** Rows clustered, and rows in the evaluation: they differ when a sample was clustered. */
  rowsClustered: number;
  rowsAvailable: number;
  /** Clusters, the most error-prone first. */
  clusters: FailureCluster[];
  /** The cluster of each clustered row: `at` indexes into the predictions, `cluster` is a `FailureCluster.id`. */
  assignments: { at: number; cluster: number }[];
}

/** Subtracts each column's mean and divides by its standard deviation (a constant column becomes zeros). */
export function standardise(points: readonly (readonly number[])[]): number[][] {
  const dims = points[0]?.length ?? 0;
  const mean = new Array<number>(dims).fill(0);
  for (const p of points) for (let d = 0; d < dims; d++) mean[d] += p[d];
  for (let d = 0; d < dims; d++) mean[d] /= points.length || 1;
  const sd = new Array<number>(dims).fill(0);
  for (const p of points) for (let d = 0; d < dims; d++) sd[d] += (p[d] - mean[d]) ** 2;
  for (let d = 0; d < dims; d++) sd[d] = Math.sqrt(sd[d] / (points.length || 1)) || 1;
  return points.map((p) => p.map((v, d) => (v - mean[d]) / sd[d]));
}

function sampleIndexes(n: number, count: number, seed: number): number[] {
  if (n <= count) return Array.from({ length: n }, (_, i) => i);
  const random = makeRandom(seed);
  const pool = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > n - 1 - count; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(n - count).sort((a, b) => a - b);
}

/** Clusters the rows' embeddings and ranks the clusters by error. `embeddings[i]` belongs to row `i` of the predictions. Null when there are too few rows. */
export function clusterFailures(p: RowPredictions, embeddings: readonly (readonly number[])[], features: readonly FeatureColumn[] = [], options: ClusterOptions = {}): ClusterResult | null {
  if (p.task !== "classification" || embeddings.length !== p.actual.length) return null;
  const seed = options.seed ?? 1;
  const minK = Math.max(2, options.minK ?? 2);
  const maxK = options.maxK ?? 10;
  const rowsAvailable = embeddings.length;
  const used = sampleIndexes(rowsAvailable, options.maxRows ?? 20_000, seed);
  if (used.length < minK * 10) return null;
  const points = standardise(used.map((i) => embeddings[i]));
  const sample = sampleIndexes(points.length, options.silhouetteRows ?? 1500, seed + 1);
  const samplePoints = sample.map((i) => points[i]);

  let best: { k: number; score: number } | null = null;
  for (let k = minK; k <= Math.min(maxK, Math.floor(used.length / 5)); k++) {
    const fit = kmeans(samplePoints, k, { seed, restarts: 5 });
    const score = silhouette(samplePoints, fit.labels);
    if (score === null) continue;
    // A larger k must win by a real margin: ties and near-ties keep the smaller k.
    if (!best || score > best.score + 1e-9) best = { k, score };
  }
  if (!best) return null;
  const fit = kmeans(points, best.k, { seed, restarts: 10 });

  const errors = used.map((i) => (isWrong(p, i) ? 1 : 0));
  const overallErrorRate = errors.reduce<number>((a, b) => a + b, 0) / used.length;
  const classCount = p.classes.length;
  const overallMix = new Array<number>(classCount).fill(0);
  used.forEach((i) => overallMix[p.actual[i]]++);

  const featureStats = features
    .filter((f) => f.kind === "numeric" && f.values.length === rowsAvailable)
    .map((f) => {
      const values = used.map((i) => (typeof f.values[i] === "number" ? (f.values[i] as number) : Number.NaN));
      const finite = values.filter(Number.isFinite);
      const mean = finite.reduce((a, b) => a + b, 0) / (finite.length || 1);
      const sd = Math.sqrt(finite.reduce((a, b) => a + (b - mean) ** 2, 0) / (finite.length || 1)) || 1;
      return { name: f.name, values, mean, sd };
    });

  const clusters: FailureCluster[] = [];
  for (let c = 0; c < best.k; c++) {
    const members = fit.labels.map((label, row) => (label === c ? row : -1)).filter((row) => row >= 0);
    if (members.length === 0) continue;
    const wrong = members.reduce((s, row) => s + errors[row], 0);
    const mix = new Array<number>(classCount).fill(0);
    const confusions = new Map<string, number>();
    for (const row of members) {
      const at = used[row];
      mix[p.actual[at]]++;
      if (isWrong(p, at)) confusions.set(`${p.actual[at]}>${p.predicted[at]}`, (confusions.get(`${p.actual[at]}>${p.predicted[at]}`) ?? 0) + 1);
    }
    const topConfusion = [...confusions.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    const centre = fit.centroids[c];
    const closest = members
      .map((row) => [row, points[row].reduce((s, v, d) => s + (v - centre[d]) ** 2, 0)] as const)
      .sort((a, b) => a[1] - b[1] || a[0] - b[0])
      .slice(0, options.examples ?? 6)
      .map(([row]) => used[row]);
    const distinguishing = featureStats
      .map((f) => {
        const inside = members.map((row) => f.values[row]).filter(Number.isFinite);
        if (inside.length === 0) return { feature: f.name, difference: 0 };
        return { feature: f.name, difference: (inside.reduce((a, b) => a + b, 0) / inside.length - f.mean) / f.sd };
      })
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || (a.feature < b.feature ? -1 : 1))
      .slice(0, 3);
    clusters.push({
      id: c,
      size: members.length,
      errors: wrong,
      errorRate: wrong / members.length,
      interval: wilsonInterval(wrong, members.length),
      overallErrorRate,
      classMix: p.classes
        .map((label, k) => ({ label, share: mix[k] / members.length, overall: overallMix[k] / used.length }))
        .sort((a, b) => Math.abs(b.share - b.overall) - Math.abs(a.share - a.overall))
        .slice(0, 3),
      distinguishing,
      examples: closest,
      commonConfusion: topConfusion ? { actual: p.classes[Number(topConfusion[0].split(">")[0])], predicted: p.classes[Number(topConfusion[0].split(">")[1])], count: topConfusion[1] } : null,
    });
  }
  clusters.sort((a, b) => b.errorRate - a.errorRate || b.size - a.size || a.id - b.id);
  return { k: best.k, silhouette: best.score, rowsClustered: used.length, rowsAvailable, clusters, assignments: fit.labels.map((cluster, row) => ({ at: used[row], cluster })) };
}
