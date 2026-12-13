import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { dfReplaceColumn } from "../../types";
import { registerTransform } from "../../registry";
import { columnNameOf, decodeImagePixels, storeProcessedMedia } from "./imageIO";
import { encodeNpyFloat32 } from "@/lib/dataHub/npyWriter";

interface Params { column: string; channelMeans?: number[]; channelStds?: number[]; }
interface State { channelMeans: number[]; channelStds: number[]; }

// ImageNet defaults (RGB)
const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD  = [0.229, 0.224, 0.225];

const imageNormalize: Transform<Params, State> = {
  id: "image-normalize",
  name: "Image Channel Normalization",
  category: "imaging",
  priority: 8,
  description: "Per-channel mean/std normalization. Defaults to ImageNet statistics.",
  workerRequired: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Image column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      channelMeans: { type: "numberList", label: "Mean of each colour channel", description: "One number per channel, such as 0.485, 0.456, 0.406. Leave empty for the ImageNet averages." },
      channelStds: { type: "numberList", label: "Spread of each colour channel", description: "One number per channel, such as 0.229, 0.224, 0.225. Leave empty for the ImageNet values." },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    return {
      channelMeans: params.channelMeans ?? IMAGENET_MEAN,
      channelStds: params.channelStds ?? IMAGENET_STD,
    };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    return {
      df,
      diagnostics: [
        `image-normalize: mean=[${state.channelMeans.map(v => v.toFixed(3)).join(", ")}] std=[${state.channelStds.map(v => v.toFixed(3)).join(", ")}]; applied at pixel-decode time`,
      ],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `mean=[${state.channelMeans.map(v => v.toFixed(3)).join(",")}]`;
  },

  // Real pixel work — normalized values routinely go negative (mean-shifted), so they can't
  // round-trip through a standard 0–255 image codec the way imageAugment's output can; stored
  // as a .npy float32 tensor blob instead, same as imageResize's output.
  async transformAsync(df: DataFrame, params: Params, state: State): Promise<TransformResult> {
    const col = df.columns.find((c) => c.name === columnNameOf(params.column));
    if (!col) return { df, diagnostics: [`Column "${columnNameOf(params.column)}" not found`] };
    const numChannels = state.channelMeans.length;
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
      const { width, height, data } = decoded;
      const out = new Float32Array(width * height * numChannels);
      for (let i = 0; i < width * height; i++) {
        for (let c = 0; c < numChannels; c++) {
          const raw = data[i * 4 + c] / 255;
          out[i * numChannels + c] = (raw - state.channelMeans[c]) / state.channelStds[c];
        }
      }
      const blob = encodeNpyFloat32(out, [height, width, numChannels]);
      const key = await storeProcessedMedia(blob, "prepflow-image-normalize");
      newValues.push(key);
    }
    const newCol: Column = { ...col, values: newValues };
    const diagnostics = [
      `image-normalize: normalized ${df.rowCount - failed}/${df.rowCount} image(s), mean=[${state.channelMeans.map((v) => v.toFixed(3)).join(", ")}] std=[${state.channelStds.map((v) => v.toFixed(3)).join(", ")}]; each output cell is now a .npy tensor blob key`,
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

registerTransform(imageNormalize);
export { imageNormalize, IMAGENET_MEAN, IMAGENET_STD };
