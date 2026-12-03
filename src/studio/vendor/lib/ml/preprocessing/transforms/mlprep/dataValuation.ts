import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; k: number; }
interface State { valueScores: number[]; }

function l2Dist(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return Math.sqrt(d);
}

const dataValuation: Transform<Params, State> = {
  id: "data-valuation",
  name: "Data Valuation (KNN Shapley)",
  category: "mlprep",
  priority: 6,
  description: "Compute a per-sample data Shapley value approximation via KNN influence scores.",
  workerRequired: true,
  trainingOnly: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Feature columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      k: { type: "number", label: "KNN k value", minimum: 1, default: 10 },
    },
    required: ["k"],
  },

  fit(df: DataFrame, params: Params): State {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    const numCols = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const targetCol = targetColName ? df.columns.find(c => c.name === targetColName) : null;

    const n = df.rowCount;
    const getFeats = (i: number) => numCols.map(c => Number(c.values[i] ?? 0));
    const k = Math.min(params.k ?? 10, n - 1);

    const valueScores = new Array(n).fill(0);

    // KNN Data Shapley: leave-one-out approximation
    // For each sample i, find its k-NN excluding itself; score = whether i's label matches its NN
    if (targetCol) {
      for (let i = 0; i < n; i++) {
        const fi = getFeats(i);
        const dists: { j: number; d: number }[] = [];
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          dists.push({ j, d: l2Dist(fi, getFeats(j)) });
        }
        dists.sort((a, b) => a.d - b.d);
        const neighbors = dists.slice(0, k);
        let correctMatches = 0;
        for (const { j } of neighbors) {
          if (targetCol.values[j] === targetCol.values[i]) correctMatches++;
        }
        // Shapley recurrence: weighted contribution
        let shapley = 0;
        for (let t = 0; t < k; t++) {
          const { j } = neighbors[t];
          const indicator = targetCol.values[j] === targetCol.values[i] ? 1 : 0;
          shapley += (indicator - shapley) / (t + 1);
        }
        valueScores[i] = shapley;
      }
    } else {
      // Without labels, use density-based value: inverse average distance to k-NN
      for (let i = 0; i < n; i++) {
        const fi = getFeats(i);
        const dists: number[] = [];
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          dists.push(l2Dist(fi, getFeats(j)));
        }
        dists.sort((a, b) => a - b);
        const avgDist = dists.slice(0, k).reduce((a, b) => a + b, 0) / k;
        valueScores[i] = avgDist > 0 ? 1 / avgDist : 0;
      }
    }

    return { valueScores };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (!state.valueScores.length) return { df, diagnostics: ["data-valuation: no-op at inference"] };

    return {
      df: {
        ...df,
        columns: [...df.columns, { name: "data_value", type: "float64", values: state.valueScores }],
      },
      diagnostics: [`Added data_value column (KNN Shapley) for ${state.valueScores.length} samples`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(dataValuation);
export { dataValuation };
