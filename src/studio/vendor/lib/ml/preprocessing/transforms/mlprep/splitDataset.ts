import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { makeLcg } from "../imbalance/smote";

type SplitMode = "random" | "stratified" | "sequential";
interface Params { trainFraction: number; valFraction: number; testFraction: number; splitMode: SplitMode; randomSeed: number; }
interface State { trainIndices: number[]; valIndices: number[]; testIndices: number[]; }

const splitDataset: Transform<Params, State> = {
  id: "split-dataset",
  name: "Dataset Split (Train / Val / Test)",
  category: "mlprep",
  priority: 9,
  description: "Assign each row to a train, validation, or test split, random, stratified by target column, or sequential (no shuffling, for time-series data).",
  workerRequired: false,
  trainingOnly: true,
  // Not offered in any palette: Data Hub assigns train / validation / test, and a split made in two places drifts apart. A recipe that already
  // contains this step, and the Pipelines "Split dataset" step, still run it by id.
  surfaces: [],
  paramsSchema: {
    properties: {
      trainFraction: { type: "number", label: "Train fraction", minimum: 0.01, maximum: 0.99, default: 0.7 },
      valFraction: { type: "number", label: "Validation fraction", minimum: 0, maximum: 0.99, default: 0.15 },
      testFraction: { type: "number", label: "Test fraction", minimum: 0, maximum: 0.99, default: 0.15 },
      splitMode: {
        type: "select", label: "Split mode", enum: ["random", "stratified", "sequential"], default: "random",
        description: "Random: shuffle then split. Stratified: shuffle within each target-class group so class proportions are preserved. Sequential: no shuffling, takes rows in their existing order (first N rows = train, next = val, rest = test), for time-series data where a random split would leak future rows into training.",
      },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
    required: ["trainFraction"],
  },

  fit(df: DataFrame, params: Params): State {
    const rng = makeLcg(params.randomSeed ?? 42);
    const train = params.trainFraction ?? 0.7;
    const val = params.valFraction ?? 0.15;
    const n = df.rowCount;
    const splitMode = params.splitMode ?? "random";

    const shuffle = (arr: number[]) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };

    if (splitMode === "sequential") {
      // No shuffling — preserves row order, so a "train" fraction is always the EARLIEST rows.
      // This is the only mode safe for time-series data: a random or stratified split would let
      // future rows leak into the training set, which a model would never legitimately see at
      // prediction time.
      const t = Math.round(n * train);
      const v = Math.round(n * val);
      const allIndices = Array.from({ length: n }, (_, i) => i);
      return { trainIndices: allIndices.slice(0, t), valIndices: allIndices.slice(t, t + v), testIndices: allIndices.slice(t + v) };
    }

    if (splitMode === "stratified") {
      const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
      const targetCol = targetColName ? df.columns.find(c => c.name === targetColName) : null;
      if (targetCol) {
        // Group by class, shuffle each group, then split proportionally
        const groups = new Map<unknown, number[]>();
        for (let i = 0; i < n; i++) {
          const cls = targetCol.values[i];
          if (!groups.has(cls)) groups.set(cls, []);
          groups.get(cls)!.push(i);
        }
        const trainIdx: number[] = [], valIdx: number[] = [], testIdx: number[] = [];
        for (const grp of groups.values()) {
          shuffle(grp);
          const t = Math.round(grp.length * train);
          const v = Math.round(grp.length * val);
          trainIdx.push(...grp.slice(0, t));
          valIdx.push(...grp.slice(t, t + v));
          testIdx.push(...grp.slice(t + v));
        }
        return { trainIndices: trainIdx, valIndices: valIdx, testIndices: testIdx };
      }
    }

    const indices = shuffle(Array.from({ length: n }, (_, i) => i));
    const t = Math.round(n * train);
    const v = Math.round(n * val);
    return { trainIndices: indices.slice(0, t), valIndices: indices.slice(t, t + v), testIndices: indices.slice(t + v) };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (!state.trainIndices.length) return { df, diagnostics: ["split-dataset: no-op at inference"] };

    const splitCol = new Array<string | null>(df.rowCount).fill(null);
    for (const i of state.trainIndices) splitCol[i] = "train";
    for (const i of state.valIndices) splitCol[i] = "val";
    for (const i of state.testIndices) splitCol[i] = "test";

    return {
      df: { ...df, columns: [...df.columns, { name: "split", type: "string", values: splitCol }] },
      diagnostics: [`Split: train=${state.trainIndices.length}, val=${state.valIndices.length}, test=${state.testIndices.length}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(splitDataset);
export { splitDataset };
