// Butterworth filters as second-order sections, and the ways SciPy applies them: sosfilt (causal), sosfiltfilt (zero phase, odd padding
// and steady-state start), iirnotch, and the frequency response. Designed the same way as scipy.signal.butter(output="sos"):
// analog prototype → frequency transform with pre-warping → bilinear transform → pairing into sections. The sections are paired
// by this file's own rule, so their coefficients can differ from SciPy's while the filter (its output and its response) is the same.

export type FilterKind = "lowpass" | "highpass" | "bandpass" | "bandstop";

/** One section: b0 b1 b2 a0(=1) a1 a2. */
export type Sos = [number, number, number, number, number, number];

type C = [number, number];
const cadd = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const csub = (a: C, b: C): C => [a[0] - b[0], a[1] - b[1]];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const cscale = (a: C, s: number): C => [a[0] * s, a[1] * s];
const cabs = (a: C): number => Math.hypot(a[0], a[1]);
function csqrt(a: C): C {
  const r = cabs(a);
  const re = Math.sqrt((r + a[0]) / 2);
  const im = Math.sqrt(Math.max(0, (r - a[0]) / 2));
  return [re, a[1] < 0 ? -im : im];
}
function cprod(list: C[]): C {
  let p: C = [1, 0];
  for (const c of list) p = cmul(p, c);
  return p;
}

interface Zpk {
  z: C[];
  p: C[];
  k: number;
}

/** The analog Butterworth prototype: cutoff 1 rad/s, `order` poles on the left half of the unit circle (scipy.signal.buttap). */
function prototype(order: number): Zpk {
  const p: C[] = [];
  for (let m = -order + 1; m < order; m += 2) {
    const a = (Math.PI * m) / (2 * order);
    p.push([-Math.cos(a), -Math.sin(a)]);
  }
  return { z: [], p, k: 1 };
}

function lowpassToLowpass({ z, p, k }: Zpk, wo: number): Zpk {
  const degree = p.length - z.length;
  return { z: z.map((c) => cscale(c, wo)), p: p.map((c) => cscale(c, wo)), k: k * wo ** degree };
}

function lowpassToHighpass({ z, p, k }: Zpk, wo: number): Zpk {
  const degree = p.length - z.length;
  const zh = z.map((c) => cdiv([wo, 0], c));
  const ph = p.map((c) => cdiv([wo, 0], c));
  for (let i = 0; i < degree; i++) zh.push([0, 0]);
  const gain = cdiv(cprod(z.map((c) => cscale(c, -1))), cprod(p.map((c) => cscale(c, -1))))[0];
  return { z: zh, p: ph, k: k * gain };
}

function lowpassToBandpass({ z, p, k }: Zpk, wo: number, bw: number): Zpk {
  const degree = p.length - z.length;
  const split = (list: C[]): C[] => {
    const lp = list.map((c) => cscale(c, bw / 2));
    const root = lp.map((c) => csqrt(csub(cmul(c, c), [wo * wo, 0])));
    return [...lp.map((c, i) => cadd(c, root[i])), ...lp.map((c, i) => csub(c, root[i]))];
  };
  const zb = split(z);
  for (let i = 0; i < degree; i++) zb.push([0, 0]);
  return { z: zb, p: split(p), k: k * bw ** degree };
}

function lowpassToBandstop({ z, p, k }: Zpk, wo: number, bw: number): Zpk {
  const degree = p.length - z.length;
  const split = (list: C[]): C[] => {
    const hp = list.map((c) => cdiv([bw / 2, 0], c));
    const root = hp.map((c) => csqrt(csub(cmul(c, c), [wo * wo, 0])));
    return [...hp.map((c, i) => cadd(c, root[i])), ...hp.map((c, i) => csub(c, root[i]))];
  };
  const zb = split(z);
  for (let i = 0; i < degree; i++) zb.push([0, wo]);
  for (let i = 0; i < degree; i++) zb.push([0, -wo]);
  const gain = cdiv(cprod(z.map((c) => cscale(c, -1))), cprod(p.map((c) => cscale(c, -1))))[0];
  return { z: zb, p: split(p), k: k * gain };
}

