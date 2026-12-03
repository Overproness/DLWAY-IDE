// Time axes and rates: finding a recording's real sample rate, putting an irregular series on a regular grid, filling gaps,
// polyphase resampling (scipy.signal.resample_poly) and removing a trend (scipy.signal.detrend).

import { kaiser } from "./windows";

export interface RateEstimate {
  /** Samples per second, from the median interval. */
  sampleRateHz: number;
  /** The median gap between samples, in seconds. */
  medianInterval: number;
  /** The spread of the intervals (standard deviation / median): 0 for a perfectly regular clock. */
  jitter: number;
  /** Intervals longer than `gapFactor` × the median: where the stream stalled or samples were lost. */
  gaps: number;
}

/** Estimates the rate, regularity and gaps of a time axis given in seconds. */
export function estimateRate(t: ArrayLike<number>, gapFactor = 5): RateEstimate | null {
  const intervals: number[] = [];
  for (let i = 1; i < t.length; i++) {
    const d = t[i] - t[i - 1];
    if (Number.isFinite(d) && d > 0) intervals.push(d);
  }
  if (intervals.length < 2) return null;
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const normal = intervals.filter((d) => d <= gapFactor * median);
  const mean = normal.reduce((s, d) => s + d, 0) / normal.length;
  const sd = Math.sqrt(normal.reduce((s, d) => s + (d - mean) ** 2, 0) / normal.length);
  return { sampleRateHz: 1 / median, medianInterval: median, jitter: sd / median, gaps: intervals.length - normal.length };
}

/** Linear interpolation of (t, v) onto `grid`; outside the data the end values are held (numpy.interp). `t` must be increasing. */
export function interpolateLinear(t: ArrayLike<number>, v: ArrayLike<number>, grid: ArrayLike<number>): Float64Array {
  const out = new Float64Array(grid.length);
  const n = t.length;
  if (n === 0) return out.fill(NaN);
  let j = 0;
  for (let i = 0; i < grid.length; i++) {
    const g = grid[i];
    if (g <= t[0]) out[i] = v[0];
    else if (g >= t[n - 1]) out[i] = v[n - 1];
    else {
      while (j < n - 2 && t[j + 1] < g) j++;
      // The grid may not be sorted by a caller's mistake; step back when it jumps.
      while (j > 0 && t[j] > g) j--;
      const span = t[j + 1] - t[j];
      out[i] = span === 0 ? v[j] : v[j] + ((v[j + 1] - v[j]) * (g - t[j])) / span;
    }
  }
  return out;
}

/** A regular time grid from the first to the last time at `rateHz`. */
export function regularGrid(start: number, end: number, rateHz: number): Float64Array {
  const count = Math.max(1, Math.floor((end - start) * rateHz + 1e-9) + 1);
  return Float64Array.from({ length: count }, (_, i) => start + i / rateHz);
}

/** Replaces missing values (NaN) with a straight line between the neighbours that exist, and holds the ends. Returns the filled copy and how many were filled. */
export function fillGaps(x: ArrayLike<number>): { y: Float64Array; filled: number } {
  const n = x.length;
  const y = Float64Array.from(x);
  let filled = 0;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(y[i])) continue;
    if (last >= 0 && i - last > 1) {
      for (let k = last + 1; k < i; k++) y[k] = y[last] + ((y[i] - y[last]) * (k - last)) / (i - last);
      filled += i - last - 1;
    } else if (last < 0 && i > 0) {
      for (let k = 0; k < i; k++) y[k] = y[i];
      filled += i;
    }
    last = i;
  }
  if (last >= 0 && last < n - 1) {
    for (let k = last + 1; k < n; k++) y[k] = y[last];
    filled += n - 1 - last;
  }
  return { y, filled };
}

/** Removes the mean ("constant") or the least-squares straight line ("linear"). */
export function detrend(x: ArrayLike<number>, kind: "constant" | "linear" = "linear"): Float64Array {
  const n = x.length;
  const out = Float64Array.from(x);
  if (n === 0) return out;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += out[i];
  mean /= n;
  if (kind === "constant" || n < 2) {
    for (let i = 0; i < n; i++) out[i] -= mean;
    return out;
  }
  const tMean = (n - 1) / 2;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - tMean) * (out[i] - mean);
    den += (i - tMean) ** 2;
  }
  const slope = num / den;
  for (let i = 0; i < n; i++) out[i] -= mean + slope * (i - tMean);
  return out;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

function sinc(x: number): number {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

/** A low-pass FIR with a Kaiser window, unity gain at 0 Hz; `cutoff` is a fraction of Nyquist (scipy.signal.firwin(numtaps, cutoff, window=("kaiser", beta))). */
export function firLowpass(numtaps: number, cutoff: number, beta = 5): Float64Array {
  const alpha = 0.5 * (numtaps - 1);
  const win = kaiser(numtaps, beta);
  const h = new Float64Array(numtaps);
  let sum = 0;
  for (let i = 0; i < numtaps; i++) {
    h[i] = cutoff * sinc(cutoff * (i - alpha)) * win[i];
    sum += h[i];
  }
  for (let i = 0; i < numtaps; i++) h[i] /= sum;
  return h;
}

/** Resamples by the ratio up/down with an anti-aliasing filter, keeping the first sample aligned (scipy.signal.resample_poly). */
export function resamplePoly(x: ArrayLike<number>, up: number, down: number): Float64Array {
  if (!Number.isInteger(up) || !Number.isInteger(down) || up < 1 || down < 1) throw new Error("The resampling ratio must be two whole numbers, 1 or more.");
  const g = gcd(up, down);
  up /= g;
  down /= g;
  const n = x.length;
  if (up === 1 && down === 1) return Float64Array.from(x);
  const outLength = Math.floor((n * up) / down) + ((n * up) % down ? 1 : 0);
  const maxRate = Math.max(up, down);
  const halfLen = 10 * maxRate;
  const h = firLowpass(2 * halfLen + 1, 1 / maxRate, 5);
  for (let i = 0; i < h.length; i++) h[i] *= up;

  const prePad = down - (halfLen % down);
  const preRemove = Math.floor((halfLen + prePad) / down);
  let postPad = 0;
  const upfirdnLength = (lenH: number) => Math.floor(((n - 1) * up + lenH - 1) / down) + 1;
  while (upfirdnLength(h.length + prePad + postPad) < outLength + preRemove) postPad++;
  const taps = new Float64Array(prePad + h.length + postPad);
  taps.set(h, prePad);

  const out = new Float64Array(outLength);
  for (let m = 0; m < outLength; m++) {
    const target = (m + preRemove) * down;
    // Taps that line up with an original sample: target − k is a multiple of `up`.
    let k = target % up;
    let s = 0;
    for (; k < taps.length; k += up) {
      const j = (target - k) / up;
      if (j < 0) break;
      if (j < n) s += taps[k] * x[j];
    }
    out[m] = s;
  }
  return out;
}
