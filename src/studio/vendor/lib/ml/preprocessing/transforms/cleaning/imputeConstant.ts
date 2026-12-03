import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { fillValue: string | number; columns?: string[]; }
interface State { fillValue: string | number; columns?: string[]; }

const imputeConstant: Transform<Params, State> = {
  id: "impute-constant",
  name: "Missing Value Imputation (Constant)",
  category: "cleaning",
  priority: 9,
  description: "Replace null values with a fixed constant (e.g. 0, -1, or \"Unknown\").",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      fillValue: { type: "string", label: "Fill value", default: "Unknown" },
      columns: { type: "multiselect", label: "Columns (empty = all)", default: [], columnRole: "input" },
    },
    required: ["fillValue"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { fillValue: params.fillValue, columns: params.columns };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let filled = 0;
    const skipped: string[] = [];
    const targets = state.columns?.length ? new Set(state.columns) : null;
    const text = String(state.fillValue).trim();
    const asNumber = text === "" ? null : Number(text);
    const columns = df.columns.map(col => {
      if (targets && !targets.has(col.name)) return col;
      // The fill goes in as the column's own kind of value: 0 into a number column is the number 0, not the text "0".
      let fill: string | number | boolean = state.fillValue;
      if (col.type === "int64" || col.type === "float64") {
        if (typeof state.fillValue === "number") fill = state.fillValue;
        else if (asNumber !== null && Number.isFinite(asNumber)) fill = asNumber;
        else {
          if (col.values.some(v => v == null)) skipped.push(col.name);
          return col;
        }
      } else if (col.type === "boolean") {
        if (/^(true|false)$/i.test(text)) fill = text.toLowerCase() === "true";
        else {
          if (col.values.some(v => v == null)) skipped.push(col.name);
          return col;
        }
      }
      let count = 0;
      const values = col.values.map(v => { if (v == null) { count++; return fill; } return v; });
      filled += count;
      const type = col.type === "int64" && typeof fill === "number" && !Number.isInteger(fill) ? "float64" as const : col.type;
      return { ...col, type, values };
    });
    const diagnostics = [`Filled ${filled} nulls with "${state.fillValue}"`];
    if (skipped.length) diagnostics.push(`"${state.fillValue}" cannot be held by a number or true/false column, so ${skipped.map(n => `"${n}"`).join(", ")} ${skipped.length === 1 ? "was" : "were"} left as ${skipped.length === 1 ? "it was" : "they were"}`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(imputeConstant);
export { imputeConstant };
