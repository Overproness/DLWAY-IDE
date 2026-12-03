import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { levenshtein } from "../../stringDistance";

interface Params {
  columns?: string[];
  threshold: number;   // max edit distance for grouping
  maxUniqueValues: number;
}
interface State { clusterMaps: Record<string, Record<string, string>>; }

/** Union-Find for clustering. */
class UnionFind {
  private parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(x: number): number {
    while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]]; x = this.parent[x]; }
    return x;
  }
  union(x: number, y: number): void { this.parent[this.find(x)] = this.find(y); }
}

const fuzzyCluster: Transform<Params, State> = {
  id: "fuzzy-cluster",
  name: "Fuzzy String Clustering",
  category: "cleaning",
  priority: 8,
  description: "Group spelling variations of the same value using Levenshtein distance.",
  workerRequired: true,  // O(V² × L²) for large unique sets
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "String columns", default: [], columnRole: "input", acceptedColumnTypes: ["string"] },
      threshold: { type: "number", label: "Max edit distance", minimum: 1, maximum: 10, default: 2 },
      maxUniqueValues: { type: "number", label: "Max unique values to cluster", minimum: 10, maximum: 2000, default: 500 },
    },
    required: ["threshold"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string");
    const clusterMaps: Record<string, Record<string, string>> = {};
    for (const col of targets) {
      const unique = [...new Set(col.values.filter(v => v != null && v !== "").map(String))];
      const truncated = unique.slice(0, params.maxUniqueValues);
      const uf = new UnionFind(truncated.length);
      const idx = new Map(truncated.map((s, i) => [s, i]));
      for (let i = 0; i < truncated.length; i++) {
        for (let j = i + 1; j < truncated.length; j++) {
          if (levenshtein(truncated[i], truncated[j]) <= params.threshold) {
            uf.union(i, j);
          }
        }
      }
      // Build frequency map for choosing canonical labels
      const freq = new Map<string, number>();
      for (const v of col.values) { if (v != null) freq.set(String(v), (freq.get(String(v)) ?? 0) + 1); }
      // Per cluster, pick most frequent member as canonical
      const clusterCanonical = new Map<number, string>();
      for (const s of truncated) {
        const root = uf.find(idx.get(s)!);
        const existing = clusterCanonical.get(root);
        if (!existing || (freq.get(s) ?? 0) > (freq.get(existing) ?? 0)) {
          clusterCanonical.set(root, s);
        }
      }
      const map: Record<string, string> = {};
      for (const s of truncated) {
        const canonical = clusterCanonical.get(uf.find(idx.get(s)!)) ?? s;
        if (canonical !== s) map[s] = canonical;
      }
      if (Object.keys(map).length > 0) clusterMaps[col.name] = map;
    }
    return { clusterMaps };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let replaced = 0;
    const columns = df.columns.map(col => {
      const map = state.clusterMaps[col.name];
      if (!map) return col;
      const values = col.values.map(v => {
        if (v == null) return v;
        const s = String(v);
        if (map[s]) { replaced++; return map[s]; }
        return v;
      });
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Normalized ${replaced} values across ${Object.keys(state.clusterMaps).length} columns`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(fuzzyCluster);
export { fuzzyCluster };
