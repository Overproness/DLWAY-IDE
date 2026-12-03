// Engineering functions: tests of a number (DELTA, GESTEP), numbers in other bases (BIN2DEC … OCT2HEX), bit operations (BITAND …), units of measure (CONVERT), and complex numbers
// written as text ("3+4i": COMPLEX, IMSUM, IMPRODUCT, IMABS …). Arguments and results are Excel's; an input that is not valid in its base or unit is an empty cell.
import { isBlank, toNumber } from "../values";
import { Fn, finite, text, whole } from "./shared";

// ── a number against another ───────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, fallback?: number): number | null => (v === undefined || isBlank(v) ? (fallback ?? null) : toNumber(v));

// ── other bases ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A number written in a base as a signed 10-character value in two's complement, as Excel does for BIN, OCT and HEX: the top bit is the sign. Null when it is not valid in that base. */
function readBase(v: unknown, radix: 2 | 8 | 16): number | null {
  const s = text(v).trim().toUpperCase();
  if (s === "" || s.length > 10) return null;
  for (const ch of s) if (DIGITS.indexOf(ch) < 0 || DIGITS.indexOf(ch) >= radix) return null;
  const bits = Math.log2(radix) * 10;
  const value = parseInt(s, radix);
  if (!Number.isFinite(value)) return null;
  return value >= 2 ** (bits - 1) ? value - 2 ** bits : value;
}

/** A whole number written in a base, with `places` digits or as few as it takes; a negative one is in 10-character two's complement. Null when it does not fit. */
function writeBase(n: number, radix: 2 | 8 | 16, places?: number): string | null {
  if (!Number.isInteger(n)) n = Math.trunc(n);
  const bits = Math.log2(radix) * 10;
  const limit = 2 ** (bits - 1);
  if (n < -limit || n >= limit) return null;
  const digits = (n < 0 ? n + 2 ** bits : n).toString(radix).toUpperCase();
  if (n < 0) return digits;
  if (places === undefined) return digits;
  if (places < digits.length || places > 10 || places < 1) return null;
  return digits.padStart(places, "0");
}

const toDecimal =
  (radix: 2 | 8 | 16): Fn =>
  (a) =>
    readBase(a[0], radix);

const between =
  (from: 2 | 8 | 16, to: 2 | 8 | 16): Fn =>
  (a) => {
    const n = readBase(a[0], from);
    if (n === null) return null;
    const places = a[1] === undefined || isBlank(a[1]) ? undefined : whole(a[1]);
    if (places === null) return null;
    return writeBase(n, to, n < 0 ? undefined : places);
  };

const fromDecimal =
  (radix: 2 | 8 | 16): Fn =>
  (a) => {
    const n = whole(a[0]);
    if (n === null) return null;
    const places = a[1] === undefined || isBlank(a[1]) ? undefined : whole(a[1]);
    if (places === null) return null;
    return writeBase(n, radix, n < 0 ? undefined : places);
  };

// ── bits ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const MAX_BIT = 2 ** 48 - 1;
const bitNumber = (v: unknown): bigint | null => {
  const n = toNumber(v);
  return n === null || n < 0 || n > MAX_BIT || !Number.isInteger(n) ? null : BigInt(n);
};
const bitwise =
  (f: (a: bigint, b: bigint) => bigint): Fn =>
  (a) => {
    const x = bitNumber(a[0]);
    const y = bitNumber(a[1]);
    return x === null || y === null ? null : Number(f(x, y));
  };
const shift =
  (left: boolean): Fn =>
  (a) => {
    const x = bitNumber(a[0]);
    const by = whole(a[1]);
    if (x === null || by === null || Math.abs(by) > 53) return null;
    const out = left === by >= 0 ? x << BigInt(Math.abs(by)) : x >> BigInt(Math.abs(by));
    return out > BigInt(MAX_BIT) ? null : Number(out);
  };

