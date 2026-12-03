import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { smote } from "./smote";

interface Params { k: number; targetRatio: number; ennK: number; randomSeed: number; }
interface State { smoteState: ReturnType<typeof smote.fit>; ennK: number; }

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return d;
}

const smoteEnn: Transform<Params, State> = {
  id: "smote-enn",
  name: "SMOTE-ENN Hybrid",
  category: "imbalance",
  priority: 7,
  description: "SMOTE oversampling followed by Edited Nearest Neighbors cleaning.",
  workerRequired: true,
  trainingOnly: true,
  resamplesRows: true,
  paramsSchema: {
    properties: {
      k: { type: "number", label: "SMOTE k neighbors", minimum: 1, default: 5 },
      targetRatio: { type: "number", label: "Target minority/majority ratio", minimum: 0.01, maximum: 1, default: 1.0 },
      ennK: { type: "number", label: "ENN k neighbors", minimum: 1, default: 3 },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    return { smoteState: smote.fit(df, params), ennK: params.ennK ?? 3 };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    // Step 1: SMOTE
    const smoteResult = smote.transform(df, params, state.smoteState);
    const osdf = smoteResult.df;

    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName) return { df: osdf, diagnostics: [...smoteResult.diagnostics, "ENN: no target column"] };

    const targetCol = osdf.columns.find(c => c.name === targetColName);
    if (!targetCol) return { df: osdf, diagnostics: smoteResult.diagnostics };

    // Step 2: ENN cleaning — remove samples whose majority-vote k-NN label differs from true label
    const numCols = osdf.columns.filter(c => c.type === "float64" || c.type === "int64");
    const getFeats = (i: number) => numCols.map(c => Number(c.values[i] ?? 0));
    const labels = targetCol.values;
    const n = osdf.rowCount;
    const ennK = state.ennK;
    const toRemove = new Set<number>();

    for (let i = 0; i < n; i++) {
      const fi = getFeats(i);
      const dists: { j: number; d: number }[] = [];
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        dists.push({ j, d: l2Dist(fi, getFeats(j)) });
      }
      dists.sort((a, b) => a.d - b.d);
      const neighbors = dists.slice(0, ennK);
      // Majority vote among k neighbors
      const vote = new Map<unknown, number>();
      for (const { j } of neighbors) vote.set(labels[j], (vote.get(labels[j]) ?? 0) + 1);
      let bestLabel: unknown = null;
      let bestCount = 0;
      for (const [lbl, cnt] of vote) { if (cnt > bestCount) { bestCount = cnt; bestLabel = lbl; } }
      if (bestLabel !== labels[i]) toRemove.add(i);
    }

    const keepIndices = Array.from({ length: n }, (_, i) => i).filter(i => !toRemove.has(i));
    const cleanedCols = osdf.columns.map(col => ({ ...col, values: keepIndices.map(i => col.values[i]) }));

    return {
      df: { ...osdf, columns: cleanedCols, rowCount: keepIndices.length },
      diagnostics: [...smoteResult.diagnostics, `ENN: removed ${toRemove.size} noisy samples`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(smoteEnn);
export { smoteEnn };
