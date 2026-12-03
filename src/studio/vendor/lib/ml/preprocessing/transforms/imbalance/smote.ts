import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { k: number; targetRatio: number; randomSeed: number; }
interface State { minorityClass: string | number; syntheticCount: number; kValue: number; }

function makeLcg(seed: number) {
  let s = seed | 0;
  return () => { s = Math.imul(1664525, s) + 1013904223 | 0; return (s >>> 0) / 4294967296; };
}

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return Math.sqrt(d);
}

const smote: Transform<Params, State> = {
  id: "smote",
  name: "SMOTE Oversampling",
  category: "imbalance",
  priority: 9,
  description: "Synthetic Minority Over-sampling Technique: generates synthetic minority-class samples.",
  workerRequired: true,
  trainingOnly: true,
  resamplesRows: true,
  paramsSchema: {
    properties: {
      k: { type: "number", label: "K nearest neighbors", minimum: 1, default: 5 },
      targetRatio: { type: "number", label: "Target minority/majority ratio", minimum: 0.01, maximum: 1, default: 1.0 },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
    required: [],
  },

  fit(df: DataFrame, params: Params): State {
    // Identify target column via pipeline (injected as _targetColumn in params)
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName) return { minorityClass: "", syntheticCount: 0, kValue: params.k ?? 5 };

    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { minorityClass: "", syntheticCount: 0, kValue: params.k ?? 5 };

    // Count class frequencies
    const classCounts = new Map<string | number, number>();
    for (const v of targetCol.values) {
      if (v == null) continue;
      const key = v as string | number;
      classCounts.set(key, (classCounts.get(key) ?? 0) + 1);
    }
    let minorityClass: string | number = "";
    let minorityCount = Infinity;
    let majorityCount = 0;
    for (const [cls, cnt] of classCounts) {
      if (cnt < minorityCount) { minorityCount = cnt; minorityClass = cls; }
      if (cnt > majorityCount) majorityCount = cnt;
    }

    const targetCount = Math.round(majorityCount * (params.targetRatio ?? 1.0));
    const syntheticCount = Math.max(0, targetCount - minorityCount);

    return { minorityClass, syntheticCount, kValue: params.k ?? 5 };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName || !state.syntheticCount || state.syntheticCount <= 0) {
      return { df, diagnostics: ["SMOTE: trainingOnly no-op at inference"] };
    }

    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { df, diagnostics: [`SMOTE: target column "${targetColName}" not found`] };

    const numericCols = df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const minorityIndices: number[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      if (targetCol.values[i] === state.minorityClass) minorityIndices.push(i);
    }

    if (minorityIndices.length < 2) return { df, diagnostics: ["SMOTE: fewer than 2 minority samples"] };

    // Extract minority feature matrix
    const getFeatures = (idx: number): number[] => numericCols.map(c => Number(c.values[idx] ?? 0));
    const rng = makeLcg(params.randomSeed ?? 42);
    const k = Math.min(state.kValue, minorityIndices.length - 1);

    // For each minority sample, find k nearest neighbors
    const synRows: Record<string, (number | string | boolean | null)[]> = {};
    for (const col of df.columns) synRows[col.name] = [];

    let generated = 0;
    while (generated < state.syntheticCount) {
      const srcIdxPos = Math.floor(rng() * minorityIndices.length);
      const srcIdx = minorityIndices[srcIdxPos];
      const srcFeat = getFeatures(srcIdx);

      // Find k nearest minority neighbors by L2 distance
      const dists = minorityIndices
        .filter(i => i !== srcIdx)
        .map(i => ({ i, d: l2Dist(srcFeat, getFeatures(i)) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, k);

      const neighbor = dists[Math.floor(rng() * dists.length)];
      const neighborFeat = getFeatures(neighbor.i);
      const alpha = rng();

      // Build synthetic row
      for (const col of df.columns) {
        if (col.name === targetColName) { synRows[col.name].push(state.minorityClass); continue; }
        const ncol = numericCols.find(c => c.name === col.name);
        if (ncol) {
          const v1 = Number(col.values[srcIdx] ?? 0);
          const v2 = Number(col.values[neighbor.i] ?? 0);
          synRows[col.name].push(v1 + alpha * (v2 - v1));
        } else {
          synRows[col.name].push(col.values[srcIdx]);
        }
      }
      generated++;
    }

    const newColumns = df.columns.map(col => ({
      ...col,
      values: [...col.values, ...synRows[col.name]],
    }));

    return {
      df: { ...df, columns: newColumns, rowCount: df.rowCount + generated },
      diagnostics: [`SMOTE: generated ${generated} synthetic ${String(state.minorityClass)} samples`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(smote);
export { smote, makeLcg };
