import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { makeLcg } from "./smote";

interface Params { targetRatio: number; randomSeed: number; }
interface State { majorityClass: string | number; targetCount: number; }

const randomUndersample: Transform<Params, State> = {
  id: "random-undersample",
  name: "Random Under-Sampling",
  category: "imbalance",
  priority: 8,
  description: "Randomly remove majority-class rows until the target class ratio is reached.",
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
    if (!targetColName) return { majorityClass: "", targetCount: 0 };
    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { majorityClass: "", targetCount: 0 };

    const classCounts = new Map<string | number, number>();
    for (const v of targetCol.values) {
      if (v == null) continue;
      classCounts.set(v as string | number, (classCounts.get(v as string | number) ?? 0) + 1);
    }
    let majClass: string | number = "";
    let majCount = 0;
    let minCount = Infinity;
    for (const [cls, cnt] of classCounts) {
      if (cnt > majCount) { majCount = cnt; majClass = cls; }
      if (cnt < minCount) minCount = cnt;
    }
    return { majorityClass: majClass, targetCount: Math.round(minCount / (params.targetRatio ?? 1.0)) };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    if (!targetColName || !state.targetCount) return { df, diagnostics: ["random-undersample: no-op at inference"] };

    const targetCol = df.columns.find(c => c.name === targetColName);
    if (!targetCol) return { df, diagnostics: [`Target column "${targetColName}" not found`] };

    const majIndices: number[] = [];
    const otherIndices: number[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      (targetCol.values[i] === state.majorityClass ? majIndices : otherIndices).push(i);
    }

    const rng = makeLcg(params.randomSeed ?? 42);
    // Fisher-Yates shuffle then slice
    for (let i = majIndices.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [majIndices[i], majIndices[j]] = [majIndices[j], majIndices[i]];
    }
    const kept = majIndices.slice(0, state.targetCount);
    const keptSet = new Set([...kept, ...otherIndices]);
    const keepIndices = Array.from({ length: df.rowCount }, (_, i) => i).filter(i => keptSet.has(i));
    keepIndices.sort((a, b) => a - b);

    const newColumns = df.columns.map(col => ({ ...col, values: keepIndices.map(i => col.values[i]) }));
    const removed = df.rowCount - keepIndices.length;

    return {
      df: { ...df, columns: newColumns, rowCount: keepIndices.length },
      diagnostics: [`Removed ${removed} majority-class (${String(state.majorityClass)}) rows`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(randomUndersample);
export { randomUndersample };
