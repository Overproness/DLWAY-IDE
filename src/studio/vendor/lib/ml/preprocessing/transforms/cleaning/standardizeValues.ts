import type { Transform, DataFrame, TransformResult, ValueMapping } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  mappings: ValueMapping[];
  unmappedBehavior: "leave_as_is" | "set_null";
}
interface State {
  column: string;
  map: Record<string, string>;
  unmappedBehavior: "leave_as_is" | "set_null";
}

const standardizeValues: Transform<Params, State> = {
  id: "standardize-values",
  name: "Standardize Values",
  category: "cleaning",
  priority: 9,
  description: "Remap groups of spelling/casing variants in a column to one canonical value.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      mappings: { type: "mappings", label: "Value mappings", default: [], required: true },
      unmappedBehavior: {
        type: "select", label: "Values not covered by any mapping", default: "leave_as_is",
        enum: ["leave_as_is", "set_null"],
        options: [
          { value: "leave_as_is", label: "Leave them as they are" },
          { value: "set_null", label: "Make them empty" },
        ],
      },
    },
    required: ["column", "mappings"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    if (!params.mappings?.length) return "Add at least one mapping group.";
    return null;
  },

  fit(_df: DataFrame, params: Params): State {
    const map: Record<string, string> = {};
    for (const mapping of params.mappings ?? []) {
      for (const from of mapping.fromValues) map[from] = mapping.toValue;
    }
    return { column: params.column, map, unmappedBehavior: params.unmappedBehavior ?? "leave_as_is" };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let remapped = 0;
    let nulled = 0;
    const columns = df.columns.map((col) => {
      if (col.name !== state.column) return col;
      const values = col.values.map((v) => {
        if (v == null) return v;
        const key = String(v);
        if (key in state.map) { remapped++; return state.map[key]; }
        if (state.unmappedBehavior === "set_null") { nulled++; return null; }
        return v;
      });
      return { ...col, values };
    });
    const diagnostics = [`Standardized ${remapped} values in "${state.column}"`];
    if (nulled > 0) diagnostics.push(`Nulled ${nulled} unmapped values`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `${Object.keys(state.map).length} value(s) mapped in "${state.column}"`;
  },
};

registerTransform(standardizeValues);
export { standardizeValues };
