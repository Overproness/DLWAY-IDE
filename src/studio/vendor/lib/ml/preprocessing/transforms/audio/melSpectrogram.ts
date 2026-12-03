import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { column: string; sampleRate: number; frameLength: number; hopLength: number; numMels: number; fMin: number; fMax: number; logScale: boolean; }
interface State { hannWindow: number[]; melFilterbank: number[][]; frameLength: number; hopLength: number; numMels: number; logScale: boolean; sampleRate: number; }

function hzToMel(hz: number): number { return 2595 * Math.log10(1 + hz / 700); }
function melToHz(mel: number): number { return 700 * (10 ** (mel / 2595) - 1); }

function buildMelFilterbank(fftBins: number, sampleRate: number, numMels: number, fMin: number, fMax: number): number[][] {
  const melMin = hzToMel(fMin);
  const melMax = hzToMel(fMax);
  const melPoints = Array.from({ length: numMels + 2 }, (_, i) => melMin + i * (melMax - melMin) / (numMels + 1));
  const freqPoints = melPoints.map(melToHz);
  const binPoints = freqPoints.map(f => Math.floor((fftBins + 1) * f / sampleRate));

  const filterbank: number[][] = [];
  for (let m = 0; m < numMels; m++) {
    const filter = new Array(fftBins).fill(0);
    const left = binPoints[m], center = binPoints[m + 1], right = binPoints[m + 2];
    for (let k = left; k < center; k++) filter[k] = (k - left) / (center - left || 1);
    for (let k = center; k < right; k++) filter[k] = (right - k) / (right - center || 1);
    filterbank.push(filter);
  }
  return filterbank;
}

// Naive DFT magnitude for small FFT sizes; real code would use FFT
function rfftMagnitude(frame: number[]): number[] {
  const n = frame.length;
  const half = Math.floor(n / 2) + 1;
  const mag = new Array(half);
  for (let k = 0; k < half; k++) {
    let re = 0, im = 0;
    for (let t = 0; t < n; t++) {
      const angle = (2 * Math.PI * k * t) / n;
      re += frame[t] * Math.cos(angle);
      im -= frame[t] * Math.sin(angle);
    }
    mag[k] = Math.sqrt(re * re + im * im);
  }
  return mag;
}

const melSpectrogram: Transform<Params, State> = {
  id: "mel-spectrogram",
  name: "Mel Spectrogram Extraction",
  category: "audio",
  priority: 7,
  description: "Convert PCM waveform columns to log-mel spectrograms using a Hann window and triangular mel filterbank.",
  workerRequired: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Waveform column (JSON float array)", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      sampleRate: { type: "number", label: "Sample rate (Hz)", default: 16000 },
      frameLength: { type: "number", label: "FFT frame length (samples)", default: 512 },
      hopLength: { type: "number", label: "Hop length (samples)", default: 160 },
      numMels: { type: "number", label: "Number of mel bands", minimum: 1, default: 80 },
      fMin: { type: "number", label: "Min frequency (Hz)", minimum: 0, default: 0 },
      fMax: { type: "number", label: "Max frequency (Hz)", default: 8000 },
      logScale: { type: "boolean", label: "Log-scale (log(x + 1e-6))", default: true },
    },
    required: ["column"],
  },

  fit(_df: DataFrame, params: Params): State {
    const frameLength = params.frameLength ?? 512;
    const numMels = params.numMels ?? 80;
    const sampleRate = params.sampleRate ?? 16000;
    const fftBins = Math.floor(frameLength / 2) + 1;

    const hannWindow = Array.from({ length: frameLength }, (_, i) =>
      0.5 - 0.5 * Math.cos(2 * Math.PI * i / (frameLength - 1))
    );
    const melFilterbank = buildMelFilterbank(fftBins, sampleRate, numMels, params.fMin ?? 0, params.fMax ?? sampleRate / 2);

    return { hannWindow, melFilterbank, frameLength, hopLength: params.hopLength ?? 160, numMels, logScale: params.logScale ?? true, sampleRate };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    const { hannWindow, melFilterbank, frameLength, hopLength, numMels, logScale } = state;
    let processed = 0;
    const values = col.values.map(v => {
      if (v == null) return null;
      let samples: number[];
      try { samples = typeof v === "string" ? JSON.parse(v) as number[] : [Number(v)]; }
      catch { return v; }

      const frames: number[][] = [];
      for (let start = 0; start + frameLength <= samples.length; start += hopLength) {
        const frame = samples.slice(start, start + frameLength).map((s, i) => s * hannWindow[i]);
        const mag = rfftMagnitude(frame);
        // Apply mel filterbank: [numMels] dot product
        const mel = melFilterbank.map(filter => filter.reduce((acc, w, k) => acc + w * (mag[k] ?? 0), 0));
        frames.push(logScale ? mel.map(m => Math.log(m + 1e-6)) : mel);
      }
      processed++;
      return JSON.stringify(frames); // [time_frames × numMels]
    });

    return {
      df: { ...df, columns: df.columns.map(c => c.name === params.column ? { ...c, values } : c) },
      diagnostics: [`mel-spectrogram: processed ${processed} waveforms → [time × ${numMels}] log-mel`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(melSpectrogram);
export { melSpectrogram, buildMelFilterbank };
