import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; periods: number; fillValue: null | number; }
interface State { columns: string[]; periods: number; fillValue: null | number; }

const lagLead: Transform<Params, State> = {
  id: "lag-lead",
  name: "Lag / Lead Temporal Offsets",
  category: "timeseries",
  priority: 9,
  description: "Create lagged (past) or lead (future) versions of numeric time-series columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      periods: { type: "number", label: "Periods (positive=lag, negative=lead)", default: 1 },
      fillValue: { type: "number", label: "Fill value for created gap (leave empty for null)", default: 0 },
    },
    required: ["periods"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "float64" || c.type === "int64").map(c => c.name);
    return { columns: targets, periods: params.periods ?? 1, fillValue: params.fillValue ?? null };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (df.rowCount <= 1) {
      return { df, diagnostics: ["lag/lead is a no-op at inference for single-row input"] };
    }
    const { periods, fillValue, columns } = state;
    const colSet = new Set(columns);
    const newCols = [...df.columns];
    const label = periods >= 0 ? `lag_${periods}` : `lead_${Math.abs(periods)}`;

    for (const col of df.columns) {
      if (!colSet.has(col.name)) continue;
      const src = col.values;
      const shifted: (number | string | boolean | null)[] = new Array(src.length).fill(fillValue ?? null);
      if (periods >= 0) {
        for (let i = periods; i < src.length; i++) shifted[i] = src[i - periods];
      } else {
        const lead = -periods;
        for (let i = 0; i < src.length - lead; i++) shifted[i] = src[i + lead];
      }
      newCols.push({ name: `${col.name}_${label}`, type: col.type, values: shifted });
    }

    return { df: { ...df, columns: newCols }, diagnostics: [`Created ${label} columns for ${columns.length} column(s)`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(lagLead);
export { lagLead };