/** The bilinear transform at a sample rate of 2 (frequencies normalised to Nyquist = 1), as scipy.signal.bilinear_zpk(fs = 2). */
function bilinear({ z, p, k }: Zpk): Zpk {
  const fs2: C = [4, 0];
  const degree = p.length - z.length;
  const zz = z.map((c) => cdiv(cadd(fs2, c), csub(fs2, c)));
  const pz = p.map((c) => cdiv(cadd(fs2, c), csub(fs2, c)));
  for (let i = 0; i < degree; i++) zz.push([-1, 0]);
  const gain = cdiv(cprod(z.map((c) => csub(fs2, c))), cprod(p.map((c) => csub(fs2, c))))[0];
  return { z: zz, p: pz, k: k * gain };
}

const REAL_TOL = 1e-8;

/** Roots split into real ones and complex ones with positive imaginary part (their conjugates are implied). */
function splitRoots(roots: C[]): { reals: number[]; pairs: C[] } {
  const reals: number[] = [];
  const pairs: C[] = [];
  for (const r of roots) {
    if (Math.abs(r[1]) <= REAL_TOL * Math.max(1, cabs(r))) reals.push(r[0]);
    else if (r[1] > 0) pairs.push(r);
  }
  return { reals, pairs };
}

/** Pairs poles and zeros into second-order sections (b0..b2, 1, a1, a2), the closest-to-the-unit-circle poles last, with the gain in the first section. */
function zpkToSos({ z, p, k }: Zpk): Sos[] {
  const poles = splitRoots(p);
  const zeros = splitRoots(z);
  poles.pairs.sort((a, b) => cabs(a) - cabs(b));
  poles.reals.sort((a, b) => Math.abs(a) - Math.abs(b));

  const sections: Sos[] = [];
  const takeZeroPair = (near: C): [number, number] => {
    if (zeros.pairs.length > 0) {
      let best = 0;
      for (let i = 1; i < zeros.pairs.length; i++) if (cabs(csub(zeros.pairs[i], near)) < cabs(csub(zeros.pairs[best], near))) best = i;
      const [c] = zeros.pairs.splice(best, 1);
      return [-2 * c[0], c[0] * c[0] + c[1] * c[1]];
    }
    const two = takeReals(near[0], 2);
    return two.length === 2 ? [-(two[0] + two[1]), two[0] * two[1]] : two.length === 1 ? [-two[0], 0] : [0, 0];
  };
  const takeReals = (near: number, count: number): number[] => {
    const taken: number[] = [];
    for (let n = 0; n < count && zeros.reals.length > 0; n++) {
      let best = 0;
      for (let i = 1; i < zeros.reals.length; i++) if (Math.abs(zeros.reals[i] - near) < Math.abs(zeros.reals[best] - near)) best = i;
      taken.push(zeros.reals.splice(best, 1)[0]);
    }
    return taken;
  };

  for (const pole of poles.pairs) {
    const [b1, b2] = takeZeroPair(pole);
    sections.push([1, b1, b2, 1, -2 * pole[0], pole[0] * pole[0] + pole[1] * pole[1]]);
  }
  while (poles.reals.length > 0) {
    const first = poles.reals.shift()!;
    const second = poles.reals.length > 0 ? poles.reals.shift() : undefined;
    const zs = takeReals(first, second === undefined ? 1 : 2);
    const b: [number, number] = zs.length === 2 ? [-(zs[0] + zs[1]), zs[0] * zs[1]] : zs.length === 1 ? [-zs[0], 0] : [0, 0];
    const a: [number, number] = second === undefined ? [-first, 0] : [-(first + second), first * second];
    sections.push([1, b[0], b[1], 1, a[0], a[1]]);
  }
  if (sections.length > 0) {
    sections[0][0] *= k;
    sections[0][1] *= k;
    sections[0][2] *= k;
  }
  return sections;
}

export interface ButterworthOptions {
  kind: FilterKind;
  order: number;
  /** Cutoff in Hz: one value for low-pass and high-pass, two (low, high) for band-pass and band-stop. */
  cutoffHz: number | [number, number];
  sampleRate: number;
}

