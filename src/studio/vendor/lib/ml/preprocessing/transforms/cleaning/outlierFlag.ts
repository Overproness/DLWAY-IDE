import type { Transform, DataFrame, TransformResult, Column } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  method: "zscore" | "iqr";
  threshold: number;
  mode: "flag" | "remove";
  columns?: string[];
}
interface State {
  bounds: Record<string, { lower: number; upper: number }>;
  method: string;
}

/** Welford's algorithm for mean and std. */
function welford(vals: number[]): { mean: number; std: number } {
  let mean = 0, M2 = 0, n = 0;
  for (const v of vals) { n++; const d = v - mean; mean += d / n; M2 += d * (v - mean); }
  return { mean, std: n > 1 ? Math.sqrt(M2 / (n - 1)) : 0 };
}

function percentile(sorted: number[], p: number): number {
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function robustZBounds(vals: number[], threshold: number): { lower: number; upper: number } | null {
  const sorted = [...vals].sort((a, b) => a - b);
  const median = percentile(sorted, 0.5);
  const deviations = vals.map(v => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = percentile(deviations, 0.5);
  if (mad === 0) return null;
  const scaled = 1.4826 * mad;
  return { lower: median - threshold * scaled, upper: median + threshold * scaled };
}

const outlierFlag: Transform<Params, State> = {
  id: "outlier-flag",
  name: "Outlier Detection",
  category: "cleaning",
  priority: 9,
  description: "Flag or remove outliers using Z-score or IQR method.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      method: { type: "select", label: "Method", enum: ["zscore", "iqr"], default: "zscore" },
      threshold: { type: "number", label: "Threshold", minimum: 0, default: 3, description: "Std deviations (z-score) or IQR multiplier" },
      mode: { type: "select", label: "Action", enum: ["flag", "remove"], default: "flag" },
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
    },
    required: ["method", "threshold", "mode"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const bounds: Record<string, { lower: number; upper: number }> = {};
    for (const col of targets) {
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (nums.length === 0) continue;
      if (params.method === "zscore") {
        const robustBounds = nums.length < 10 ? robustZBounds(nums, params.threshold) : null;
        if (robustBounds) {
          bounds[col.name] = robustBounds;
        } else {
          const { mean, std } = welford(nums);
          const s = std === 0 ? 1 : std;
          bounds[col.name] = { lower: mean - params.threshold * s, upper: mean + params.threshold * s };
        }
      } else {
        const sorted = [...nums].sort((a, b) => a - b);
        const q1 = percentile(sorted, 0.25), q3 = percentile(sorted, 0.75);
        const iqr = q3 - q1;
        bounds[col.name] = { lower: q1 - params.threshold * iqr, upper: q3 + params.threshold * iqr };
      }
    }
    return { bounds, method: params.method };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const outlierRows: Set<number> | null = params.mode === "remove" ? new Set() : null;
    const newCols: Column[] = [];
    for (const col of df.columns) {
      const b = state.bounds[col.name];
      if (!b) { newCols.push(col); continue; }
      const flags: boolean[] = col.values.map((v, i) => {
        if (v == null || typeof v !== "number") return false;
        const isOut = v < b.lower || v > b.upper;
        if (isOut && outlierRows) outlierRows.add(i);
        return isOut;
      });
      const count = flags.filter(Boolean).length;
      diagnostics.push(`"${col.name}": ${count} outliers`);
      newCols.push(col);
      if (params.mode === "flag") {
        newCols.push({ name: `${col.name}_is_outlier`, type: "boolean", values: flags });
      }
    }
    if (outlierRows && outlierRows.size > 0) {
      const mask = Array.from({ length: df.rowCount }, (_, i) => !outlierRows!.has(i));
      const kept = mask.filter(Boolean).length;
      diagnostics.push(`Removed ${outlierRows.size} outlier rows`);
      return {
        df: {
          columns: newCols.map(c => ({ ...c, values: c.values.filter((_, i) => mask[i]) })),
          rowCount: kept,
        },
        diagnostics,
      };
    }
    return { df: { ...df, columns: newCols }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const n = Object.keys(state.bounds).length;
    return `${state.method} bounds for ${n} column${n !== 1 ? "s" : ""}`;
  },
};

registerTransform(outlierFlag);
export { outlierFlag };
