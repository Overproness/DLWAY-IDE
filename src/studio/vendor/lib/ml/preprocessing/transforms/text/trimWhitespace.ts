import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; mode: "both" | "left" | "right"; }
interface State {}

const trimWhitespace: Transform<Params, State> = {
  id: "trim-whitespace",
  name: "Whitespace Trimming",
  category: "text",
  priority: 10,
  description: "Remove leading/trailing whitespace and non-breaking spaces from string columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all string)", default: [], columnRole: "input", acceptedColumnTypes: ["string"] },
      mode: { type: "select", label: "Mode", enum: ["both", "left", "right"], default: "both" },
    },
    required: ["mode"],
  },

  fit(_df: DataFrame, _params: Params): State { return {}; },

  transform(df: DataFrame, params: Params, _state: State): TransformResult {
    const targets = params.columns?.length ? new Set(params.columns) : null;
    let count = 0;
    const columns = df.columns.map(col => {
      if (col.type !== "string") return col;
      if (targets && !targets.has(col.name)) return col;
      const values = col.values.map(v => {
        if (v == null || typeof v !== "string") return v;
        const before = v;
        let after = v.replace(/ /g, " ");  // non-breaking space
        if (params.mode === "both") after = after.trim();
        else if (params.mode === "left") after = after.trimStart();
        else after = after.trimEnd();
        if (after !== before) count++;
        return after;
      });
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Trimmed ${count} values`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(trimWhitespace);
export { trimWhitespace };