/** Why a design would be refused, or null. */
export function butterworthProblem({ kind, order, cutoffHz, sampleRate }: ButterworthOptions): string | null {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return "The sample rate must be above 0 Hz.";
  if (!Number.isInteger(order) || order < 1 || order > 10) return "The filter order must be a whole number from 1 to 10.";
  const nyquist = sampleRate / 2;
  const list = Array.isArray(cutoffHz) ? cutoffHz : [cutoffHz];
  const needed = kind === "bandpass" || kind === "bandstop" ? 2 : 1;
  if (list.length !== needed || list.some((f) => !Number.isFinite(f))) return needed === 2 ? "Give a lower and an upper cutoff in Hz." : "Give a cutoff in Hz.";
  const show = (n: number) => String(Number(n.toPrecision(10)));
  if (list.some((f) => f <= 0 || f >= nyquist)) return `A cutoff must be above 0 Hz and below ${show(nyquist)} Hz (half the sample rate of ${show(sampleRate)} Hz).`;
  if (needed === 2 && list[0] >= list[1]) return "The lower cutoff must be below the upper cutoff.";
  return null;
}

/** A Butterworth filter as second-order sections (scipy.signal.butter(output="sos")). Throws with a plain message when the design is not possible. */
export function butterworth(options: ButterworthOptions): Sos[] {
  const problem = butterworthProblem(options);
  if (problem) throw new Error(problem);
  const { kind, order, sampleRate } = options;
  const freqs = (Array.isArray(options.cutoffHz) ? options.cutoffHz : [options.cutoffHz]).map((f) => f / (sampleRate / 2));
  // Pre-warp: the bilinear transform squeezes the frequency axis, so design the analog filter at the frequency that lands where wanted.
  const warped = freqs.map((w) => 4 * Math.tan((Math.PI * w) / 2));
  const proto = prototype(order);
  let analog: Zpk;
  switch (kind) {
    case "lowpass":
      analog = lowpassToLowpass(proto, warped[0]);
      break;
    case "highpass":
      analog = lowpassToHighpass(proto, warped[0]);
      break;
    case "bandpass":
      analog = lowpassToBandpass(proto, Math.sqrt(warped[0] * warped[1]), warped[1] - warped[0]);
      break;
    case "bandstop":
      analog = lowpassToBandstop(proto, Math.sqrt(warped[0] * warped[1]), warped[1] - warped[0]);
      break;
  }
  return zpkToSos(bilinear(analog));
}

/** A notch (band-stop of one narrow frequency) as one section: mains hum at 50 or 60 Hz (scipy.signal.iirnotch). */
export function notch(frequencyHz: number, quality: number, sampleRate: number): Sos[] {
  const nyquist = sampleRate / 2;
  if (!(frequencyHz > 0 && frequencyHz < nyquist)) throw new Error(`The notch frequency must be above 0 Hz and below ${nyquist} Hz.`);
  if (!(quality > 0)) throw new Error("The quality factor must be above 0.");
  const w0 = frequencyHz / nyquist;
  const bw = w0 / quality;
  const beta = Math.tan((bw * Math.PI) / 2); // sqrt(1 - gb²) / gb is 1 for the −3 dB point
  const gain = 1 / (1 + beta);
  const c = Math.cos(w0 * Math.PI);
  return [[gain, -2 * gain * c, gain, 1, -2 * gain * c, 2 * gain - 1]];
}

/** Runs sections over a signal in direct form II transposed (scipy.signal.sosfilt). `zi` is one pair of states per section; the final states are returned. */
export function sosfilt(sos: readonly Sos[], x: ArrayLike<number>, zi?: readonly (readonly [number, number])[]): { y: Float64Array; zf: [number, number][] } {
  const n = x.length;
  let current = Float64Array.from(x);
  const zf: [number, number][] = [];
  for (let s = 0; s < sos.length; s++) {
    const [b0, b1, b2, , a1, a2] = sos[s];
    let z0 = zi?.[s]?.[0] ?? 0;
    let z1 = zi?.[s]?.[1] ?? 0;
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const xi = current[i];
      const yi = b0 * xi + z0;
      z0 = b1 * xi - a1 * yi + z1;
      z1 = b2 * xi - a2 * yi;
      next[i] = yi;
    }
    zf.push([z0, z1]);
    current = next;
  }
  return { y: current, zf };
}

