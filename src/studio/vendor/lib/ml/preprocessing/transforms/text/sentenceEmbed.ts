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

// L2 normalize a vector in-place
function l2Normalize(vec: number[]): number[] {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map(v => v / norm);
}

async function transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
  const col = df.columns.find(c => c.name === params.column);
  if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

  // Dynamically import @huggingface/transformers - available in worker context
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hf = (globalThis as Record<string, unknown>)["HF"] as any
    ?? await import("@huggingface/transformers").catch(() => null);

  if (!hf) {
    return { df, diagnostics: ["sentence-embed: @huggingface/transformers not available in this context"] };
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
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let vec: number[] = Array.from(outputs[i]?.data ?? outputs[i] ?? []) as number[];
      if (state.normalize) vec = l2Normalize(vec);
      allEmbeds.push(vec);
    }
  }

  const dimension = allEmbeds[0]?.length ?? 0;

  // Build one column per embedding dimension
  const existingCols = df.columns.filter(c => c.name !== params.column);
  const embedCols = Array.from({ length: dimension }, (_, j) => ({
    name: `embed_${j}`,
    type: "float64" as const,
    values: allEmbeds.map(e => e[j] ?? null),
  }));

  return {
    df: { ...df, columns: [...existingCols, ...embedCols] },
    diagnostics: [`Embedded ${texts.length} rows -> dim=${dimension} using ${state.modelId}`],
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

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    return transformAsync(df, params, state) as unknown as TransformResult;
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `${state.modelId} dim=${state.dimension === -1 ? "?" : state.dimension}`;
  },
};

registerTransform(sentenceEmbed);
export { sentenceEmbed };
