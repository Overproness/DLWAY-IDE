import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { lowerPercentile: number; upperPercentile: number; columns?: string[]; }
interface State { clips: Record<string, { lower: number; upper: number }>; }

function percentile(sorted: number[], p: number): number {
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

const winsorize: Transform<Params, State> = {
  id: "winsorize",
  name: "Outlier Clipping / Winsorization",
  category: "cleaning",
  priority: 9,
  description: "Clip extreme values to percentile bounds without removing rows.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      lowerPercentile: { type: "number", label: "Lower percentile", minimum: 0, maximum: 0.5, default: 0.05 },
      upperPercentile: { type: "number", label: "Upper percentile", minimum: 0.5, maximum: 1, default: 0.95 },
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
    },
    required: ["lowerPercentile", "upperPercentile"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const clips: Record<string, { lower: number; upper: number }> = {};
    for (const col of targets) {
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (nums.length === 0) continue;
      const sorted = [...nums].sort((a, b) => a - b);
      clips[col.name] = {
        lower: percentile(sorted, params.lowerPercentile),
        upper: percentile(sorted, params.upperPercentile),
      };
    }
    return { clips };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let clipped = 0;
    const columns = df.columns.map(col => {
      const b = state.clips[col.name];
      if (!b) return col;
      const values = col.values.map(v => {
        if (v == null || typeof v !== "number") return v;
        if (v < b.lower) { clipped++; return b.lower; }
        if (v > b.upper) { clipped++; return b.upper; }
        return v;
      });
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Clipped ${clipped} extreme values`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const n = Object.keys(state.clips).length;
    return `Clip bounds for ${n} columns`;
  },
};

registerTransform(winsorize);
export { winsorize };
