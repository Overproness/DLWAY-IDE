import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns?: string[];
  unknownValue: number;
  ordered?: Record<string, string[]>;
}
interface State { mapping: Record<string, Record<string, number>>; unknownValue: number; }

const ordinalEncode: Transform<Params, State> = {
  id: "ordinal-encode",
  name: "Ordinal / Label Encoding",
  category: "encoding",
  priority: 10,
  description: "Map categorical values to integers. Use ordered param to specify ranking.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      unknownValue: { type: "number", label: "Integer for unknown categories", default: -1 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string" || c.type === "boolean");
    const mapping: Record<string, Record<string, number>> = {};
    for (const col of targets) {
      const ordered = params.ordered?.[col.name];
      const cats = ordered ?? [...new Set(col.values.filter(v => v != null).map(String))].sort();
      mapping[col.name] = Object.fromEntries(cats.map((c, i) => [c, i]));
    }
    return { mapping, unknownValue: params.unknownValue ?? -1 };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let unknownCount = 0;
    const columns = df.columns.map(col => {
      const catMap = state.mapping[col.name];
      if (!catMap) return col;
      const values = col.values.map(v => {
        if (v == null) return null;
        const s = String(v);
        if (s in catMap) return catMap[s];
        unknownCount++;
        return state.unknownValue;
      });
      return { ...col, type: "int64" as const, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Ordinal encoded ${Object.keys(state.mapping).length} columns${unknownCount > 0 ? `; ${unknownCount} unknowns → ${state.unknownValue}` : ""}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return Object.entries(state.mapping).map(([k, v]) => `${k}(${Object.keys(v).length} cats)`).join(", ");
  },
};

registerTransform(ordinalEncode);
export { ordinalEncode };
