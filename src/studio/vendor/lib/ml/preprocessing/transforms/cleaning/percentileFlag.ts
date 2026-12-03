import type { Transform, DataFrame, TransformResult, Column } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  /** Ascending fractions in (0,1), e.g. [0.25, 0.75] -> 3 buckets: <25th, 25th-75th, >75th. */
  cutoffs: number[];
  /** Must have cutoffs.length + 1 entries, ascending low->high. */
  labels: string[];
  outputColumn: string;
}
interface State { column: string; boundaries: number[]; labels: string[]; outputColumn: string; }

function percentile(sorted: number[], p: number): number {
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// Distinct from bin.ts's equidepth binning (which discretizes EVERY numeric column into N
// equal-frequency buckets by bin index): this produces one labeled column classifying rows
// against a small, explicit set of percentile cutoffs (e.g. "flag rows below the 25th /
// above the 75th percentile of Average Cart Value") — the common Tableau/Power BI conditional-
// formatting pattern, kept as data rather than just a cell color.
const percentileFlag: Transform<Params, State> = {
  id: "percentile-flag",
  name: "Percentile Classification Flag",
  category: "cleaning",
  priority: 8,
  description: "Label each row Low/Mid/High (or custom buckets) by where its value falls against percentile cutoffs of that column.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      cutoffs: { type: "numberList", label: "Percentile cut points", description: "Numbers from 0 to 1, smallest first: 0.25, 0.75 splits the rows at the lowest quarter and the highest quarter.", default: [0.25, 0.75] },
      labels: { type: "multiselect", label: "Names of the buckets", description: "One more than there are cut points, lowest first.", typedNames: true, default: ["Low", "Mid", "High"] },
      outputColumn: { type: "string", label: "Output column name", default: "", allowNewColumn: true },
    },
    required: ["column"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    const cutoffs = params.cutoffs ?? [0.25, 0.75];
    const labels = params.labels ?? [];
    if (labels.length > 0 && labels.length !== cutoffs.length + 1) {
      return `Need ${cutoffs.length + 1} labels for ${cutoffs.length} cutoff(s).`;
    }
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const cutoffs = params.cutoffs?.length ? [...params.cutoffs].sort((a, b) => a - b) : [0.25, 0.75];
    const labels = params.labels?.length === cutoffs.length + 1
      ? params.labels
      : Array.from({ length: cutoffs.length + 1 }, (_, i) => `bucket_${i}`);
    const col = df.columns.find((c) => c.name === params.column);
    const nums = (col?.values.filter((v): v is number => v != null && typeof v === "number") ?? []).sort((a, b) => a - b);
    const boundaries = nums.length > 0 ? cutoffs.map((p) => percentile(nums, p)) : [];
    return {
      column: params.column,
      boundaries,
      labels,
      outputColumn: params.outputColumn?.trim() || `${params.column}_percentile_flag`,
    };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const col = df.columns.find((c) => c.name === state.column);
    if (!col) return { df, diagnostics: [`Column "${state.column}" not found`] };
    if (state.boundaries.length === 0) return { df, diagnostics: [`No numeric values found in "${state.column}"`] };
    const values = col.values.map((v) => {
      if (v == null || typeof v !== "number") return null;
      let bucket = 0;
      for (const b of state.boundaries) { if (v >= b) bucket++; else break; }
      return state.labels[bucket] ?? state.labels[state.labels.length - 1];
    });
    const newColumn: Column = { name: state.outputColumn, type: "string", values };
    const existingIdx = df.columns.findIndex((c) => c.name === state.outputColumn);
    const columns = existingIdx >= 0
      ? df.columns.map((c, i) => (i === existingIdx ? newColumn : c))
      : [...df.columns, newColumn];
    return {
      df: { ...df, columns },
      diagnostics: [`Classified "${state.column}" into ${state.labels.length} bucket(s) as "${state.outputColumn}"`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `${state.labels.join("/")} split at [${state.boundaries.map((b) => b.toFixed(2)).join(", ")}]`;
  },
};

registerTransform(percentileFlag);
export { percentileFlag };
