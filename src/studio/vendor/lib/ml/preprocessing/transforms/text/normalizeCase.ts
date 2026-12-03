import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; to: "lowercase" | "uppercase" | "titlecase"; }
interface State {}

const normalizeCase: Transform<Params, State> = {
  id: "normalize-case",
  name: "Text Case Normalization",
  category: "text",
  priority: 10,
  description: "Normalize string columns to lowercase, uppercase, or title case.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all string)", default: [], columnRole: "input", acceptedColumnTypes: ["string"] },
      to: { type: "select", label: "Target case", enum: ["lowercase", "uppercase", "titlecase"], default: "lowercase" },
    },
    required: ["to"],
  },

  fit(_df: DataFrame, _params: Params): State { return {}; },

  transform(df: DataFrame, params: Params, _state: State): TransformResult {
    const targets = params.columns?.length ? new Set(params.columns) : null;
    const columns = df.columns.map(col => {
      if (col.type !== "string") return col;
      if (targets && !targets.has(col.name)) return col;
      const values = col.values.map(v => {
        if (v == null || typeof v !== "string") return v;
        if (params.to === "lowercase") return v.toLowerCase();
        if (params.to === "uppercase") return v.toUpperCase();
        return v.toLowerCase().replace(/(?:^|\s|-)\S/g, c => c.toUpperCase());
      });
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Normalized case → ${params.to}`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(normalizeCase);
export { normalizeCase };
