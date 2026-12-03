import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  algorithm: "porter" | "simple";
  outputFormat: "joined" | "array-json";
}
interface State { algorithm: string; outputFormat: string; }

import { porterStem } from "../../../../text/porter";

function simpleStem(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith("ing")) return w.slice(0, -3) || w;
  if (w.endsWith("tion") || w.endsWith("sion")) return w.slice(0, -4) || w;
  if (w.endsWith("ness") || w.endsWith("ment")) return w.slice(0, -4) || w;
  if (w.endsWith("ed")) return w.slice(0, -2) || w;
  if (w.endsWith("er") || w.endsWith("ly")) return w.slice(0, -2) || w;
  if (w.endsWith("s") && w.length > 3 && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

// ---- Transform ----

const stem: Transform<Params, State> = {
  id: "stem",
  name: "Stemming / Lemmatization",
  category: "text",
  priority: 9,
  description: "Reduce words to their stem form using the Porter stemmer or a simple suffix-stripping algorithm.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Text column (space-separated or JSON array)", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      algorithm: { type: "select", label: "Algorithm", enum: ["porter", "simple"], default: "porter" },
      outputFormat: { type: "select", label: "Output format", enum: ["joined", "array-json"], default: "joined" },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { algorithm: params.algorithm ?? "porter", outputFormat: params.outputFormat ?? "joined" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };
    const stemFn = state.algorithm === "porter" ? porterStem : simpleStem;
    const values = col.values.map(v => {
      if (v == null || typeof v !== "string") return v;
      let tokens: string[];
      try { tokens = v.startsWith("[") ? JSON.parse(v) as string[] : v.split(/\s+/).filter(Boolean); }
      catch { tokens = v.split(/\s+/).filter(Boolean); }
      const stemmed = tokens.map(stemFn);
      return state.outputFormat === "array-json" ? JSON.stringify(stemmed) : stemmed.join(" ");
    });
    return {
      df: { ...df, columns: df.columns.map(c => c.name === params.column ? { ...c, values } : c) },
      diagnostics: [`Stemmed with ${state.algorithm} algorithm`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(stem);
export { stem, porterStem };
