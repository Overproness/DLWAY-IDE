// Features of a window of samples, the step between a recording and a model: what a window of accelerometer readings looks like
// as a single row. Time-domain statistics follow NumPy / SciPy (population standard deviation, biased skewness and kurtosis, linear
// percentiles), and the frequency features are read from the windowed amplitude spectrum.

import { amplitudeSpectrum, periodogram } from "./spectral";
import { findPeaks } from "./peaks";

export const TIME_FEATURES = ["mean", "std", "min", "max", "range", "rms", "median", "iqr", "skew", "kurtosis", "zero_crossings", "mean_abs_change", "slope", "peak_count"] as const;
export const FREQUENCY_FEATURES = ["dominant_frequency", "spectral_centroid", "spectral_entropy", "total_power"] as const;
export type TimeFeature = (typeof TIME_FEATURES)[number];
export type FrequencyFeature = (typeof FREQUENCY_FEATURES)[number];
export type WindowFeature = TimeFeature | FrequencyFeature;

export const ALL_FEATURES: readonly WindowFeature[] = [...TIME_FEATURES, ...FREQUENCY_FEATURES];

export const FEATURE_LABELS: Record<WindowFeature, string> = {
  mean: "Mean",
  std: "Standard deviation",
  min: "Smallest value",
  max: "Largest value",
  range: "Range (largest − smallest)",
  rms: "Root mean square",
  median: "Median",
  iqr: "Interquartile range",
  skew: "Skewness",
  kurtosis: "Kurtosis",
  zero_crossings: "Crossings of the mean",
  mean_abs_change: "Mean absolute change",
  slope: "Slope per sample",
  peak_count: "Number of peaks",
  dominant_frequency: "Dominant frequency (Hz)",
  spectral_centroid: "Spectral centroid (Hz)",
  spectral_entropy: "Spectral entropy (0–1)",
  total_power: "Total power",
};

/** numpy.percentile with linear interpolation. `sorted` must be ascending. */
export function percentileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = ((n - 1) * q) / 100;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface FeatureOptions {
  sampleRateHz: number;
  /** Bands to report the power of, in Hz: [[0.5, 3], [3, 8]] adds power_0.5_3 and power_3_8. */
  bands?: readonly (readonly [number, number])[];
}

/** The requested features of one window, by name. Frequency features are NaN for a window of fewer than 4 samples. */
export function windowFeatures(x: ArrayLike<number>, features: readonly WindowFeature[], options: FeatureOptions): Record<string, number> {
  const n = x.length;
  const out: Record<string, number> = {};
  const wants = new Set(features);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n || 1;
  let m2 = 0, m3 = 0, m4 = 0, sumSq = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = x[i] - mean;
    m2 += d * d;
    m3 += d * d * d;
    m4 += d * d * d * d;
    sumSq += x[i] * x[i];
    if (x[i] < lo) lo = x[i];
    if (x[i] > hi) hi = x[i];
  }
  m2 /= n || 1;
  m3 /= n || 1;
  m4 /= n || 1;
  const std = Math.sqrt(m2);
  const needSorted = wants.has("median") || wants.has("iqr");
  const sorted = needSorted ? Float64Array.from(x).sort() : null;

  if (wants.has("mean")) out.mean = mean;
  if (wants.has("std")) out.std = std;
  if (wants.has("min")) out.min = lo;
  if (wants.has("max")) out.max = hi;
  if (wants.has("range")) out.range = hi - lo;
  if (wants.has("rms")) out.rms = Math.sqrt(sumSq / (n || 1));
  if (sorted && wants.has("median")) out.median = percentileSorted(sorted, 50);
  if (sorted && wants.has("iqr")) out.iqr = percentileSorted(sorted, 75) - percentileSorted(sorted, 25);
  // A window with no spread has no defined skewness or kurtosis; 0 is more useful in a table than a hole.
  if (wants.has("skew")) out.skew = m2 > 0 ? m3 / m2 ** 1.5 : 0;
  if (wants.has("kurtosis")) out.kurtosis = m2 > 0 ? m4 / (m2 * m2) - 3 : 0;
  if (wants.has("zero_crossings")) {
    let crossings = 0;
    for (let i = 1; i < n; i++) if (x[i] - mean < 0 !== x[i - 1] - mean < 0) crossings++;
    out.zero_crossings = crossings;
  }
  if (wants.has("mean_abs_change")) {
    let s = 0;
    for (let i = 1; i < n; i++) s += Math.abs(x[i] - x[i - 1]);
    out.mean_abs_change = n > 1 ? s / (n - 1) : 0;
  }
  if (wants.has("slope")) {
    const tMean = (n - 1) / 2;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - tMean) * (x[i] - mean);
      den += (i - tMean) ** 2;
    }
    out.slope = den === 0 ? 0 : num / den;
  }
  if (wants.has("peak_count")) out.peak_count = n < 3 ? 0 : findPeaks(x, { prominence: 0.5 * std }).length;

  const needSpectrum = FREQUENCY_FEATURES.some((f) => wants.has(f)) || (options.bands?.length ?? 0) > 0;
  if (needSpectrum) {
    if (n < 4) {
      for (const f of FREQUENCY_FEATURES) if (wants.has(f)) out[f] = NaN;
      for (const [a, b] of options.bands ?? []) out[`power_${a}_${b}`] = NaN;
    } else {
      const amp = amplitudeSpectrum(x, options.sampleRateHz);
      if (wants.has("dominant_frequency")) {
        let best = 1;
        for (let k = 2; k < amp.power.length; k++) if (amp.power[k] > amp.power[best]) best = k;
        out.dominant_frequency = amp.power.length > 1 ? amp.frequencies[best] : 0;
      }
      if (wants.has("spectral_centroid") || wants.has("spectral_entropy")) {
        let total = 0, weighted = 0;
        for (let k = 1; k < amp.power.length; k++) {
          total += amp.power[k];
          weighted += amp.power[k] * amp.frequencies[k];
        }
        if (wants.has("spectral_centroid")) out.spectral_centroid = total > 0 ? weighted / total : 0;
        if (wants.has("spectral_entropy")) {
          let h = 0;
          if (total > 0) for (let k = 1; k < amp.power.length; k++) {
            const p = amp.power[k] / total;
            if (p > 0) h -= p * Math.log2(p);
          }
          const bins = amp.power.length - 1;
          out.spectral_entropy = bins > 1 && total > 0 ? h / Math.log2(bins) : 0;
        }
      }
      if (wants.has("total_power") || (options.bands?.length ?? 0) > 0) {
        const psd = periodogram(x, options.sampleRateHz, { scaling: "density" });
        const df = psd.frequencies.length > 1 ? psd.frequencies[1] - psd.frequencies[0] : 0;
        if (wants.has("total_power")) out.total_power = psd.power.reduce((s, p) => s + p * df, 0);
        for (const [a, b] of options.bands ?? []) {
          let s = 0;
          for (let k = 0; k < psd.frequencies.length; k++) if (psd.frequencies[k] >= a && psd.frequencies[k] < b) s += psd.power[k] * df;
          out[`power_${a}_${b}`] = s;
        }
      }
    }
  }
  return out;
}
