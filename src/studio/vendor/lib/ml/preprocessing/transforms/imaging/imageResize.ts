import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { dfReplaceColumn } from "../../types";
import { registerTransform } from "../../registry";
import { columnNameOf, decodeImagePixels, storeProcessedMedia } from "./imageIO";
import { encodeNpyFloat32 } from "@/lib/dataHub/npyWriter";

interface Params { column: string; targetHeight: number; targetWidth: number; channels: 1 | 3 | 4; method: "bilinear" | "nearest"; }
interface State { targetHeight: number; targetWidth: number; channels: 1 | 3 | 4; method: string; }

// Bilinear resize of flat pixel array [H×W×C] → [targetH×targetW×C]
function bilinearResize(data: Uint8ClampedArray, srcH: number, srcW: number, dstH: number, dstW: number, ch: number): Float32Array {
  const out = new Float32Array(dstH * dstW * ch);
  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const sx = (x / (dstW - 1 || 1)) * (srcW - 1);
      const sy = (y / (dstH - 1 || 1)) * (srcH - 1);
      const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, srcW - 1);
      const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, srcH - 1);
      const fx = sx - x0, fy = sy - y0;
      for (let c = 0; c < ch; c++) {
        const v00 = data[(y0 * srcW + x0) * 4 + c] / 255;
        const v01 = data[(y0 * srcW + x1) * 4 + c] / 255;
        const v10 = data[(y1 * srcW + x0) * 4 + c] / 255;
        const v11 = data[(y1 * srcW + x1) * 4 + c] / 255;
        out[(y * dstW + x) * ch + c] = v00 * (1 - fx) * (1 - fy) + v01 * fx * (1 - fy) + v10 * (1 - fx) * fy + v11 * fx * fy;
      }
    }
  }
  return out;
}

function nearestResize(data: Uint8ClampedArray, srcH: number, srcW: number, dstH: number, dstW: number, ch: number): Float32Array {
  const out = new Float32Array(dstH * dstW * ch);
  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const sx = Math.round((x / (dstW - 1 || 1)) * (srcW - 1));
      const sy = Math.round((y / (dstH - 1 || 1)) * (srcH - 1));
      for (let c = 0; c < ch; c++) {
        out[(y * dstW + x) * ch + c] = data[(sy * srcW + sx) * 4 + c] / 255;
      }
    }
  }
  return out;
}

const imageResize: Transform<Params, State> = {
  id: "image-resize",
  name: "Image Resizing",
  category: "imaging",
  priority: 8,
  description: "Resize image columns to a fixed [H, W] using bilinear or nearest-neighbor interpolation.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Image column (data URL strings)", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      targetHeight: { type: "number", label: "Target height (px)", minimum: 1, default: 224 },
      targetWidth: { type: "number", label: "Target width (px)", minimum: 1, default: 224 },
      channels: { type: "select", label: "Channels", enum: [1, 3, 4], default: 3 },
      method: { type: "select", label: "Resize method", enum: ["bilinear", "nearest"], default: "bilinear" },
    },
    required: ["column", "targetHeight", "targetWidth"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { targetHeight: params.targetHeight ?? 224, targetWidth: params.targetWidth ?? 224, channels: params.channels ?? 3, method: params.method ?? "bilinear" };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    // In browser/worker: uses OffscreenCanvas; in Node/test: skip and return placeholder
    const col = df.columns.find(c => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };

    // Store resize params; actual rasterization happens when the UI processes the tensor
    // The column values remain as data URL strings with resize metadata attached. `imageShape`
    // is the deterministic source of truth Model Builder's input-shape inference prefers over
    // guessing from a row's raw (pre-resize) width/height — see tfCodeGenerator.ts.
    return {
      df: { ...df, metadata: { ...df.metadata, imageShape: [state.targetHeight, state.targetWidth, state.channels] } },
      diagnostics: [`image-resize: configured ${state.targetHeight}×${state.targetWidth}×${state.channels} (${state.method}); pixel decode requires OffscreenCanvas at runtime`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  // Real pixel work — decodes each row's media_ref (or data: URL), resizes via the
  // bilinear/nearest helpers above, and stores the result as a .npy tensor blob (not a
  // re-encoded image — the resize helpers can target 1/3/4 channels, which doesn't map
  // cleanly onto canvas ImageData's fixed RGBA layout the way imageAugment's output does).
  async transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
    const col = df.columns.find((c) => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    const resizeFn = state.method === "nearest" ? nearestResize : bilinearResize;
    const newValues: CellValue[] = [];
    let failed = 0;
    for (const cell of col.values) {
      if (typeof cell !== "string" || !cell) {
        newValues.push(null);
        continue;
      }
      const decoded = await decodeImagePixels(cell);
      if (!decoded) {
        newValues.push(null);
        failed++;
        continue;
      }
      const resized = resizeFn(
        decoded.data,
        decoded.height,
        decoded.width,
        state.targetHeight,
        state.targetWidth,
        state.channels,
      );
      const blob = encodeNpyFloat32(resized, [state.targetHeight, state.targetWidth, state.channels]);
      const key = await storeProcessedMedia(blob, "prepflow-image-resize");
      newValues.push(key);
    }
    const newCol: Column = { ...col, values: newValues };
    const diagnostics = [
      `image-resize: resized ${df.rowCount - failed}/${df.rowCount} image(s) to ${state.targetHeight}×${state.targetWidth}×${state.channels} (${state.method}); each output cell is now a .npy tensor blob key`,
    ];
    if (failed) diagnostics.push(`${failed} row(s) could not be decoded and were left blank.`);
    const resized = dfReplaceColumn(df, newCol);
    return {
      df: { ...resized, metadata: { ...df.metadata, imageShape: [state.targetHeight, state.targetWidth, state.channels] } },
      diagnostics,
    };
  },

  async fitAsync(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    const result = await this.transformAsync!(df, params, state);
    return { result, state };
  },
};

registerTransform(imageResize);
export { imageResize, bilinearResize, nearestResize };