/** The states that start every section at the steady state of a unit step, so a filter does not ring at the first sample (scipy.signal.sosfilt_zi). */
export function sosfiltZi(sos: readonly Sos[]): [number, number][] {
  const zi: [number, number][] = [];
  let scale = 1;
  for (const [b0, b1, b2, , a1, a2] of sos) {
    const sumA = 1 + a1 + a2;
    const sumB = b0 + b1 + b2;
    const gain = sumA === 0 ? 0 : sumB / sumA;
    const z1 = b2 - a2 * gain;
    const z0 = b1 - a1 * gain + z1;
    zi.push([scale * z0, scale * z1]);
    scale *= gain;
  }
  return zi;
}

/** How many samples zero-phase filtering pads each end with (scipy's 3 × taps rule), and so the least a signal needs to be longer than. */
export function sosfiltfiltPadLength(sos: readonly Sos[]): number {
  const trivialB = sos.filter((s) => s[2] === 0).length;
  const trivialA = sos.filter((s) => s[5] === 0).length;
  return 3 * (2 * sos.length + 1 - Math.min(trivialB, trivialA));
}

function oddExtend(x: Float64Array, n: number): Float64Array {
  const len = x.length;
  const out = new Float64Array(len + 2 * n);
  for (let i = 0; i < n; i++) out[i] = 2 * x[0] - x[n - i];
  out.set(x, n);
  for (let i = 0; i < n; i++) out[n + len + i] = 2 * x[len - 1] - x[len - 2 - i];
  return out;
}

/** Filters forward and then backward, so nothing is delayed and the response is applied twice (scipy.signal.sosfiltfilt). Needs more than `sosfiltfiltPadLength` samples. */
export function sosfiltfilt(sos: readonly Sos[], x: ArrayLike<number>): Float64Array {
  const pad = sosfiltfiltPadLength(sos);
  if (x.length <= pad) throw new Error(`Zero-phase filtering needs more than ${pad} samples; this signal has ${x.length}.`);
  const ext = oddExtend(Float64Array.from(x), pad);
  const zi = sosfiltZi(sos);
  const start = ext[0];
  const forward = sosfilt(sos, ext, zi.map(([a, b]) => [a * start, b * start])).y;
  forward.reverse();
  const turn = forward[0];
  const backward = sosfilt(sos, forward, zi.map(([a, b]) => [a * turn, b * turn])).y;
  backward.reverse();
  return backward.slice(pad, pad + x.length);
}

/** The magnitude of the response at each frequency in Hz (scipy.signal.sosfreqz, as |H|). */
export function sosMagnitude(sos: readonly Sos[], frequenciesHz: ArrayLike<number>, sampleRate: number): Float64Array {
  const out = new Float64Array(frequenciesHz.length);
  for (let i = 0; i < out.length; i++) {
    const w = (2 * Math.PI * frequenciesHz[i]) / sampleRate;
    const c1 = Math.cos(w), s1 = -Math.sin(w), c2 = Math.cos(2 * w), s2 = -Math.sin(2 * w);
    let mag = 1;
    for (const [b0, b1, b2, , a1, a2] of sos) {
      const nr = b0 + b1 * c1 + b2 * c2;
      const ni = b1 * s1 + b2 * s2;
      const dr = 1 + a1 * c1 + a2 * c2;
      const di = a1 * s1 + a2 * s2;
      mag *= Math.hypot(nr, ni) / Math.hypot(dr, di);
    }
    out[i] = mag;
  }
  return out;
}

/** The poles of the sections are inside the unit circle: the filter is stable. */
export function isStable(sos: readonly Sos[]): boolean {
  return sos.every(([, , , , a1, a2]) => Math.abs(a2) < 1 && Math.abs(a1) < 1 + a2);
}
