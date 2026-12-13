import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  modelId: string;
  pooling: "mean" | "cls";
  normalize: boolean;
  batchSize: number;
}
interface State { modelId: string; dimension: number; pooling: string; normalize: boolean; }

/** The column the "column" setting names: a text, or a list of one (what a column picker keeps). */
const columnNameOf = (value: unknown): string => (Array.isArray(value) ? String(value[0] ?? "") : typeof value === "string" ? value : "");

// L2 normalize a vector in-place
function l2Normalize(vec: number[]): number[] {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map(v => v / norm);
}

/** The embeddings of the text column, and how many numbers each has. */
async function embedTexts(df: DataFrame, params: Params, state: State): Promise<{ result: TransformResult; dimension: number }> {
  const name = columnNameOf(params.column);
  const col = df.columns.find(c => c.name === name);
  if (!col) return { result: { df, diagnostics: [`Column "${name}" not found`] }, dimension: state.dimension };

  // Dynamically import @huggingface/transformers - available in worker context
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hf = (globalThis as Record<string, unknown>)["HF"] as any
    ?? await import("@huggingface/transformers").catch(() => null);

  if (!hf) {
    return { result: { df, diagnostics: ["sentence-embed: @huggingface/transformers not available in this context"] }, dimension: state.dimension };
  }
  (await import("@/lib/ai/runtime-assets")).configureInternalModels(hf.env);

  const pipe = await hf.pipeline("feature-extraction", state.modelId, { revision: "main" });

  const texts = col.values.map(v => (v == null ? "" : String(v)));
  const batchSize = params.batchSize ?? 32;
  const allEmbeds: number[][] = [];

  for (let start = 0; start < texts.length; start += batchSize) {
    const batch = texts.slice(start, start + batchSize);
    const outputs = await pipe(batch, { pooling: state.pooling, normalize: false });
    for (let i = 0; i < batch.length; i++) {
      // Output shape: [batch, seq_len, hidden] or [batch, hidden] depending on pooling
      let vec: number[] = Array.from(outputs[i]?.data ?? outputs[i] ?? []) as number[];
      if (state.normalize) vec = l2Normalize(vec);
      allEmbeds.push(vec);
    }
  }

  const dimension = allEmbeds[0]?.length ?? 0;

  // Build one column per embedding dimension
  const existingCols = df.columns.filter(c => c.name !== name);
  const embedCols = Array.from({ length: dimension }, (_, j) => ({
    name: `embed_${j}`,
    type: "float64" as const,
    values: allEmbeds.map(e => e[j] ?? null),
  }));

  return {
    result: {
      df: { ...df, columns: [...existingCols, ...embedCols] },
      diagnostics: [`Embedded ${texts.length} rows -> dim=${dimension} using ${state.modelId}`],
    },
    dimension,
  };
}

const sentenceEmbed: Transform<Params, State> = {
  id: "sentence-embed",
  name: "Sentence Embedding (HF Transformers)",
  category: "text",
  priority: 8,
  description: "Produce dense sentence embeddings via a Hugging Face Transformers.js feature-extraction pipeline.",
  workerRequired: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Text column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      modelId: { type: "string", label: "Model ID", default: "Xenova/all-MiniLM-L6-v2" },
      pooling: { type: "select", label: "Pooling strategy", enum: ["mean", "cls"], default: "mean" },
      normalize: { type: "boolean", label: "L2 normalize embeddings", default: true },
      batchSize: { type: "number", label: "Batch size", minimum: 1, default: 32 },
    },
    required: ["column"],
  },

  fit(df: DataFrame, params: Params): State {
    // Dimension is discovered on first embed; default to -1 until known
    // The actual model load happens in transform() in the worker context
    return {
      modelId: params.modelId ?? "Xenova/all-MiniLM-L6-v2",
      dimension: -1,
      pooling: params.pooling ?? "mean",
      normalize: params.normalize ?? true,
    };
  },

  // The model is loaded and run in transformAsync / fitAsync, which the runner awaits (pipeline.ts, the worker, the graph): a model cannot be waited for here. This only checks the table.
  // (Before, this returned the promise as if it were the result, so a run read `result.df` of a promise and found nothing.)
  transform(df: DataFrame, params: Params, state: State): TransformResult {
    if (!df.columns.some(c => c.name === columnNameOf(params.column))) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    return { df, diagnostics: [`sentence-embed: ${state.modelId} embeds the texts when the flow runs`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  async transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
    return (await embedTexts(df, params, state)).result;
  },

  /** The embedding's size is learned from the first run and kept in the state. */
  async fitAsync(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    const { result, dimension } = await embedTexts(df, params, state);
    return { result, state: { ...state, dimension } };
  },

  describeFit(state: State) {
    return `${state.modelId} dim=${state.dimension === -1 ? "?" : state.dimension}`;
  },
};

registerTransform(sentenceEmbed);
export { sentenceEmbed };
