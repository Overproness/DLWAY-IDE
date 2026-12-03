import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; normalize: boolean; }
interface State { frequencies: Record<string, Record<string, number>>; }

const frequencyEncode: Transform<Params, State> = {
  id: "frequency-encode",
  name: "Frequency / Count Encoding",
  category: "encoding",
  priority: 8,
  description: "Replace categories with their frequency (proportion or raw count).",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      normalize: { type: "boolean", label: "Normalize to fraction (0-1)", default: true },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string" || c.type === "boolean");
    const frequencies: Record<string, Record<string, number>> = {};
    for (const col of targets) {
      const counts = new Map<string, number>();
      for (const v of col.values) if (v != null) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
      const total = df.rowCount;
      const enc: Record<string, number> = {};
      for (const [k, c] of counts) enc[k] = params.normalize ? c / total : c;
      frequencies[col.name] = enc;
    }
    return { frequencies };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const columns = df.columns.map(col => {
      const enc = state.frequencies[col.name];
      if (!enc) return col;
      const values = col.values.map(v => v == null ? null : (enc[String(v)] ?? 0));
      return { ...col, type: "float64" as const, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Frequency encoded ${Object.keys(state.frequencies).length} columns`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(frequencyEncode);
export { frequencyEncode };
