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

  // One pass over each column: every value is looked up once in a map of its categories, and the indicator columns are filled from
  // that. (It used to scan the column again for every category and search the category list for every cell: on 48,842 rows with a
  // 41-category column that is tens of millions of string comparisons, and it froze the page for seconds.)
  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    const newCols: Column[] = [];
    const colsToDrop = new Set(Object.keys(state.categories));
    for (const col of df.columns) {
      if (!colsToDrop.has(col.name)) { newCols.push(col); continue; }
      const cats = state.categories[col.name];
      const start = state.dropFirst ? 1 : 0;
      const index = new Map<string, number>();
      cats.forEach((cat, i) => { if (!index.has(cat)) index.set(cat, i); });
      const rows = col.values.length;
      const outputs: (number | null)[][] = [];
      for (let ci = start; ci < cats.length; ci++) outputs.push(new Array(rows).fill(0));
      let unknowns = 0;
      for (let r = 0; r < rows; r++) {
        const v = col.values[r];
        if (v == null) {
          for (const out of outputs) out[r] = null;
          continue;
        }
        const s = String(v);
        const at = index.get(s);
        if (at === undefined) {
          if (state.handleUnknown === "error" && cats.length > start) throw new Error(`Unknown category "${s}" in column "${col.name}"`);
          unknowns++;
          continue;
        }
        // The same name can appear more than once only if two categories are equal, which a Set in fit() rules out.
        if (at >= start) outputs[at - start][r] = 1;
      }
      for (let ci = start; ci < cats.length; ci++) newCols.push({ name: `${col.name}_${cats[ci]}`, type: "float64", values: outputs[ci - start] });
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