// ── units ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Unit {
  /** Which kind of thing it measures; a unit converts only to one of its own kind. */
  kind: string;
  /** How many of the kind's base unit (gram, metre, second, pascal, newton, joule, watt, tesla, litre in m³, m², m/s, bit) one of this is. */
  factor: number;
  /** Whether SI prefixes (k, m, µ …) may go in front of it. */
  prefixes?: boolean;
  /** Prefixes are binary (ki, Mi …) for information units. */
  binary?: boolean;
}

const u = (kind: string, factor: number, prefixes = false): Unit => ({ kind, factor, prefixes });
const UNITS: Record<string, Unit> = {
  // mass, in grams
  g: u("mass", 1, true), sg: u("mass", 14593.9029372064), lbm: u("mass", 453.59237), u: u("mass", 1.66053906660e-24, true), ozm: u("mass", 28.349523125), grain: u("mass", 0.06479891), cwt: u("mass", 45359.237), shweight: u("mass", 45359.237), uk_cwt: u("mass", 50802.34544), hweight: u("mass", 50802.34544), stone: u("mass", 6350.29318), ton: u("mass", 907184.74), brton: u("mass", 1016046.9088), LTON: u("mass", 1016046.9088), uk_ton: u("mass", 1016046.9088),
  // distance, in metres
  m: u("distance", 1, true), mi: u("distance", 1609.344), Nmi: u("distance", 1852), in: u("distance", 0.0254), ft: u("distance", 0.3048), yd: u("distance", 0.9144), ang: u("distance", 1e-10, true), ell: u("distance", 1.143), ly: u("distance", 9.4607304725808e15), parsec: u("distance", 3.08567758149137e16), pc: u("distance", 3.08567758149137e16), Pica: u("distance", 0.0254 / 6), pica: u("distance", 0.0254 / 6), survey_mi: u("distance", 1609.3472186944373),
  // time, in seconds
  yr: u("time", 31557600), day: u("time", 86400), d: u("time", 86400), hr: u("time", 3600), mn: u("time", 60), min: u("time", 60), sec: u("time", 1, true), s: u("time", 1, true),
  // pressure, in pascals
  Pa: u("pressure", 1, true), p: u("pressure", 1, true), atm: u("pressure", 101325, true), at: u("pressure", 101325, true), mmHg: u("pressure", 133.322), psi: u("pressure", 6894.757293168), Torr: u("pressure", 133.322368421053),
  // force, in newtons
  N: u("force", 1, true), dyn: u("force", 1e-5, true), dy: u("force", 1e-5, true), lbf: u("force", 4.4482216152605), pond: u("force", 0.00980665, true),
  // energy, in joules
  J: u("energy", 1, true), e: u("energy", 1e-7, true), c: u("energy", 4.184, true), cal: u("energy", 4.1868, true), eV: u("energy", 1.602176487e-19, true), ev: u("energy", 1.602176487e-19, true), HPh: u("energy", 2684519.53769617), hh: u("energy", 2684519.53769617), Wh: u("energy", 3600, true), wh: u("energy", 3600, true), flb: u("energy", 0.04214011009380476), BTU: u("energy", 1055.05585262), btu: u("energy", 1055.05585262),
  // power, in watts
  W: u("power", 1, true), w: u("power", 1, true), HP: u("power", 745.69987158227), h: u("power", 745.69987158227), PS: u("power", 735.49875),
  // magnetism, in tesla
  T: u("magnetism", 1, true), ga: u("magnetism", 1e-4, true),
  // volume, in cubic metres
  tsp: u("volume", 4.92892159375e-6), tspm: u("volume", 5e-6), tbs: u("volume", 1.478676478125e-5), oz: u("volume", 2.95735295625e-5), cup: u("volume", 2.365882365e-4), pt: u("volume", 4.73176473e-4), us_pt: u("volume", 4.73176473e-4), uk_pt: u("volume", 5.6826125e-4), qt: u("volume", 9.46352946e-4), uk_qt: u("volume", 1.1365225e-3), gal: u("volume", 3.785411784e-3), uk_gal: u("volume", 4.54609e-3), l: u("volume", 1e-3, true), L: u("volume", 1e-3, true), lt: u("volume", 1e-3, true), "m3": u("volume", 1, true), "in3": u("volume", 1.6387064e-5), "ft3": u("volume", 0.028316846592), "yd3": u("volume", 0.764554857984), "mi3": u("volume", 4168181825.440579), "Nmi3": u("volume", 6352182208), "ly3": u("volume", 8.46786664623715e47), "ang3": u("volume", 1e-30, true), barrel: u("volume", 0.158987294928), bushel: u("volume", 0.03523907016688), regton: u("volume", 2.8316846592), GRT: u("volume", 2.8316846592), MTON: u("volume", 1.13267386368), Pica3: u("volume", 7.5879e-8),
  // area, in square metres
  "m2": u("area", 1, true), "mi2": u("area", 2589988.110336), "Nmi2": u("area", 3429904), "in2": u("area", 0.00064516), "ft2": u("area", 0.09290304), "yd2": u("area", 0.83612736), "ang2": u("area", 1e-20, true), uk_acre: u("area", 4046.8564224), us_acre: u("area", 4046.87261), ha: u("area", 10000, true), ar: u("area", 100, true),
  // speed, in metres per second
  "m/s": u("speed", 1, true), "m/sec": u("speed", 1, true), "m/h": u("speed", 1 / 3600, true), "m/hr": u("speed", 1 / 3600, true), mph: u("speed", 0.44704), kn: u("speed", 0.514444444444444), admkn: u("speed", 0.514773333333333),
  // information, in bits
  bit: { kind: "information", factor: 1, prefixes: true, binary: true }, byte: { kind: "information", factor: 8, prefixes: true, binary: true },
};

