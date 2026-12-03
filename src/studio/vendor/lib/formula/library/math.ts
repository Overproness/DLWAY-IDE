// Math and information functions beyond the base set: number theory, rounding to a multiple, inverse and hyperbolic trigonometry, Roman and other bases, and the IS... tests.
import { isBlank, toNumber } from "../values";
import { Fn, finite, numeric, text, whole } from "./shared";

const gcd2 = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd2(b, a % b));
const factorial = (n: number): number => {
  if (n < 0 || !Number.isInteger(n) || n > 170) return Number.NaN;
  let f = 1;
  for (let i = 2; i <= n; i++) f *= i;
  return f;
};
const choose = (n: number, k: number): number => {
  if (k < 0 || k > n || n > 1e6) return k < 0 || k > n ? 0 : Number.NaN;
  let r = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) r = (r * (n - i + 1)) / i;
  return Math.round(r);
};

const ROMAN_PARTS: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
function toRoman(n: number): string | null {
  if (n < 0 || n > 3999) return null;
  let rest = n;
  let out = "";
  for (const [value, letters] of ROMAN_PARTS) while (rest >= value) (out += letters), (rest -= value);
  return out;
}
function fromRoman(s: string): number | null {
  const t = s.trim().toUpperCase();
  if (t === "") return 0;
  if (!/^[MDCLXVI]+$/.test(t)) return null;
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < t.length; i++) total += v[t[i]] < (v[t[i + 1]] ?? 0) ? -v[t[i]] : v[t[i]];
  return total;
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const MATH_FUNCTIONS: Record<string, Fn> = {
  GCD: (a) => {
    const ns = a.map(whole);
    return ns.some((n) => n === null || n < 0) ? null : ns.reduce<number>((g, n) => gcd2(g, n as number), 0);
  },
  LCM: (a) => {
    const ns = a.map(whole);
    if (ns.some((n) => n === null || n < 0)) return null;
    return finite(ns.reduce<number>((l, n) => (l === 0 || n === 0 ? 0 : (l * (n as number)) / gcd2(l, n as number)), 1));
  },
  FACT: numeric(1, (n) => (n > 170 ? Number.NaN : factorial(Math.trunc(n)))),
  FACTDOUBLE: numeric(1, (n) => {
    if (n > 300) return Number.NaN;
    let f = 1;
    for (let i = Math.trunc(n); i > 1; i -= 2) f *= i;
    return n < -1 ? Number.NaN : f;
  }),
  COMBIN: numeric(2, (n, k) => (n < 0 || k < 0 || k > n ? Number.NaN : choose(Math.trunc(n), Math.trunc(k)))),
  COMBINA: numeric(2, (n, k) => (n < 0 || k < 0 ? Number.NaN : choose(Math.trunc(n) + Math.trunc(k) - 1, Math.trunc(k)))),
  PERMUT: numeric(2, (n, k) => (n < 0 || k < 0 || k > n ? Number.NaN : factorial(Math.trunc(n)) / factorial(Math.trunc(n) - Math.trunc(k)))),
  PERMUTATIONA: numeric(2, (n, k) => (n < 0 || k < 0 ? Number.NaN : Math.trunc(n) ** Math.trunc(k))),
  MULTINOMIAL: (a) => {
    const ns = a.map(whole);
    if (ns.some((n) => n === null || n < 0)) return null;
    return finite(factorial(ns.reduce<number>((s, n) => s + (n as number), 0)) / ns.reduce<number>((p, n) => p * factorial(n as number), 1));
  },
  EVEN: numeric(1, (n) => (n === 0 ? 0 : Math.sign(n) * 2 * Math.ceil(Math.abs(n) / 2))),
  ODD: numeric(1, (n) => (n === 0 ? 1 : Math.sign(n) * (2 * Math.ceil((Math.abs(n) + 1) / 2) - 1))),
  // CEILING.MATH(number, [significance], [mode]): up to a multiple; for a negative number it goes toward zero unless mode is non-zero.
  "CEILING.MATH": (a) => {
    const n = toNumber(a[0]);
    const sig = a[1] === undefined || isBlank(a[1]) ? 1 : toNumber(a[1]);
    const mode = toNumber(a[2]) ?? 0;
    if (n === null || sig === null || sig === 0) return n === null ? null : 0;
    const s = Math.abs(sig);
    return finite(n < 0 && mode !== 0 ? -Math.ceil(Math.abs(n) / s) * s : Math.ceil(n / s) * s);
  },
  "FLOOR.MATH": (a) => {
    const n = toNumber(a[0]);
    const sig = a[1] === undefined || isBlank(a[1]) ? 1 : toNumber(a[1]);
    const mode = toNumber(a[2]) ?? 0;
    if (n === null || sig === null || sig === 0) return n === null ? null : 0;
    const s = Math.abs(sig);
    return finite(n < 0 && mode !== 0 ? -Math.floor(Math.abs(n) / s) * s : Math.floor(n / s) * s);
  },
  ASIN: numeric(1, (x) => (x < -1 || x > 1 ? Number.NaN : Math.asin(x))),
  ACOS: numeric(1, (x) => (x < -1 || x > 1 ? Number.NaN : Math.acos(x))),
  ATAN: numeric(1, Math.atan),
  // ATAN2(x, y), as Excel orders them.
  ATAN2: numeric(2, (x, y) => (x === 0 && y === 0 ? Number.NaN : Math.atan2(y, x))),
  SINH: numeric(1, Math.sinh),
  COSH: numeric(1, Math.cosh),
  TANH: numeric(1, Math.tanh),
  ASINH: numeric(1, Math.asinh),
  ACOSH: numeric(1, (x) => (x < 1 ? Number.NaN : Math.acosh(x))),
  ATANH: numeric(1, (x) => (x <= -1 || x >= 1 ? Number.NaN : Math.atanh(x))),
  RADIANS: numeric(1, (d) => (d * Math.PI) / 180),
  DEGREES: numeric(1, (r) => (r * 180) / Math.PI),
  SQRTPI: numeric(1, (x) => (x < 0 ? Number.NaN : Math.sqrt(x * Math.PI))),
  ROMAN: (a) => {
    const n = whole(a[0]);
    return n === null ? null : toRoman(n);
  },
  ARABIC: (a) => fromRoman(text(a[0])),
  BASE: (a) => {
    const n = whole(a[0]);
    const radix = whole(a[1]);
    const minLength = whole(a[2]) ?? 0;
    if (n === null || radix === null || n < 0 || radix < 2 || radix > 36) return null;
    return n.toString(radix).toUpperCase().padStart(minLength, "0");
  },
  DECIMAL: (a) => {
    const radix = whole(a[1]);
    const s = text(a[0]).trim().toUpperCase();
    if (radix === null || radix < 2 || radix > 36 || s === "") return null;
    let total = 0;
    for (const ch of s) {
      const d = DIGITS.indexOf(ch);
      if (d < 0 || d >= radix) return null;
      total = total * radix + d;
    }
    return total;
  },
  SUMSQ: (a) => {
    const ns = a.map(toNumber).filter((n): n is number => n !== null);
    return ns.length === 0 ? null : ns.reduce((s, n) => s + n * n, 0);
  },
  // CHOOSE(index, value, value, ...): the value at a place (from 1).
  CHOOSE: (a) => {
    const i = whole(a[0]);
    return i === null || i < 1 || i >= a.length ? null : (a[i] ?? null);
  },
  // The tests of IS... and the value converters.
  ISEVEN: (a) => {
    const n = whole(a[0]);
    return n === null ? null : n % 2 === 0;
  },
  ISODD: (a) => {
    const n = whole(a[0]);
    return n === null ? null : Math.abs(n % 2) === 1;
  },
  ISLOGICAL: (a) => typeof a[0] === "boolean",
  ISNONTEXT: (a) => !(typeof a[0] === "string" && !isBlank(a[0]) && toNumber(a[0]) === null),
  N: (a) => (typeof a[0] === "boolean" ? (a[0] ? 1 : 0) : (toNumber(a[0]) ?? 0)),
  T: (a) => (typeof a[0] === "string" ? a[0] : ""),
  // NA() is an empty cell here (the language has no error values); IFNA, ISNA and IFERROR treat an empty result the same way.
  NA: () => null,
  ISNA: (a) => isBlank(a[0]),
  IFNA: (a) => (isBlank(a[0]) ? a[1] : a[0]),
  // ZN(value): 0 for an empty cell (Tableau).
  ZN: (a) => (isBlank(a[0]) ? 0 : a[0]),
  NULLIF: (a) => (String(a[0]) === String(a[1]) ? null : a[0]),
  // INT(text), STR(value), FLOAT(text): Tableau's conversions.
  STR: (a) => (a[0] === null || a[0] === undefined ? null : String(a[0])),
  FLOAT: (a) => toNumber(a[0]),
};
