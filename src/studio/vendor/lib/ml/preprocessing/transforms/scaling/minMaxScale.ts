import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; targetMin: number; targetMax: number; }
interface State { bounds: Record<string, { min: number; max: number; targetMin: number; targetMax: number }>; }

const minMaxScale: Transform<Params, State> = {
  id: "min-max-scaling",
  name: "Min-Max Scaling",
  category: "scaling",
  priority: 10,
  description: "Constrain numeric features to [targetMin, targetMax]. Default: [0, 1].",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      targetMin: { type: "number", label: "Target minimum", default: 0 },
      targetMax: { type: "number", label: "Target maximum", default: 1 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const bounds: State["bounds"] = {};
    for (const col of targets) {
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (nums.length === 0) continue;
      let min = Infinity, max = -Infinity;
      for (const v of nums) { if (v < min) min = v; if (v > max) max = v; }
      bounds[col.name] = { min, max, targetMin: params.targetMin ?? 0, targetMax: params.targetMax ?? 1 };
    }
    return { bounds };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const columns = df.columns.map(col => {
      const b = state.bounds[col.name];
      if (!b) return col;
      const range = b.max - b.min;
      if (range === 0) { diagnostics.push(`"${col.name}": constant column → targetMin`); }
      const values = col.values.map(v => {
        if (v == null || typeof v !== "number") return v;
        if (range === 0) return b.targetMin;
        return ((v - b.min) / range) * (b.targetMax - b.targetMin) + b.targetMin;
      });
      return { ...col, values };
    });
    if (diagnostics.length === 0) diagnostics.push(`Min-max scaled ${Object.keys(state.bounds).length} columns → [${Object.values(state.bounds)[0]?.targetMin ?? 0}, ${Object.values(state.bounds)[0]?.targetMax ?? 1}]`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const n = Object.keys(state.bounds).length;
    return `${n} columns scaled to [${Object.values(state.bounds)[0]?.targetMin ?? 0}, ${Object.values(state.bounds)[0]?.targetMax ?? 1}]`;
  },
};

registerTransform(minMaxScale);
export { minMaxScale };
