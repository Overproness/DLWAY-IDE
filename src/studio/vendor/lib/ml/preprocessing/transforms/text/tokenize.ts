import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  scheme: "whitespace" | "wordpiece-hashing" | "character";
  vocabSize: number;
  sequenceLength: number;
  newColumnName?: string;
  removeOriginal: boolean;
}
interface State {
  scheme: string;
  vocabMap: Record<string, number>;
  vocabSize: number;
  sequenceLength: number;
  newColumnName: string;
  removeOriginal: boolean;
}

function djb2(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return h >>> 0;
}

function pad(seq: number[], length: number): number[] {
  if (seq.length >= length) return seq.slice(0, length);
  return [...seq, ...new Array(length - seq.length).fill(0)];
}

const tokenize: Transform<Params, State> = {
  id: "tokenize",
  name: "Text Tokenization",
  category: "text",
  priority: 9,
  description: "Tokenize text using whitespace splitting (with vocabulary), hashing trick, or character-level encoding.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Text column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      scheme: { type: "select", label: "Tokenization scheme", enum: ["whitespace", "wordpiece-hashing", "character"], default: "whitespace" },
      vocabSize: { type: "number", label: "Vocabulary size", minimum: 10, default: 8192 },
      sequenceLength: { type: "number", label: "Max sequence length", minimum: 1, default: 128 },
      newColumnName: { type: "string", label: "Output column name", default: "tokens" },
      removeOriginal: { type: "boolean", label: "Remove source column", default: false },
    },
    required: ["column"],
  },

  fit(df: DataFrame, params: Params): State {
    const col = df.columns.find(c => c.name === params.column);
    const vocabMap: Record<string, number> = {};

    if (params.scheme === "whitespace" && col) {
      // Build frequency map, keep top vocabSize tokens
      const freq = new Map<string, number>();
      for (const v of col.values) {
        if (v == null || typeof v !== "string") continue;
        for (const tok of v.toLowerCase().split(/\s+/)) {
          if (tok) freq.set(tok, (freq.get(tok) ?? 0) + 1);
        }
      }
      // Sort by frequency descending, assign IDs starting at 1 (0 = pad)
      const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, (params.vocabSize ?? 8192) - 1);
      for (let i = 0; i < sorted.length; i++) vocabMap[sorted[i][0]] = i + 1;
    }

    return {
      scheme: params.scheme ?? "whitespace",
      vocabMap,
      vocabSize: params.vocabSize ?? 8192,
      sequenceLength: params.sequenceLength ?? 128,
      newColumnName: params.newColumnName ?? "tokens",
      removeOriginal: params.removeOriginal ?? false,
    };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    const { scheme, vocabMap, vocabSize, sequenceLength, newColumnName, removeOriginal } = state;

    const tokenized = col.values.map(v => {
      if (v == null || typeof v !== "string") return null;
      let ids: number[];
      if (scheme === "whitespace") {
        ids = v.toLowerCase().split(/\s+/).filter(Boolean).map(tok => vocabMap[tok] ?? 0);
      } else if (scheme === "wordpiece-hashing") {
        ids = v.toLowerCase().split(/\s+/).filter(Boolean).map(tok => (djb2(tok) % (vocabSize - 1)) + 1);
      } else {
        // character-level
        ids = Array.from(v).map(ch => (ch.codePointAt(0) ?? 0) % vocabSize);
      }
      return JSON.stringify(pad(ids, sequenceLength));
    });

    const newCol = { name: newColumnName, type: "string" as const, values: tokenized };
    const filteredCols = removeOriginal ? df.columns.filter(c => c.name !== params.column) : df.columns;
    return {
      df: { ...df, columns: [...filteredCols, newCol] },
      diagnostics: [`Tokenized ${col.values.filter(v => v != null).length} rows with scheme "${scheme}"`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(tokenize);
export { tokenize };
