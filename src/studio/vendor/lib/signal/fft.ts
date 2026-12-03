// FFT for any length: iterative radix-2 when the length is a power of two, Bluestein's chirp-z method otherwise. Pure functions
// on Float64Array, no DOM, so it runs in a worker, in Node and in the tests. The references are numpy.fft.fft / ifft / rfft.

export interface Complex {
  re: Float64Array;
  im: Float64Array;
}

export const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

/** The smallest power of two that is at least n. */
export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

const twiddleCache = new Map<number, { cos: Float64Array; sin: Float64Array }>();

function twiddles(n: number): { cos: Float64Array; sin: Float64Array } {
  let t = twiddleCache.get(n);
  if (!t) {
    const half = n >> 1;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const a = (-2 * Math.PI * i) / n;
      cos[i] = Math.cos(a);
      sin[i] = Math.sin(a);
    }
    t = { cos, sin };
    // A handful of sizes is all a session ever uses; keep the table from growing without bound anyway.
    if (twiddleCache.size > 24) twiddleCache.clear();
    twiddleCache.set(n, t);
  }
  return t;
}

/** In-place radix-2 FFT of a power-of-two length. `inverse` skips the 1/n scaling (callers scale). */
function radix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  if (n <= 1) return;
  // Bit reversal.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  const { cos, sin } = twiddles(n);
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, w = 0; k < half; k++, w += step) {
        const wr = cos[w];
        const wi = sign * sin[w];
        const a = start + k;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/** Bluestein: a length-n DFT as a convolution, done with power-of-two FFTs. */
function bluestein(re: Float64Array, im: Float64Array, inverse: boolean): Complex {
  const n = re.length;
  const m = nextPowerOfTwo(2 * n - 1);
  const sign = inverse ? 1 : -1;
  const wr = new Float64Array(n);
  const wi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    // k² mod 2n keeps the angle small and the chirp accurate for large n.
    const kk = (k * k) % (2 * n);
    const a = (sign * Math.PI * kk) / n;
    wr[k] = Math.cos(a);
    wi[k] = Math.sin(a);
  }
  const ar = new Float64Array(m);
  const ai = new Float64Array(m);
  for (let k = 0; k < n; k++) {
    ar[k] = re[k] * wr[k] - im[k] * wi[k];
    ai[k] = re[k] * wi[k] + im[k] * wr[k];
  }
  const br = new Float64Array(m);
  const bi = new Float64Array(m);
  br[0] = wr[0];
  bi[0] = -wi[0];
  for (let k = 1; k < n; k++) {
    br[k] = br[m - k] = wr[k];
    bi[k] = bi[m - k] = -wi[k];
  }
  radix2(ar, ai, false);
  radix2(br, bi, false);
  for (let k = 0; k < m; k++) {
    const r = ar[k] * br[k] - ai[k] * bi[k];
    const i = ar[k] * bi[k] + ai[k] * br[k];
    ar[k] = r;
    ai[k] = i;
  }
  radix2(ar, ai, true);
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const r = ar[k] / m;
    const i = ai[k] / m;
    outRe[k] = r * wr[k] - i * wi[k];
    outIm[k] = r * wi[k] + i * wr[k];
  }
  return { re: outRe, im: outIm };
}

/** The discrete Fourier transform of a complex signal of any length (numpy.fft.fft). */
export function fft(re: ArrayLike<number>, im?: ArrayLike<number>): Complex {
  const n = re.length;
  const r = Float64Array.from(re);
  const i = im ? Float64Array.from(im) : new Float64Array(n);
  if (n <= 1) return { re: r, im: i };
  if (isPowerOfTwo(n)) {
    radix2(r, i, false);
    return { re: r, im: i };
  }
  return bluestein(r, i, false);
}

/** The inverse transform, scaled by 1/n (numpy.fft.ifft). */
export function ifft(re: ArrayLike<number>, im?: ArrayLike<number>): Complex {
  const n = re.length;
  const r = Float64Array.from(re);
  const i = im ? Float64Array.from(im) : new Float64Array(n);
  if (n <= 1) return { re: r, im: i };
  const out = isPowerOfTwo(n) ? (radix2(r, i, true), { re: r, im: i }) : bluestein(r, i, true);
  for (let k = 0; k < n; k++) {
    out.re[k] /= n;
    out.im[k] /= n;
  }
  return out;
}

/** The transform of a real signal, first n/2 + 1 bins (numpy.fft.rfft). */
export function rfft(x: ArrayLike<number>): Complex {
  const n = x.length;
  const full = fft(x);
  const bins = Math.floor(n / 2) + 1;
  return { re: full.re.slice(0, bins), im: full.im.slice(0, bins) };
}

/** The frequency of each rfft bin for a given sample rate (numpy.fft.rfftfreq). */
export function rfftFrequencies(n: number, sampleRate: number): Float64Array {
  const bins = Math.floor(n / 2) + 1;
  const out = new Float64Array(bins);
  for (let k = 0; k < bins; k++) out[k] = (k * sampleRate) / n;
  return out;
}

/** Magnitude of each bin. */
export function magnitude(c: Complex): Float64Array {
  const out = new Float64Array(c.re.length);
  for (let k = 0; k < out.length; k++) out[k] = Math.hypot(c.re[k], c.im[k]);
  return out;
}
