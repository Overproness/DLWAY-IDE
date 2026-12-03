// Math functions: ROUND, DIVIDE, MOD, POWER, CEILING…

import { roundDigits } from "../../../formula/rounding";
import { erf, normalInv } from "../../../stats/special";
import { DaxError } from "../value";
import type { Fn } from "../interp";
import type { Node } from "../ast";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";

const unary = (f: (x: number) => number): Fn => (it, a, env) => {
  const x = it.num(a[0], env);
  return x === null ? null : f(x);
};

const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));

const normalCdf = (z: number): number => 0.5 * (1 + erf(z / Math.SQRT2));
const normalPdf = (z: number): number => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);

export const MATH: Record<string, Fn> = {
  /** The standard normal distribution: its cumulative probability, or its density when `cumulative` is false. */
  "NORM.S.DIST": (it, a, env) => {
    const z = it.num(a[0], env);
    if (z === null) return null;
    return it.bool(a[1], env) ? normalCdf(z) : normalPdf(z);
  },
  "NORM.DIST": (it, a, env) => {
    const x = it.num(a[0], env);
    const mean = it.num(a[1], env);
    const sd = it.num(a[2], env);
    if (x === null || mean === null || sd === null) return null;
    if (sd <= 0) throw new DaxError("NORM.DIST needs a standard deviation above zero.");
    const z = (x - mean) / sd;
    return it.bool(a[3], env) ? normalCdf(z) : normalPdf(z) / sd;
  },
  "NORM.S.INV": (it, a, env) => {
    const p = it.num(a[0], env);
    if (p === null) return null;
    if (p <= 0 || p >= 1) throw new DaxError("NORM.S.INV needs a probability between 0 and 1.");
    return normalInv(p);
  },
  "NORM.INV": (it, a, env) => {
    const p = it.num(a[0], env);
    const mean = it.num(a[1], env);
    const sd = it.num(a[2], env);
    if (p === null || mean === null || sd === null) return null;
    if (p <= 0 || p >= 1) throw new DaxError("NORM.INV needs a probability between 0 and 1.");
    if (sd <= 0) throw new DaxError("NORM.INV needs a standard deviation above zero.");
    return mean + sd * normalInv(p);
  },
  ABS: unary(Math.abs),
  SQRT: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x !== null && x < 0) throw new DaxError("SQRT of a negative number.");
    return x === null ? null : Math.sqrt(x);
  },
  EXP: unary(Math.exp),
  LN: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x !== null && x <= 0) throw new DaxError("LN needs a positive number.");
    return x === null ? null : Math.log(x);
  },
  LOG10: unary(Math.log10),
  LOG: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x === null) return null;
    const base = absent(a, 1) ? 10 : (it.num(a[1], env) ?? 10);
    if (x <= 0) throw new DaxError("LOG needs a positive number.");
    return Math.log(x) / Math.log(base);
  },
  PI: () => Math.PI,
  SIN: unary(Math.sin),
  COS: unary(Math.cos),
  TAN: unary(Math.tan),
  ASIN: unary(Math.asin),
  ACOS: unary(Math.acos),
  ATAN: unary(Math.atan),
  DEGREES: unary((x) => (x * 180) / Math.PI),
  RADIANS: unary((x) => (x * Math.PI) / 180),
  SIGN: unary(Math.sign),
  INT: unary(Math.floor),
  TRUNC: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x === null) return null;
    const d = absent(a, 1) ? 0 : (it.num(a[1], env) ?? 0);
    return roundDigits(x, d, "toward");
  },
  ROUND: (it, a, env) => {
    const x = it.num(a[0], env);
    return x === null ? null : roundDigits(x, it.num(a[1], env) ?? 0, "nearest");
  },
  ROUNDUP: (it, a, env) => {
    const x = it.num(a[0], env);
    return x === null ? null : roundDigits(x, it.num(a[1], env) ?? 0, "away");
  },
  ROUNDDOWN: (it, a, env) => {
    const x = it.num(a[0], env);
    return x === null ? null : roundDigits(x, it.num(a[1], env) ?? 0, "toward");
  },
  MROUND: (it, a, env) => {
    const x = it.num(a[0], env);
    const m = it.num(a[1], env);
    if (x === null || m === null) return null;
    if (m === 0) return 0;
    if (x * m < 0) throw new DaxError("MROUND needs numbers of the same sign.");
    return Math.round(x / m) * m;
  },
  CEILING: (it, a, env) => {
    const x = it.num(a[0], env);
    const s = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
    if (x === null) return null;
    return s === 0 ? 0 : Math.ceil(x / s) * s;
  },
  FLOOR: (it, a, env) => {
    const x = it.num(a[0], env);
    const s = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
    if (x === null) return null;
    return s === 0 ? 0 : Math.floor(x / s) * s;
  },
  ISO_CEILING: (it, a, env) => {
    const x = it.num(a[0], env);
    const s = absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1);
    return x === null ? null : s === 0 ? 0 : Math.ceil(x / Math.abs(s)) * Math.abs(s);
  },
  EVEN: unary((x) => (x >= 0 ? Math.ceil(x / 2) * 2 : -Math.ceil(-x / 2) * 2)),
  ODD: unary((x) => {
    const c = Math.ceil(Math.abs(x));
    const odd = c % 2 === 1 ? c : c + 1;
    return x < 0 ? -odd : odd;
  }),
  MOD: (it, a, env) => {
    const x = it.num(a[0], env);
    const d = it.num(a[1], env);
    if (x === null || d === null) return null;
    if (d === 0) throw new DaxError("MOD by zero.");
    return x - d * Math.floor(x / d);
  },
  QUOTIENT: (it, a, env) => {
    const x = it.num(a[0], env);
    const d = it.num(a[1], env);
    if (x === null || d === null) return null;
    if (d === 0) throw new DaxError("QUOTIENT by zero.");
    return Math.trunc(x / d);
  },
  POWER: (it, a, env) => {
    const x = it.num(a[0], env);
    const y = it.num(a[1], env);
    return x === null || y === null ? null : Math.pow(x, y);
  },
  FACT: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x === null) return null;
    if (x < 0) throw new DaxError("FACT of a negative number.");
    let out = 1;
    for (let i = 2; i <= Math.floor(x); i++) out *= i;
    return out;
  },
  GCD: (it, a, env) => a.reduce((acc, n) => gcd(acc, Math.trunc(it.num(n, env) ?? 0)), 0),
  LCM: (it, a, env) => a.reduce((acc, n) => {
    const v = Math.trunc(it.num(n, env) ?? 0);
    return acc === 0 || v === 0 ? 0 : Math.abs(acc * v) / gcd(acc, v);
  }, 1),
  COMBIN: (it, a, env) => {
    const n = it.num(a[0], env);
    const k = it.num(a[1], env);
    if (n === null || k === null) return null;
    let out = 1;
    for (let i = 1; i <= k; i++) out = (out * (n - k + i)) / i;
    return Math.round(out);
  },
  DIVIDE: (it, a, env) => {
    const x = it.num(a[0], env);
    const d = it.num(a[1], env);
    if (x === null || d === null || d === 0) return absent(a, 2) ? null : it.scalar(a[2], env);
    return x / d;
  },
  CURRENCY: unary((x) => Math.round(x * 10000) / 10000),
  RAND: () => 0.5,
  RANDBETWEEN: (it, a, env) => {
    const lo = it.num(a[0], env) ?? 0;
    const hi = it.num(a[1], env) ?? lo;
    return Math.floor((lo + hi) / 2);
  },
  // Two numbers: the larger or the smaller of the two. (One column is the aggregate; see aggregate.ts.)
  MAX2: (it, a, env) => {
    const x = it.num(a[0], env);
    const y = it.num(a[1], env);
    return x === null ? y : y === null ? x : Math.max(x, y);
  },
  MIN2: (it, a, env) => {
    const x = it.num(a[0], env);
    const y = it.num(a[1], env);
    return x === null ? y : y === null ? x : Math.min(x, y);
  },
};
