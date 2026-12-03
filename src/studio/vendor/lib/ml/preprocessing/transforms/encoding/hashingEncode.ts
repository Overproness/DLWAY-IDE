import type { Transform, DataFrame, TransformResult, Column } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; numBits: number; }
interface State { numBits: number; numOutputCols: number; }

/** djb2-style non-negative hash → output index. */
function hashToIndex(s: string, numCols: number): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return Math.abs(h >>> 0) % numCols;
}

const hashingEncode: Transform<Params, State> = {
  id: "hashing-encode",
  name: "Hashing Encoding",
  category: "encoding",
  priority: 7,
  description: "Apply hashing trick to encode high-cardinality categoricals to a fixed number of columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      numBits: { type: "number", label: "Hash bits (output cols = 2^bits)", minimum: 4, maximum: 20, default: 8 },
    },
    required: ["numBits"],
  },

  fit(_df: DataFrame, params: Params): State {
    const numOutputCols = Math.pow(2, params.numBits);
    return { numBits: params.numBits, numOutputCols };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targets = params.columns?.length
      ? new Set(params.columns)
      : new Set(df.columns.filter(c => c.type === "string" || c.type === "boolean").map(c => c.name));
    const newCols: Column[] = [];
    for (const col of df.columns) {
      if (!targets.has(col.name)) { newCols.push(col); continue; }
      // Initialize output columns
      const buckets: (number | null)[][] = Array.from({ length: state.numOutputCols }, () => new Array(df.rowCount).fill(0));
      for (let i = 0; i < df.rowCount; i++) {
        const v = col.values[i];
        if (v == null) { for (let b = 0; b < state.numOutputCols; b++) buckets[b][i] = null; continue; }
        const idx = hashToIndex(String(v), state.numOutputCols);
        buckets[idx][i] = 1;
      }
      for (let b = 0; b < state.numOutputCols; b++) {
        newCols.push({ name: `${col.name}_hash_${b}`, type: "float64", values: buckets[b] });
      }
    }
    return {
      df: { ...df, columns: newCols },
      diagnostics: [`Hashing encoded ${targets.size} columns → ${state.numOutputCols} bins each`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(hashingEncode);
export { hashingEncode };
