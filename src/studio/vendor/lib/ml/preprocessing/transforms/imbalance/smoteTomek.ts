import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { smote, makeLcg } from "./smote";

interface Params { k: number; targetRatio: number; randomSeed: number; }
interface State { smoteState: ReturnType<typeof smote.fit>; }

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return Math.sqrt(d);
}

const smoteTomek: Transform<Params, State> = {
  id: "smote-tomek",
  name: "SMOTE-Tomek Hybrid",
  category: "imbalance",
  priority: 7,
  description: "SMOTE oversampling followed by Tomek link cleaning to remove borderline majority-class samples.",
  workerRequired: true,
  trainingOnly: true,
  resamplesRows: true,
  paramsSchema: {
    properties: {
      k: { type: "number", label: "SMOTE k neighbors", minimum: 1, default: 5 },
      targetRatio: { type: "number", label: "Target minority/majority ratio", minimum: 0.01, maximum: 1, default: 1.0 },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    return { smoteState: smote.fit(df, params) };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    // Step 1: Apply SMOTE
    const smoteResult = smote.transform(df, params, state.smoteState);
    const oversampledDf = smoteResult.df;

    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName) return { df: oversampledDf, diagnostics: [...smoteResult.diagnostics, "Tomek: no target column"] };

    const targetCol = oversampledDf.columns.find(c => c.name === targetColName);
    if (!targetCol) return { df: oversampledDf, diagnostics: smoteResult.diagnostics };

    // Step 2: Tomek link removal — majority-class member of each Tomek link
    const numCols = oversampledDf.columns.filter(c => c.type === "float64" || c.type === "int64");
    const getFeats = (i: number) => numCols.map(c => Number(c.values[i] ?? 0));
    const labels = targetCol.values;
    const n = oversampledDf.rowCount;

    const toRemove = new Set<number>();
    for (let i = 0; i < n; i++) {
      let minDist = Infinity, nn_i = -1;
      const fi = getFeats(i);
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const d = l2Dist(fi, getFeats(j));
        if (d < minDist) { minDist = d; nn_i = j; }
      }
      if (nn_i < 0) continue;
      // Check if mutual nearest neighbors with different labels → Tomek link
      let minDist2 = Infinity, nn_j = -1;
      const fj = getFeats(nn_i);
      for (let k = 0; k < n; k++) {
        if (k === nn_i) continue;
        const d = l2Dist(fj, getFeats(k));
        if (d < minDist2) { minDist2 = d; nn_j = k; }
      }
      if (nn_j === i && labels[i] !== labels[nn_i]) {
        // Tomek link: remove majority-class member
        if (labels[i] !== state.smoteState.minorityClass) toRemove.add(i);
        else toRemove.add(nn_i);
      }
    }

    const keepIndices = Array.from({ length: n }, (_, i) => i).filter(i => !toRemove.has(i));
    const cleanedCols = oversampledDf.columns.map(col => ({ ...col, values: keepIndices.map(i => col.values[i]) }));

    return {
      df: { ...oversampledDf, columns: cleanedCols, rowCount: keepIndices.length },
      diagnostics: [...smoteResult.diagnostics, `Tomek: removed ${toRemove.size} borderline samples`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(smoteTomek);
export { smoteTomek };
