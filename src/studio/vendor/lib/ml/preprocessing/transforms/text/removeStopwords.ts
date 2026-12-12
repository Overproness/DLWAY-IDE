import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { ENGLISH_STOPWORDS } from "./englishStopwords";

interface Params {
  column: string;
  language: "english";
  /** The settings field writes the words as one comma-separated string ("a, b"); a list of words is read the same way. */
  customStopwords?: string[] | string;
  outputFormat: "joined" | "array-json";
}
interface State { stopSet: string[]; outputFormat: string; }

/** The additional words as given: a comma-separated string or a list, trimmed, empty ones left out. (A string was once spread letter by letter, which made every single-letter word a stopword.) */
function customWords(value: string[] | string | undefined): string[] {
  const words = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  return words.map((word) => String(word).trim()).filter(Boolean);
}

const removeStopwords: Transform<Params, State> = {
  id: "remove-stopwords",
  name: "Stopword Removal",
  category: "text",
  priority: 9,
  description: "Remove common stopwords from tokenized text columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Text column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      language: { type: "select", label: "Language", enum: ["english"], default: "english" },
      customStopwords: { type: "string", label: "Additional stopwords (comma-separated)", default: "" },
      outputFormat: { type: "select", label: "Output format", enum: ["joined", "array-json"], default: "joined" },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    const base = ENGLISH_STOPWORDS;
    const combined = [...base, ...customWords(params.customStopwords)].map(s => s.toLowerCase());
    return { stopSet: combined, outputFormat: params.outputFormat ?? "joined" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };
    const stops = new Set(state.stopSet);
    let removed = 0;
    const values = col.values.map(v => {
      if (v == null || typeof v !== "string") return v;
      let tokens: string[];
      try { tokens = v.startsWith("[") ? JSON.parse(v) as string[] : v.split(/\s+/).filter(Boolean); }
      catch { tokens = v.split(/\s+/).filter(Boolean); }
      const before = tokens.length;
      const filtered = tokens.filter(t => !stops.has(t.toLowerCase()));
      removed += before - filtered.length;
      return state.outputFormat === "array-json" ? JSON.stringify(filtered) : filtered.join(" ");
    });
    return {
      df: { ...df, columns: df.columns.map(c => c.name === params.column ? { ...c, values } : c) },
      diagnostics: [`Removed ${removed} stopword tokens across ${df.rowCount} rows`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(removeStopwords);
export { removeStopwords, ENGLISH_STOPWORDS, customWords };
