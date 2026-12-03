import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { makeLcg } from "../imbalance/smote";

interface Params { columns?: string[]; k: number; maxIter: number; randomSeed: number; }
interface State { centroids: number[][]; columnNames: string[]; }

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return Math.sqrt(d);
}

const clusterFeatures: Transform<Params, State> = {
  id: "cluster-features",
  name: "Cluster Distance Features (K-Means)",
  category: "featureEngineering",
  priority: 7,
  description: "Fit K-Means clusters and add distance-to-centroid and cluster-label columns.",
  workerRequired: true,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      k: { type: "number", label: "Number of clusters (K)", minimum: 2, default: 8 },
      maxIter: { type: "number", label: "Max K-Means iterations", minimum: 1, default: 100 },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
    required: ["k"],
  },

  fit(df: DataFrame, params: Params): State {
    const cols = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const colNames = cols.map(c => c.name);
    const n = df.rowCount;
    const k = Math.min(params.k ?? 8, n);
    const maxIter = params.maxIter ?? 100;
    const rng = makeLcg(params.randomSeed ?? 42);
    const getFeats = (i: number) => cols.map(c => Number(c.values[i] ?? 0));

    // K-Means++ initialization
    const centroids: number[][] = [];
    const firstIdx = Math.floor(rng() * n);
    centroids.push(getFeats(firstIdx));

    while (centroids.length < k) {
      // Compute min distance² to nearest centroid for each point
      const dists = Array.from({ length: n }, (_, i) => {
        const fi = getFeats(i);
        return Math.min(...centroids.map(c => {
          let d = 0;
          for (let j = 0; j < fi.length; j++) d += (fi[j] - c[j]) ** 2;
          return d;
        }));
      });
      const total = dists.reduce((a, b) => a + b, 0);
      let r = rng() * total;
      let chosen = 0;
      for (let i = 0; i < n; i++) { r -= dists[i]; if (r <= 0) { chosen = i; break; } }
      centroids.push(getFeats(chosen));
    }

    // K-Means iteration
    for (let iter = 0; iter < maxIter; iter++) {
      const sums = Array.from({ length: k }, () => new Array(cols.length).fill(0));
      const counts = new Array(k).fill(0);

      for (let i = 0; i < n; i++) {
        const fi = getFeats(i);
        let minD = Infinity, bestC = 0;
        for (let c = 0; c < k; c++) {
          const d = l2Dist(fi, centroids[c]);
          if (d < minD) { minD = d; bestC = c; }
        }
        counts[bestC]++;
        for (let j = 0; j < cols.length; j++) sums[bestC][j] += fi[j];
      }

      let moved = 0;
      for (let c = 0; c < k; c++) {
        if (counts[c] === 0) continue;
        const newCentroid = sums[c].map(s => s / counts[c]);
        moved += l2Dist(newCentroid, centroids[c]);
        centroids[c] = newCentroid;
      }
      if (moved < 1e-6) break;
    }

    return { centroids, columnNames: colNames };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const { centroids, columnNames } = state;
    const k = centroids.length;
    const cols = df.columns.filter(c => columnNames.includes(c.name));
    const getFeats = (i: number) => cols.map(c => Number(c.values[i] ?? 0));
    const n = df.rowCount;

    const distArrays: number[][] = Array.from({ length: k }, () => new Array(n).fill(0));
    const labels: number[] = new Array(n).fill(0);

    for (let i = 0; i < n; i++) {
      const fi = getFeats(i);
      let minD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = l2Dist(fi, centroids[c]);
        distArrays[c][i] = d;
        if (d < minD) { minD = d; labels[i] = c; }
      }
    }

    const newCols = [...df.columns];
    for (let c = 0; c < k; c++) {
      newCols.push({ name: `cluster_dist_${c}`, type: "float64", values: distArrays[c] });
    }
    newCols.push({ name: "cluster_label", type: "int64", values: labels });

    return {
      df: { ...df, columns: newCols },
      diagnostics: [`K-Means k=${k}: added ${k} distance columns + cluster_label`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `k=${state.centroids.length} centroids on [${state.columnNames.join(", ")}]`;
  },
};

registerTransform(clusterFeatures);
export { clusterFeatures };
