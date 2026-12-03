import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; withMean?: boolean; withStd?: boolean; }
interface State { params: Record<string, { mean: number; std: number; zeroVariance?: boolean }>; }

/** Welford's numerically stable single-pass mean and variance. */
function welford(vals: number[]): { mean: number; std: number } {
  let mean = 0, M2 = 0, n = 0;
  for (const v of vals) {
    n++;
    const delta = v - mean;
    mean += delta / n;
    M2 += delta * (v - mean);
  }
  const std = n > 1 ? Math.sqrt(M2 / (n - 1)) : 0;
  return { mean, std };
}

const zScore: Transform<Params, State> = {
  id: "z-score-standardization",
  name: "Z-Score Standardization",
  category: "scaling",
  priority: 10,
  description: "Scale features to zero mean and unit variance. Essential for gradient-based learners.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      withMean: { type: "boolean", label: "Center to zero mean", default: true },
      withStd: { type: "boolean", label: "Scale to unit variance", default: true },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const withMean = params.withMean ?? true;
    const withStd = params.withStd ?? true;
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const fitParams: State["params"] = {};
    for (const col of targets) {
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (nums.length === 0) continue;
      const { mean, std } = welford(nums);
      fitParams[col.name] = {
        mean: withMean ? mean : 0,
        std: withStd ? (std === 0 ? 1 : std) : 1,
        zeroVariance: withStd && std === 0,
      };
    }
    return { params: fitParams };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const columns = df.columns.map(col => {
      const p = state.params[col.name];
      if (!p) return col;
      if (p.zeroVariance) diagnostics.push(`"${col.name}": zero variance, std set to 1`);
      const values = col.values.map(v => {
        if (v == null || typeof v !== "number") return v;
        return (v - p.mean) / p.std;
      });
      return { ...col, values };
    });
    if (diagnostics.length === 0) diagnostics.push(`Standardized ${Object.keys(state.params).length} columns`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return Object.entries(state.params)
      .slice(0, 3)
      .map(([k, v]) => `${k}(μ=${v.mean.toFixed(3)},σ=${v.std.toFixed(3)})`)
      .join(", ") + (Object.keys(state.params).length > 3 ? "…" : "");
  },
};

registerTransform(zScore);
export { zScore };
