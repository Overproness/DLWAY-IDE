import type { Transform, DataFrame, TransformResult, CellValue } from "../../types";
import { dfAddColumn, dfFilterRows } from "../../types";
import { registerTransform } from "../../registry";
import { columnNameOf, decodeImagePixels } from "./imageIO";

function toGrayscale(data: Uint8ClampedArray, width: number, height: number): Float32Array {
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  return gray;
}

// 3×3 Laplacian kernel [[0,1,0],[1,-4,1],[0,1,0]] — a standard blur-detection measure: a
// sharp image has high-variance edge responses, a blurry one has low-variance responses.
function laplacianVariance(gray: Float32Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;
  const responses: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      responses.push(gray[idx - width] + gray[idx + width] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx]);
    }
  }
  const mean = responses.reduce((s, v) => s + v, 0) / responses.length;
  return responses.reduce((s, v) => s + (v - mean) ** 2, 0) / responses.length;
}

interface Params { column: string; varianceThreshold: number; mode: "flag" | "remove"; }
interface State { varianceThreshold: number; mode: string; }

const imageQualityCheck: Transform<Params, State> = {
  id: "image-quality-check",
  name: "Image Quality / Blur Detection",
  category: "imaging",
  priority: 7,
  description: "Detect blurry/low-quality images using Laplacian variance. Requires TF.js in worker.",
  workerRequired: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Image column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      varianceThreshold: { type: "number", label: "Laplacian variance threshold (< = blurry)", minimum: 0, default: 100 },
      mode: { type: "select", label: "On blur detected", enum: ["flag", "remove"], default: "flag" },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { varianceThreshold: params.varianceThreshold ?? 100, mode: params.mode ?? "flag" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    // Pixel-level Laplacian convolution requires TF.js conv2d in worker
    // This stub records config; actual blur detection executed by the worker at runtime
    return {
      df: { ...df, columns: [...df.columns, { name: "is_blurry", type: "boolean", values: new Array(df.rowCount).fill(null) }] },
      diagnostics: [`image-quality-check: Laplacian variance threshold=${state.varianceThreshold}; requires worker decode`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  // Real pixel work — grayscale + 3×3 Laplacian convolution + variance, compared against
  // varianceThreshold. Rows that fail to decode are left un-flagged (null) rather than assumed
  // sharp or blurry, and are kept even in "remove" mode.
  async transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
    const col = df.columns.find((c) => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    const blurryFlags: CellValue[] = [];
    let failed = 0;
    for (const cell of col.values) {
      if (typeof cell !== "string" || !cell) {
        blurryFlags.push(null);
        continue;
      }
      const decoded = await decodeImagePixels(cell);
      if (!decoded) {
        blurryFlags.push(null);
        failed++;
        continue;
      }
      const gray = toGrayscale(decoded.data, decoded.width, decoded.height);
      const variance = laplacianVariance(gray, decoded.width, decoded.height);
      blurryFlags.push(variance < state.varianceThreshold);
    }
    const withColumn = dfAddColumn(df, { name: "is_blurry", type: "boolean", values: blurryFlags });
    const blurryCount = blurryFlags.filter((v) => v === true).length;
    const decodeNote = failed ? ` (${failed} row(s) could not be decoded and were left unflagged)` : "";

    if (state.mode === "remove") {
      const mask = blurryFlags.map((v) => v !== true);
      return {
        df: dfFilterRows(withColumn, mask),
        diagnostics: [
          `image-quality-check: removed ${blurryCount} blurry image(s) (Laplacian variance < ${state.varianceThreshold})${decodeNote}`,
        ],
      };
    }
    return {
      df: withColumn,
      diagnostics: [
        `image-quality-check: flagged ${blurryCount}/${df.rowCount} image(s) as blurry (Laplacian variance < ${state.varianceThreshold})${decodeNote}`,
      ],
    };
  },

  async fitAsync(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    const result = await this.transformAsync!(df, params, state);
    return { result, state };
  },
};

registerTransform(imageQualityCheck);
export { imageQualityCheck };
