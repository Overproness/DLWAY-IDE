import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { dfReplaceColumn } from "../../types";
import { registerTransform } from "../../registry";
import { columnNameOf, decodeImageBitmap, storeProcessedMedia, mulberry32 } from "./imageIO";

interface Params {
  column: string;
  flipHorizontal: boolean;
  flipVertical: boolean;
  rotationRange: number;
  brightnessRange: number;
  cropFraction: number;
  applyAtInference: boolean;
  randomSeed: number;
}
interface State {
  flipHorizontal: boolean;
  flipVertical: boolean;
  rotationRange: number;
  brightnessRange: number;
  cropFraction: number;
  applyAtInference: boolean;
  randomSeed: number;
}

const imageAugment: Transform<Params, State> = {
  id: "image-augment",
  name: "Image Spatial Augmentation",
  category: "imaging",
  priority: 8,
  description: "Apply random flips, rotation, brightness, and crop augmentations. Uses TF.js image ops in the worker.",
  workerRequired: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Image column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      flipHorizontal: { type: "boolean", label: "Random horizontal flip", default: true },
      flipVertical: { type: "boolean", label: "Random vertical flip", default: false },
      rotationRange: { type: "number", label: "Max rotation (degrees)", minimum: 0, maximum: 180, default: 15 },
      brightnessRange: { type: "number", label: "Max brightness delta (0-1)", minimum: 0, maximum: 1, default: 0.1 },
      cropFraction: { type: "number", label: "Min crop fraction (0-1)", minimum: 0.1, maximum: 1, default: 0.9 },
      applyAtInference: { type: "boolean", label: "Apply augmentation at inference", default: false },
      randomSeed: { type: "number", label: "Random seed", default: 42 },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    return {
      flipHorizontal: params.flipHorizontal ?? true,
      flipVertical: params.flipVertical ?? false,
      rotationRange: params.rotationRange ?? 15,
      brightnessRange: params.brightnessRange ?? 0.1,
      cropFraction: params.cropFraction ?? 0.9,
      applyAtInference: params.applyAtInference ?? false,
      randomSeed: params.randomSeed ?? 42,
    };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };

    // Actual augmentation uses TF.js image ops in the worker at render-time
    // For the pipeline runner, record the config and defer pixel-level ops
    return {
      df,
      diagnostics: [
        `image-augment: configured (flip_h=${state.flipHorizontal}, rot=${state.rotationRange}°, bright=±${state.brightnessRange}); applied per-batch in worker`,
      ],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  // Real pixel work — flip/rotate/crop compose as one canvas transform per row (crop is done via
  // drawImage's source-rect, which resizes the crop back to the original dimensions in the same
  // call), then brightness is applied as a per-pixel RGB delta. Seeded per-row (randomSeed + row
  // index) so a fixed seed reproduces the same augmentations across runs.
  async transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
    const col = df.columns.find((c) => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    const newValues: CellValue[] = [];
    let failed = 0;
    for (let i = 0; i < col.values.length; i++) {
      const cell = col.values[i];
      if (typeof cell !== "string" || !cell) {
        newValues.push(null);
        continue;
      }
      const bitmap = await decodeImageBitmap(cell);
      if (!bitmap) {
        newValues.push(null);
        failed++;
        continue;
      }
      const rand = mulberry32((state.randomSeed | 0) + i);
      const width = bitmap.width;
      const height = bitmap.height;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        newValues.push(null);
        failed++;
        continue;
      }
      const flipH = state.flipHorizontal && rand() < 0.5;
      const flipV = state.flipVertical && rand() < 0.5;
      const angleRad = ((rand() * 2 - 1) * state.rotationRange * Math.PI) / 180;
      const cropFrac = state.cropFraction + rand() * (1 - state.cropFraction);
      const cropW = Math.max(1, Math.round(width * cropFrac));
      const cropH = Math.max(1, Math.round(height * cropFrac));
      const cropX = Math.round(rand() * (width - cropW));
      const cropY = Math.round(rand() * (height - cropH));
      const brightnessDelta = (rand() * 2 - 1) * state.brightnessRange * 255;

      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      ctx.rotate(angleRad);
      ctx.translate(-width / 2, -height / 2);
      ctx.drawImage(bitmap, cropX, cropY, cropW, cropH, 0, 0, width, height);
      ctx.restore();

      if (brightnessDelta !== 0) {
        const imageData = ctx.getImageData(0, 0, width, height);
        const data = imageData.data;
        for (let p = 0; p < data.length; p += 4) {
          data[p] = Math.min(255, Math.max(0, data[p] + brightnessDelta));
          data[p + 1] = Math.min(255, Math.max(0, data[p + 1] + brightnessDelta));
          data[p + 2] = Math.min(255, Math.max(0, data[p + 2] + brightnessDelta));
        }
        ctx.putImageData(imageData, 0, 0);
      }

      const blob = await canvas.convertToBlob({ type: "image/png" });
      const key = await storeProcessedMedia(blob, "prepflow-image-augment");
      newValues.push(key);
    }
    const newCol: Column = { ...col, values: newValues };
    const diagnostics = [
      `image-augment: augmented ${df.rowCount - failed}/${df.rowCount} image(s) (flip_h=${state.flipHorizontal}, flip_v=${state.flipVertical}, rot=±${state.rotationRange}°, bright=±${state.brightnessRange}, crop≥${state.cropFraction}, seed=${state.randomSeed})`,
    ];
    if (failed) diagnostics.push(`${failed} row(s) could not be decoded and were left blank.`);
    return { df: dfReplaceColumn(df, newCol), diagnostics };
  },

  async fitAsync(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    const result = await this.transformAsync!(df, params, state);
    return { result, state };
  },
};

registerTransform(imageAugment);
export { imageAugment };
