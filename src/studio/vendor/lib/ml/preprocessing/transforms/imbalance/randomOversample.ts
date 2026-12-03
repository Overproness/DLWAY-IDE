import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { makeLcg } from "./smote";

interface Params { targetRatio: number; randomSeed: number; }
interface State { minorityClass: string | number; targetCount: number; }

const randomOversample: Transform<Params, State> = {
  id: "random-oversample",
  name: "Random Over-Sampling",
  category: "imbalance",
  priority: 8,
  description: "Randomly duplicate minority-class rows until the target class ratio is reached.",
  workerRequired: false,
  trainingOnly: true,
  resamplesRows: true,
  paramsSchema: {
    properties: {
      targetRatio: { type: "number", label: "Target minority/majority ratio", minimum: 0.01, maximum: 1, default: 1.0 },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName) return { minorityClass: "", targetCount: 0 };
    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { minorityClass: "", targetCount: 0 };

    const classCounts = new Map<string | number, number>();
    for (const v of targetCol.values) {
      if (v == null) continue;
      classCounts.set(v as string | number, (classCounts.get(v as string | number) ?? 0) + 1);
    }
    let minClass: string | number = "";
    let minCount = Infinity;
    let maxCount = 0;
    for (const [cls, cnt] of classCounts) {
      if (cnt < minCount) { minCount = cnt; minClass = cls; }
      if (cnt > maxCount) maxCount = cnt;
    }
    return { minorityClass: minClass, targetCount: Math.round(maxCount * (params.targetRatio ?? 1.0)) };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName || !state.targetCount) return { df, diagnostics: ["random-oversample: no-op at inference"] };

    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { df, diagnostics: [`Target column "${targetColName}" not found`] };

    const minIndices: number[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      if (targetCol.values[i] === state.minorityClass) minIndices.push(i);
    }

    const needed = state.targetCount - minIndices.length;
    if (needed <= 0) return { df, diagnostics: ["random-oversample: minority already at target ratio"] };

    const rng = makeLcg(params.randomSeed ?? 42);
    const dupIndices: number[] = [];
    for (let i = 0; i < needed; i++) {
      dupIndices.push(minIndices[Math.floor(rng() * minIndices.length)]);
    }

    const newColumns = df.columns.map(col => ({
      ...col,
      values: [...col.values, ...dupIndices.map(i => col.values[i])],
    }));

    return {
      df: { ...df, columns: newColumns, rowCount: df.rowCount + needed },
      diagnostics: [`Duplicated ${needed} minority-class (${String(state.minorityClass)}) rows`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(randomOversample);
export { randomOversample };
