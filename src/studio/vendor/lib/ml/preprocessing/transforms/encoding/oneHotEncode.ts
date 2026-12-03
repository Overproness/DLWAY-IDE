import type { Transform, DataFrame, TransformResult, Column } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns?: string[];
  handleUnknown: "ignore" | "error" | "all-zeros";
  dropFirst: boolean;
}
interface State { categories: Record<string, string[]>; dropFirst: boolean; handleUnknown: string; }

const oneHotEncode: Transform<Params, State> = {
  id: "one-hot-encode",
  name: "One-Hot Encoding",
  category: "encoding",
  priority: 10,
  description: "Convert categorical columns into binary dummy arrays. Essential for neural networks and linear models.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      handleUnknown: { type: "select", label: "Unknown categories", enum: ["ignore", "error", "all-zeros"], default: "all-zeros" },
      dropFirst: { type: "boolean", label: "Drop first category (avoid multicollinearity)", default: false },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string" || c.type === "boolean");
    const categories: Record<string, string[]> = {};
    for (const col of targets) {
      const unique = [...new Set(col.values.filter(v => v != null).map(String))].sort();
      categories[col.name] = unique;
    }
    return { categories, dropFirst: params.dropFirst, handleUnknown: params.handleUnknown };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const newCols: Column[] = [];
    const colsToDrop = new Set(Object.keys(state.categories));
    for (const col of df.columns) {
      if (!colsToDrop.has(col.name)) { newCols.push(col); continue; }
      const cats = state.categories[col.name];
      const start = state.dropFirst ? 1 : 0;
      for (let ci = start; ci < cats.length; ci++) {
        const cat = cats[ci];
        const values: (number | null)[] = col.values.map(v => {
          if (v == null) return null;
          const s = String(v);
          if (!cats.includes(s)) {
            if (state.handleUnknown === "error") throw new Error(`Unknown category "${s}" in column "${col.name}"`);
            return 0;
          }
          return s === cat ? 1 : 0;
        });
        newCols.push({ name: `${col.name}_${cat}`, type: "float64", values });
      }
      const unknowns = col.values.filter(v => v != null && !cats.includes(String(v))).length;
      if (unknowns > 0) diagnostics.push(`"${col.name}": ${unknowns} unknown categories → all-zeros`);
    }
    return { df: { ...df, columns: newCols }, diagnostics: diagnostics.length ? diagnostics : [`One-hot encoded ${colsToDrop.size} columns`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return Object.entries(state.categories).map(([k, v]) => `${k}(${v.length})`).join(", ");
  },
};

registerTransform(oneHotEncode);
export { oneHotEncode };
