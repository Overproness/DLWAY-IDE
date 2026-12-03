import type { Transform, DataFrame, TransformResult, Column } from "../../types";
import { registerTransform } from "../../registry";

type Method = "z_score" | "iqr" | "percentile_winsorize";
type Action = "remove_rows" | "cap_values" | "flag_only";

interface Params {
  columns?: string[];
  method: Method;
  zThreshold: number;
  iqrMultiplier: number;
  winsorizeLowerPct: number;
  winsorizeUpperPct: number;
  action: Action;
}
interface State {
  bounds: Record<string, { lower: number; upper: number }>;
  action: Action;
}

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

const outlierTreatment: Transform<Params, State> = {
  id: "outlier-treatment",
  name: "Outlier Treatment",
  category: "cleaning",
  priority: 9,
  description: "Detect outliers via Z-score, IQR, or percentile winsorization, then remove, cap, or flag them.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      method: {
        type: "select",
        label: "Method",
        enum: ["z_score", "iqr", "percentile_winsorize"],
        options: [
          { value: "z_score", label: "Z-score", hint: "Far from the average, in standard deviations" },
          { value: "iqr", label: "Interquartile range", hint: "Beyond 1.5 times the middle half of the values" },
          { value: "percentile_winsorize", label: "Percentile cut-off", hint: "Beyond the chosen lowest and highest percentiles" },
        ],
        default: "z_score",
      },
      zThreshold: { type: "number", label: "Z threshold", minimum: 0, default: 3 },
      iqrMultiplier: { type: "number", label: "IQR multiplier", minimum: 0, default: 1.5 },
      winsorizeLowerPct: { type: "number", label: "Winsorize lower percentile", minimum: 0, maximum: 50, default: 1 },
      winsorizeUpperPct: { type: "number", label: "Winsorize upper percentile", minimum: 50, maximum: 100, default: 99 },
      action: {
        type: "select",
        label: "Action",
        enum: ["remove_rows", "cap_values", "flag_only"],
        options: [
          { value: "remove_rows", label: "Remove the rows" },
          { value: "cap_values", label: "Cap the values at the limit" },
          { value: "flag_only", label: "Only flag them" },
        ],
        default: "flag_only",
      },
    },
    required: ["method", "action"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "float64" || c.type === "int64");
    const bounds: Record<string, { lower: number; upper: number }> = {};
    for (const col of targets) {
      const nums = col.values.filter((v): v is number => v != null && typeof v === "number");
      if (nums.length === 0) continue;
      if (params.method === "z_score") {
        const { mean, std } = welford(nums);
        const s = std === 0 ? 1 : std;
        const t = params.zThreshold ?? 3;
        bounds[col.name] = { lower: mean - t * s, upper: mean + t * s };
      } else if (params.method === "iqr") {
        const sorted = [...nums].sort((a, b) => a - b);
        const q1 = percentile(sorted, 0.25), q3 = percentile(sorted, 0.75);
        const iqr = q3 - q1;
        const m = params.iqrMultiplier ?? 1.5;
        bounds[col.name] = { lower: q1 - m * iqr, upper: q3 + m * iqr };
      } else {
        const sorted = [...nums].sort((a, b) => a - b);
        bounds[col.name] = {
          lower: percentile(sorted, (params.winsorizeLowerPct ?? 1) / 100),
          upper: percentile(sorted, (params.winsorizeUpperPct ?? 99) / 100),
        };
      }
    }
    return { bounds, action: params.action };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const outlierRows = state.action === "remove_rows" ? new Set<number>() : null;
    const newCols: Column[] = [];

    for (const col of df.columns) {
      const b = state.bounds[col.name];
      if (!b) { newCols.push(col); continue; }

      if (state.action === "cap_values") {
        let capped = 0;
        const values = col.values.map(v => {
          if (v == null || typeof v !== "number") return v;
          if (v < b.lower) { capped++; return b.lower; }
          if (v > b.upper) { capped++; return b.upper; }
          return v;
        });
        diagnostics.push(`"${col.name}": capped ${capped} value(s)`);
        newCols.push({ ...col, values });
        continue;
      }

      const flags = col.values.map((v, i) => {
        if (v == null || typeof v !== "number") return false;
        const isOut = v < b.lower || v > b.upper;
        if (isOut && outlierRows) outlierRows.add(i);
        return isOut;
      });
      const count = flags.filter(Boolean).length;
      diagnostics.push(`"${col.name}": ${count} outlier(s)`);
      newCols.push(col);
      if (state.action === "flag_only") {
        newCols.push({ name: `${col.name}_is_outlier`, type: "boolean", values: flags });
      }
    }

    if (outlierRows && outlierRows.size > 0) {
      const mask = Array.from({ length: df.rowCount }, (_, i) => !outlierRows.has(i));
      const kept = mask.filter(Boolean).length;
      diagnostics.push(`Removed ${outlierRows.size} outlier row(s)`);
      return {
        df: { columns: newCols.map(c => ({ ...c, values: c.values.filter((_, i) => mask[i]) })), rowCount: kept },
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
    return `bounds for ${n} column${n !== 1 ? "s" : ""}, action=${state.action}`;
  },
};

registerTransform(outlierTreatment);
export { outlierTreatment };
