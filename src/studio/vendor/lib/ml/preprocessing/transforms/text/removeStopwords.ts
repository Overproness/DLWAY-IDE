import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  language: "english";
  customStopwords?: string[];
  outputFormat: "joined" | "array-json";
}
interface State { stopSet: string[]; outputFormat: string; }

// 179 common English stopwords bundled inline
const ENGLISH_STOPWORDS = [
  "a","about","above","after","again","against","all","am","an","and","any","are","aren't",
  "as","at","be","because","been","before","being","below","between","both","but","by",
  "can't","cannot","could","couldn't","did","didn't","do","does","doesn't","doing","don't",
  "down","during","each","few","for","from","further","get","got","had","hadn't","has",
  "hasn't","have","haven't","having","he","he'd","he'll","he's","her","here","here's",
  "hers","herself","him","himself","his","how","how's","i","i'd","i'll","i'm","i've",
  "if","in","into","is","isn't","it","it's","its","itself","let's","me","more","most",
  "mustn't","my","myself","no","nor","not","of","off","on","once","only","or","other",
  "ought","our","ours","ourselves","out","over","own","same","shan't","she","she'd",
  "she'll","she's","should","shouldn't","so","some","such","than","that","that's","the",
  "their","theirs","them","themselves","then","there","there's","these","they","they'd",
  "they'll","they're","they've","this","those","through","to","too","under","until","up",
  "very","was","wasn't","we","we'd","we'll","we're","we've","were","weren't","what",
  "what's","when","when's","where","where's","which","while","who","who's","whom","why",
  "why's","will","with","won't","would","wouldn't","you","you'd","you'll","you're","you've",
  "your","yours","yourself","yourselves",
];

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
    const custom = params.customStopwords ?? [];
    const combined = [...base, ...custom].map(s => s.toLowerCase());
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
export { removeStopwords, ENGLISH_STOPWORDS };