const PREFIXES: Record<string, number> = { Y: 1e24, Z: 1e21, E: 1e18, P: 1e15, T: 1e12, G: 1e9, M: 1e6, k: 1e3, h: 1e2, da: 1e1, e: 1e1, d: 1e-1, c: 1e-2, m: 1e-3, u: 1e-6, "μ": 1e-6, "µ": 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18, z: 1e-21, y: 1e-24 };
const BINARY_PREFIXES: Record<string, number> = { Yi: 2 ** 80, Zi: 2 ** 70, Ei: 2 ** 60, Pi: 2 ** 50, Ti: 2 ** 40, Gi: 2 ** 30, Mi: 2 ** 20, ki: 2 ** 10 };

/** A unit name as a kind and factor, with an SI prefix if it has one ("km", "mg", "kPa"). A prefix on a squared or cubed unit applies to the length, so km2 is a million square metres. */
function unitOf(name: string): { kind: string; factor: number } | null {
  const exact = UNITS[name];
  if (exact) return { kind: exact.kind, factor: exact.factor };
  for (const length of [2, 1]) {
    const prefix = name.slice(0, length);
    const rest = name.slice(length);
    const base = UNITS[rest];
    if (!base?.prefixes) continue;
    const f = base.binary ? (BINARY_PREFIXES[prefix] ?? PREFIXES[prefix]) : PREFIXES[prefix];
    if (f === undefined) continue;
    const power = base.kind === "area" && /2$/.test(rest) ? 2 : base.kind === "volume" && /3$/.test(rest) ? 3 : 1;
    return { kind: base.kind, factor: base.factor * f ** power };
  }
  return null;
}

const TEMPERATURES: Record<string, [toKelvin: (x: number) => number, fromKelvin: (k: number) => number]> = {
  C: [(x) => x + 273.15, (k) => k - 273.15], cel: [(x) => x + 273.15, (k) => k - 273.15],
  F: [(x) => ((x - 32) * 5) / 9 + 273.15, (k) => ((k - 273.15) * 9) / 5 + 32], fah: [(x) => ((x - 32) * 5) / 9 + 273.15, (k) => ((k - 273.15) * 9) / 5 + 32],
  K: [(x) => x, (k) => k], kel: [(x) => x, (k) => k],
  Rank: [(x) => (x * 5) / 9, (k) => (k * 9) / 5], Reau: [(x) => (x * 5) / 4 + 273.15, (k) => ((k - 273.15) * 4) / 5],
};

