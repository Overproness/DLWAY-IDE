// Window functions, named and defaulted as scipy.signal.get_window: periodic ("DFT-even", for spectral analysis) unless `symmetric`
// is asked for (the form filter design and plots use).

export type WindowName = "hann" | "hamming" | "blackman" | "rect";

export const WINDOW_NAMES: readonly WindowName[] = ["hann", "hamming", "blackman", "rect"];

/** A window of n points. */
export function windowOf(name: WindowName, n: number, symmetric = false): Float64Array {
  const out = new Float64Array(n);
  if (n === 0) return out;
  if (n === 1) {
    out[0] = 1;
    return out;
  }
  // A periodic window of n points is the first n of a symmetric window of n + 1.
  const m = symmetric ? n - 1 : n;
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / m;
    switch (name) {
      case "hann":
        out[i] = 0.5 - 0.5 * Math.cos(a);
        break;
      case "hamming":
        out[i] = 0.54 - 0.46 * Math.cos(a);
        break;
      case "blackman":
        out[i] = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
        break;
      case "rect":
        out[i] = 1;
        break;
    }
  }
  return out;
}

/** The zeroth-order modified Bessel function of the first kind (series; enough terms for the Kaiser window's range). */
export function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 80; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

/** The symmetric Kaiser window (numpy.kaiser). */
export function kaiser(n: number, beta: number): Float64Array {
  const out = new Float64Array(n);
  if (n === 1) {
    out[0] = 1;
    return out;
  }
  const denom = besselI0(beta);
  for (let i = 0; i < n; i++) {
    const r = (2 * i) / (n - 1) - 1;
    out[i] = besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / denom;
  }
  return out;
}
