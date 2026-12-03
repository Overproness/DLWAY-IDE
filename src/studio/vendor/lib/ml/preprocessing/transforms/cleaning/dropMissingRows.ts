import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { how: "any" | "all"; columns?: string[]; }
interface State {}

const dropMissingRows: Transform<Params, State> = {
  id: "drop-missing-rows",
  name: "Row-Wise Missing Value Removal",
  category: "cleaning",
  priority: 10,
  description: "Drop rows containing null values (any or all targeted columns).",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      how: { type: "select", label: "Drop when", enum: ["any", "all"], default: "any", description: "any = drop if any null; all = drop only if all null" },
      columns: { type: "multiselect", label: "Columns to check (empty = all)", default: [], columnRole: "input" },
    },
    required: ["how"],
  },

  fit(_df: DataFrame, _params: Params): State { return {}; },

  transform(df: DataFrame, params: Params, _state: State): TransformResult {
    const targetCols = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns;
    const before = df.rowCount;
    const mask = Array.from({ length: df.rowCount }, (_, i) => {
      const nulls = targetCols.filter(c => c.values[i] == null || c.values[i] === "").length;
      return params.how === "any" ? nulls === 0 : nulls < targetCols.length;
    });
    const kept = mask.filter(Boolean).length;
    const columns = df.columns.map(c => ({ ...c, values: c.values.filter((_, i) => mask[i]) }));
    return {
      df: { ...df, columns, rowCount: kept },
      diagnostics: [`Dropped ${before - kept} rows with missing values (${kept} remaining)`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(dropMissingRows);
export { dropMissingRows };