/** A number in one unit as another. Both must measure the same kind of thing (a length to a length); temperatures convert through kelvin. Empty when a unit is unknown or the kinds differ. */
export function convertUnits(value: number, from: string, to: string): number | null {
  const a = TEMPERATURES[from];
  const b = TEMPERATURES[to];
  if (a || b) return a && b ? b[1](a[0](value)) : null;
  const x = unitOf(from);
  const y = unitOf(to);
  if (!x || !y || x.kind !== y.kind) return null;
  return (value * x.factor) / y.factor;
}

// ── complex numbers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Complex {
  re: number;
  im: number;
  suffix: "i" | "j";
}

/** "3+4i", "-2.5j", "i", "7": a complex number written as text. Null when it is not one. */
export function parseComplex(v: unknown): Complex | null {
  if (typeof v === "number") return Number.isFinite(v) ? { re: v, im: 0, suffix: "i" } : null;
  const s = text(v).replace(/\s+/g, "");
  if (s === "") return null;
  const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const last = s[s.length - 1];
  if (last !== "i" && last !== "j") return NUMBER.test(s) ? { re: Number(s), im: 0, suffix: "i" } : null;
  const body = s.slice(0, -1);
  // The sign that starts the imaginary part is the last + or - that is not the first character and does not follow an exponent's e.
  let split = -1;
  for (let k = body.length - 1; k > 0; k--) if ((body[k] === "+" || body[k] === "-") && !/[eE]/.test(body[k - 1])) {
    split = k;
    break;
  }
  const realText = split < 0 ? "" : body.slice(0, split);
  const imagText = split < 0 ? body : body.slice(split);
  if (realText !== "" && !NUMBER.test(realText)) return null;
  const im = imagText === "" || imagText === "+" ? 1 : imagText === "-" ? -1 : NUMBER.test(imagText) ? Number(imagText) : NaN;
  return Number.isNaN(im) ? null : { re: realText === "" ? 0 : Number(realText), im, suffix: last };
}

const trim = (x: number): string => String(Math.abs(x) < 1e-15 ? 0 : Number(x.toPrecision(15)));
function writeComplex(re: number, im: number, suffix: "i" | "j" = "i"): string | null {
  if (!Number.isFinite(re) || !Number.isFinite(im)) return null;
  const r = trim(re);
  const i = trim(im);
  if (i === "0") return r;
  const imaginary = i === "1" ? suffix : i === "-1" ? `-${suffix}` : `${i}${suffix}`;
  return r === "0" ? imaginary : `${r}${im > 0 ? "+" : ""}${imaginary}`;
}

const unary =
  (f: (c: Complex) => [number, number] | number | null): Fn =>
  (a) => {
    const c = parseComplex(a[0]);
    if (!c) return null;
    const out = f(c);
    if (out === null) return null;
    return typeof out === "number" ? finite(out) : writeComplex(out[0], out[1], c.suffix);
  };
const complexList = (a: unknown[]): Complex[] | null => {
  const out: Complex[] = [];
  for (const v of a) {
    if (v === undefined || isBlank(v)) continue;
    const c = parseComplex(v);
    if (!c) return null;
    out.push(c);
  }
  return out;
};
const polar = (c: Complex): [number, number] => [Math.hypot(c.re, c.im), Math.atan2(c.im, c.re)];
const times = (a: Complex, b: Complex): [number, number] => [a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re];

