// Envelopes: the Hilbert (analytic signal) envelope as scipy.signal.hilbert, and a moving RMS.

import { fft, ifft } from "./fft";

/** The magnitude of the analytic signal: the smooth outline of an oscillation (abs(scipy.signal.hilbert(x))). */
export function hilbertEnvelope(x: ArrayLike<number>): Float64Array {
  const n = x.length;
  if (n === 0) return new Float64Array(0);
  const spectrum = fft(x);
  // Keep DC (and Nyquist for an even length) once, double the positive frequencies, drop the negative ones.
  const h = new Float64Array(n);
  h[0] = 1;
  if (n % 2 === 0) {
    h[n / 2] = 1;
    for (let k = 1; k < n / 2; k++) h[k] = 2;
  } else {
    for (let k = 1; k < (n + 1) / 2; k++) h[k] = 2;
  }
  for (let k = 0; k < n; k++) {
    spectrum.re[k] *= h[k];
    spectrum.im[k] *= h[k];
  }
  const analytic = ifft(spectrum.re, spectrum.im);
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) out[k] = Math.hypot(analytic.re[k], analytic.im[k]);
  return out;
}

/** Root mean square over a centred window of `window` samples; the window shrinks at the ends and, when even, reaches one sample further back (as pandas does). */
export function rmsEnvelope(x: ArrayLike<number>, window: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  const before = Math.floor(window / 2);
  const after = window - 1 - before;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + x[i] * x[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - before);
    const hi = Math.min(n - 1, i + after);
    out[i] = Math.sqrt(Math.max(0, (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1)));
  }
  return out;
}
