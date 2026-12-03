// Spectra: periodogram, Welch's averaged power spectral density and the spectrogram, with the defaults and scalings of
// scipy.signal.welch / periodogram / spectrogram (one-sided, "density" scaling, constant detrend, periodic windows).

import { fft } from "./fft";
import { windowOf, type WindowName } from "./windows";

export type Detrend = "constant" | "linear" | "none";
export type Scaling = "density" | "spectrum";

export function detrendSegment(x: ArrayLike<number>, kind: Detrend): Float64Array {
  const n = x.length;
  const out = Float64Array.from(x);
  if (kind === "none" || n === 0) return out;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += out[i];
  mean /= n;
  if (kind === "constant") {
    for (let i = 0; i < n; i++) out[i] -= mean;
    return out;
  }
  // Least-squares straight line.
  const tMean = (n - 1) / 2;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - tMean) * (out[i] - mean);
    den += (i - tMean) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  for (let i = 0; i < n; i++) out[i] -= mean + slope * (i - tMean);
  return out;
}

export interface SpectrumOptions {
  /** Samples per segment. Default 256, or the signal's length if that is shorter. */
  segmentLength?: number;
  /** Samples shared by neighbouring segments. Default half a segment. */
  overlap?: number;
  window?: WindowName;
  detrend?: Detrend;
  scaling?: Scaling;
}

export interface Spectrum {
  frequencies: Float64Array;
  power: Float64Array;
}

function segmentPower(segment: Float64Array, win: Float64Array, sampleRate: number, scaling: Scaling): Float64Array {
  const n = segment.length;
  const windowed = new Float64Array(n);
  for (let i = 0; i < n; i++) windowed[i] = segment[i] * win[i];
  const { re, im } = fft(windowed);
  const bins = Math.floor(n / 2) + 1;
  let sumW = 0;
  let sumW2 = 0;
  for (let i = 0; i < n; i++) {
    sumW += win[i];
    sumW2 += win[i] * win[i];
  }
  const scale = scaling === "density" ? 1 / (sampleRate * sumW2) : 1 / (sumW * sumW);
  const out = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    let p = (re[k] * re[k] + im[k] * im[k]) * scale;
    // One-sided: the energy of the negative frequencies is folded in, except at 0 Hz and (for an even length) at Nyquist.
    if (k > 0 && !(n % 2 === 0 && k === bins - 1)) p *= 2;
    out[k] = p;
  }
  return out;
}

/** Welch's method: the mean of the power spectra of overlapping, windowed segments (scipy.signal.welch). */
export function welch(x: ArrayLike<number>, sampleRate: number, options: SpectrumOptions = {}): Spectrum {
  const n = x.length;
  if (n === 0) throw new Error("There is no signal to analyse.");
  const segLen = Math.min(options.segmentLength ?? 256, n);
  const overlap = Math.min(options.overlap ?? Math.floor(segLen / 2), segLen - 1);
  const step = segLen - overlap;
  const win = windowOf(options.window ?? "hann", segLen);
  const detrend = options.detrend ?? "constant";
  const scaling = options.scaling ?? "density";
  const count = Math.floor((n - overlap) / step);
  const bins = Math.floor(segLen / 2) + 1;
  const sum = new Float64Array(bins);
  for (let s = 0; s < count; s++) {
    const seg = detrendSegment(Array.prototype.slice.call(x, s * step, s * step + segLen), detrend);
    const p = segmentPower(seg, win, sampleRate, scaling);
    for (let k = 0; k < bins; k++) sum[k] += p[k];
  }
  for (let k = 0; k < bins; k++) sum[k] /= count;
  const frequencies = new Float64Array(bins);
  for (let k = 0; k < bins; k++) frequencies[k] = (k * sampleRate) / segLen;
  return { frequencies, power: sum };
}

/** One windowed spectrum of the whole signal (scipy.signal.periodogram). */
export function periodogram(x: ArrayLike<number>, sampleRate: number, options: Omit<SpectrumOptions, "segmentLength" | "overlap"> = {}): Spectrum {
  return welch(x, sampleRate, { ...options, segmentLength: x.length, overlap: 0 });
}

export interface SpectrogramResult {
  frequencies: Float64Array;
  /** The time at the centre of each frame, in seconds. */
  times: Float64Array;
  /** frames[i][k]: power of frame i at frequency k. */
  frames: Float64Array[];
}

/** The spectrum of each overlapping frame (scipy.signal.spectrogram with mode "psd"). */
export function spectrogram(x: ArrayLike<number>, sampleRate: number, options: SpectrumOptions = {}): SpectrogramResult {
  const n = x.length;
  const segLen = Math.min(options.segmentLength ?? 256, n);
  const overlap = Math.min(options.overlap ?? Math.floor(segLen / 8), segLen - 1);
  const step = segLen - overlap;
  const win = windowOf(options.window ?? "hann", segLen);
  const detrend = options.detrend ?? "none";
  const scaling = options.scaling ?? "density";
  const count = Math.floor((n - overlap) / step);
  const frames: Float64Array[] = [];
  const times = new Float64Array(count);
  for (let s = 0; s < count; s++) {
    const seg = detrendSegment(Array.prototype.slice.call(x, s * step, s * step + segLen), detrend);
    frames.push(segmentPower(seg, win, sampleRate, scaling));
    times[s] = (segLen / 2 + s * step) / sampleRate;
  }
  const bins = Math.floor(segLen / 2) + 1;
  const frequencies = new Float64Array(bins);
  for (let k = 0; k < bins; k++) frequencies[k] = (k * sampleRate) / segLen;
  return { frequencies, times, frames };
}

/** The amplitude of each frequency of the mean-removed, windowed signal: a pure tone of amplitude A shows as about A. For plots and the dominant frequency. */
export function amplitudeSpectrum(x: ArrayLike<number>, sampleRate: number, window: WindowName = "hann"): Spectrum {
  const n = x.length;
  const win = windowOf(window, n);
  const seg = detrendSegment(x, "constant");
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    seg[i] *= win[i];
    sumW += win[i];
  }
  const { re, im } = fft(seg);
  const bins = Math.floor(n / 2) + 1;
  const power = new Float64Array(bins);
  const frequencies = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    power[k] = (Math.hypot(re[k], im[k]) * (k === 0 || (n % 2 === 0 && k === bins - 1) ? 1 : 2)) / sumW;
    frequencies[k] = (k * sampleRate) / n;
  }
  return { frequencies, power };
}