export const ENGINEERING_FUNCTIONS: Record<string, Fn> = {
  DELTA: (a) => {
    const x = num(a[0]);
    const y = num(a[1], 0);
    return x === null || y === null ? null : x === y ? 1 : 0;
  },
  GESTEP: (a) => {
    const x = num(a[0]);
    const step = num(a[1], 0);
    return x === null || step === null ? null : x >= step ? 1 : 0;
  },
  BIN2DEC: toDecimal(2),
  OCT2DEC: toDecimal(8),
  HEX2DEC: toDecimal(16),
  DEC2BIN: fromDecimal(2),
  DEC2OCT: fromDecimal(8),
  DEC2HEX: fromDecimal(16),
  BIN2OCT: between(2, 8),
  BIN2HEX: between(2, 16),
  OCT2BIN: between(8, 2),
  OCT2HEX: between(8, 16),
  HEX2BIN: between(16, 2),
  HEX2OCT: between(16, 8),
  BITAND: bitwise((x, y) => x & y),
  BITOR: bitwise((x, y) => x | y),
  BITXOR: bitwise((x, y) => x ^ y),
  BITLSHIFT: shift(true),
  BITRSHIFT: shift(false),
  CONVERT: (a) => {
    const n = num(a[0]);
    const out = n === null ? null : convertUnits(n, text(a[1]).trim(), text(a[2]).trim());
    return out === null ? null : finite(out);
  },
  COMPLEX: (a) => {
    const re = num(a[0]);
    const im = num(a[1]);
    const suffix = a[2] === undefined || isBlank(a[2]) ? "i" : text(a[2]);
    return re === null || im === null || (suffix !== "i" && suffix !== "j") ? null : writeComplex(re, im, suffix);
  },
  IMREAL: unary((c) => c.re),
  IMAGINARY: unary((c) => c.im),
  IMABS: unary((c) => Math.hypot(c.re, c.im)),
  IMARGUMENT: unary((c) => (c.re === 0 && c.im === 0 ? null : Math.atan2(c.im, c.re))),
  IMCONJUGATE: unary((c) => [c.re, -c.im]),
  IMSQRT: unary((c) => {
    const [r, t] = polar(c);
    return [Math.sqrt(r) * Math.cos(t / 2), Math.sqrt(r) * Math.sin(t / 2)];
  }),
  IMEXP: unary((c) => [Math.exp(c.re) * Math.cos(c.im), Math.exp(c.re) * Math.sin(c.im)]),
  IMLN: unary((c) => (c.re === 0 && c.im === 0 ? null : [Math.log(Math.hypot(c.re, c.im)), Math.atan2(c.im, c.re)])),
  IMSUM: (a) => {
    const list = complexList(a);
    return list === null || list.length === 0 ? null : writeComplex(list.reduce((s, c) => s + c.re, 0), list.reduce((s, c) => s + c.im, 0), list[0].suffix);
  },
  IMSUB: (a) => {
    const list = complexList(a.slice(0, 2));
    return list === null || list.length < 2 ? null : writeComplex(list[0].re - list[1].re, list[0].im - list[1].im, list[0].suffix);
  },
  IMPRODUCT: (a) => {
    const list = complexList(a);
    if (list === null || list.length === 0) return null;
    let acc: [number, number] = [1, 0];
    for (const c of list) acc = times({ re: acc[0], im: acc[1], suffix: "i" }, c);
    return writeComplex(acc[0], acc[1], list[0].suffix);
  },
  IMDIV: (a) => {
    const list = complexList(a.slice(0, 2));
    if (list === null || list.length < 2) return null;
    const [x, y] = list;
    const d = y.re ** 2 + y.im ** 2;
    return d === 0 ? null : writeComplex((x.re * y.re + x.im * y.im) / d, (x.im * y.re - x.re * y.im) / d, x.suffix);
  },
  IMPOWER: (a) => {
    const c = parseComplex(a[0]);
    const n = num(a[1]);
    if (!c || n === null) return null;
    const [r, t] = polar(c);
    if (r === 0) return n > 0 ? "0" : null;
    return writeComplex(r ** n * Math.cos(n * t), r ** n * Math.sin(n * t), c.suffix);
  },
};
