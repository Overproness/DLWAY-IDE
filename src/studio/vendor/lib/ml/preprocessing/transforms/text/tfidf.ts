import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  maxFeatures: number;
  sublinearTf: boolean;
  /** How sublinear scaling is written: "log1p" is log(1 + tf) (DLWAY's own, the default), "sklearn" is 1 + log(tf) as scikit-learn's sublinear_tf. */
  sublinearForm?: "log1p" | "sklearn";
  minDocFreq: number;
  maxDocFreq: number;
  outputPrefix: string;
  /** "l2" scales each row to unit length, as scikit-learn's TfidfVectorizer does. Steps saved without it are not normalized. */
  norm?: "none" | "l2";
}
interface State {
  vocab: Record<string, number>;
  idf: number[];
  maxFeatures: number;
  sublinearTf: boolean;
  sublinearForm?: "log1p" | "sklearn";
  outputPrefix: string;
  norm?: "none" | "l2";
}

function tokenizeText(text: string): string[] {
  return text.toLowerCase().split(/\W+/).filter(Boolean);
}

const tfidf: Transform<Params, State> = {
  id: "tfidf-vectorize",
  name: "TF-IDF Vectorization",
  category: "text",
  priority: 9,
  description: "Convert text column to TF-IDF weighted term-frequency sparse matrix.",
  workerRequired: true,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Text column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      maxFeatures: { type: "number", label: "Max vocabulary size", minimum: 1, default: 1000 },
      sublinearTf: { type: "boolean", label: "Sublinear TF (damp repeated words)", default: true },
      sublinearForm: { type: "select", label: "Sublinear form", enum: ["log1p", "sklearn"], default: "log1p", options: [{ value: "log1p", label: "log(1 + tf)", hint: "DLWAY's own: a word seen once weighs 0.69" }, { value: "sklearn", label: "1 + log(tf)", hint: "scikit-learn's sublinear_tf: a word seen once weighs 1" }], visibleWhen: { field: "sublinearTf", in: [true] } },
      minDocFreq: { type: "number", label: "Min document frequency (fraction)", minimum: 0, maximum: 1, default: 0.0 },
      maxDocFreq: { type: "number", label: "Max document frequency (fraction)", minimum: 0, maximum: 1, default: 1.0 },
      norm: { type: "select", label: "Row length", enum: ["l2", "none"], default: "l2", options: [{ value: "l2", label: "Scale each row to length 1", hint: "As scikit-learn does, so long and short texts weigh the same" }, { value: "none", label: "As weighted" }] },
      outputPrefix: { type: "string", label: "Output column prefix (the term is added: tfidf_late)", default: "tfidf" },
    },
    required: ["column"],
  },

  fit(df: DataFrame, params: Params): State {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { vocab: {}, idf: [], maxFeatures: params.maxFeatures ?? 1000, sublinearTf: params.sublinearTf ?? true, outputPrefix: params.outputPrefix ?? "tfidf" };

    const N = df.rowCount;
    const minDf = Math.floor((params.minDocFreq ?? 0) * N);
    const maxDf = Math.ceil((params.maxDocFreq ?? 1) * N);

    // Count document frequency per term, and how often each term occurs in all
    const dfCount = new Map<string, number>();
    const totalCount = new Map<string, number>();
    for (const v of col.values) {
      if (v == null || typeof v !== "string") continue;
      const tokens = tokenizeText(v);
      for (const t of tokens) totalCount.set(t, (totalCount.get(t) ?? 0) + 1);
      for (const t of new Set(tokens)) dfCount.set(t, (dfCount.get(t) ?? 0) + 1);
    }

    // Filter by doc freq thresholds and compute IDF. A vocabulary limit keeps the terms used most often in the corpus (ties: alphabetical), as scikit-learn's max_features does; the columns are then in alphabetical order.
    const termIdfs: { term: string; idf: number; count: number }[] = [];
    for (const [term, df_t] of dfCount) {
      if (df_t < minDf || df_t > maxDf) continue;
      const idfVal = Math.log((1 + N) / (1 + df_t)) + 1;
      termIdfs.push({ term, idf: idfVal, count: totalCount.get(term) ?? 0 });
    }
    const maxFeatures = params.maxFeatures ?? 1000;
    const selected = termIdfs
      .sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : 1))
      .slice(0, maxFeatures)
      .sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

    const vocab: Record<string, number> = {};
    const idf: number[] = [];
    for (let i = 0; i < selected.length; i++) {
      vocab[selected[i].term] = i;
      idf.push(selected[i].idf);
    }

    return { vocab, idf, maxFeatures, sublinearTf: params.sublinearTf ?? true, sublinearForm: params.sublinearForm === "sklearn" ? "sklearn" : "log1p", outputPrefix: params.outputPrefix ?? "tfidf", norm: params.norm ?? "none" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    const { vocab, idf, sublinearTf, outputPrefix } = state;
    const scikitForm = state.sublinearForm === "sklearn";
    const vocabSize = idf.length;
    if (vocabSize === 0) return { df, diagnostics: ["TF-IDF: empty vocabulary"] };

    // Build per-term column arrays
    const termArrays: (number | null)[][] = Array.from({ length: vocabSize }, () =>
      new Array(df.rowCount).fill(0)
    );

    for (let rowIdx = 0; rowIdx < df.rowCount; rowIdx++) {
      const v = col.values[rowIdx];
      if (v == null || typeof v !== "string") continue;
      const tokens = tokenizeText(v);
      const tfMap = new Map<number, number>();
      for (const tok of tokens) {
        const idx = vocab[tok];
        if (idx === undefined) continue;
        tfMap.set(idx, (tfMap.get(idx) ?? 0) + 1);
      }
      for (const [termIdx, tfRaw] of tfMap) {
        const tf = sublinearTf ? (scikitForm ? 1 + Math.log(tfRaw) : Math.log(1 + tfRaw)) : tfRaw;
        termArrays[termIdx][rowIdx] = tf * idf[termIdx];
      }
    }

    if (state.norm === "l2") {
      for (let rowIdx = 0; rowIdx < df.rowCount; rowIdx++) {
        let sum = 0;
        for (let t = 0; t < vocabSize; t++) sum += (termArrays[t][rowIdx] as number) ** 2;
        const length = Math.sqrt(sum);
        if (length > 0) for (let t = 0; t < vocabSize; t++) termArrays[t][rowIdx] = (termArrays[t][rowIdx] as number) / length;
      }
    }

    // A column is named for its term (tfidf_late); a term that makes the same name as another (punctuation is dropped from the name) or one the table has already gets its position added.
    const termAt: string[] = [];
    for (const [term, at] of Object.entries(vocab)) termAt[at] = term;
    const taken = new Set(df.columns.filter(c => c.name !== params.column).map(c => c.name));
    const newNames = termAt.map((term, i) => {
      const base = `${outputPrefix}_${term.replace(/[^\p{L}\p{N}]+/gu, "_") || i}`;
      const name = taken.has(base) ? `${base}_${i}` : base;
      taken.add(name);
      return name;
    });
    const existingCols = df.columns.filter(c => c.name !== params.column);
    const newCols = termArrays.map((vals, i) => ({
      name: newNames[i],
      type: "float64" as const,
      values: vals,
    }));

    return {
      df: { ...df, columns: [...existingCols, ...newCols] },
      diagnostics: [`TF-IDF: vocab=${vocabSize}, rows=${df.rowCount}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `vocab=${Object.keys(state.vocab).length} terms, max=${state.maxFeatures}`;
  },
};

registerTransform(tfidf);
export { tfidf };
