import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { column: string; sourceSampleRate: number; targetSampleRate: number; }
interface State { sourceSampleRate: number; targetSampleRate: number; }

function linearResample(src: number[], srcRate: number, dstRate: number): number[] {
  const outLen = Math.round(src.length * dstRate / srcRate);
  const out = new Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const p = i * srcRate / dstRate;
    const i0 = Math.floor(p);
    const i1 = Math.min(i0 + 1, src.length - 1);
    const frac = p - i0;
    out[i] = src[i0] * (1 - frac) + src[i1] * frac;
  }
  return out;
}

const resampleWaveform: Transform<Params, State> = {
  id: "resample-waveform",
  name: "Audio Waveform Resampling",
  category: "audio",
  priority: 7,
  description: "Resample PCM waveform columns to a target sample rate using linear interpolation.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Waveform column (JSON float array)", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      sourceSampleRate: { type: "number", label: "Source sample rate (Hz)", minimum: 1, default: 44100 },
      targetSampleRate: { type: "number", label: "Target sample rate (Hz)", minimum: 1, default: 16000 },
    },
    required: ["column", "sourceSampleRate", "targetSampleRate"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { sourceSampleRate: params.sourceSampleRate, targetSampleRate: params.targetSampleRate };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    const { sourceSampleRate, targetSampleRate } = state;
    let processed = 0;
    const values = col.values.map(v => {
      if (v == null) return null;
      let samples: number[];
      try {
        samples = typeof v === "string" ? JSON.parse(v) as number[] : [Number(v)];
      } catch { return v; }
      const resampled = linearResample(samples, sourceSampleRate, targetSampleRate);
      processed++;
      return JSON.stringify(resampled);
    });

    return {
      df: { ...df, columns: df.columns.map(c => c.name === params.column ? { ...c, values } : c) },
      diagnostics: [`Resampled ${processed} waveforms: ${sourceSampleRate}Hz → ${targetSampleRate}Hz`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(resampleWaveform);
export { resampleWaveform, linearResample };
