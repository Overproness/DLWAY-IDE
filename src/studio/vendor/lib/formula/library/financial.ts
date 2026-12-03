// Financial functions: loans and annuities (PMT, PV, FV, NPER, RATE, IPMT, PPMT), depreciation, rate conversions, and the cash-flow functions (NPV, IRR, MIRR, XNPV, XIRR).
// Arguments, signs and the `type` flag (0 = payments at the end of the period, 1 = at the start) are Excel's. The cash-flow functions take lists of numbers: the engine hands them
// the scalars of the call or the cells of a column.
import { isBlank, toNumber } from "../values";
import { Fn, finite, whole } from "./shared";

const n = (v: unknown, fallback?: number): number | null => (v === undefined || isBlank(v) ? (fallback ?? null) : toNumber(v));

/** Reads the numbers of a call; null when any is missing and has no default. */
function read(a: unknown[], defaults: (number | undefined)[]): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < defaults.length; i++) {
    const v = n(a[i], defaults[i]);
    if (v === null) return null;
    out.push(v);
  }
  return out;
}

export const pmt = (rate: number, nper: number, pv: number, fv = 0, type = 0): number => (rate === 0 ? -(pv + fv) / nper : (-(fv + pv * (1 + rate) ** nper) * rate) / ((1 + rate * type) * ((1 + rate) ** nper - 1)));
export const fv = (rate: number, nper: number, payment: number, pv = 0, type = 0): number => (rate === 0 ? -(pv + payment * nper) : -(pv * (1 + rate) ** nper + (payment * (1 + rate * type) * ((1 + rate) ** nper - 1)) / rate));
export const pv = (rate: number, nper: number, payment: number, fv_ = 0, type = 0): number => (rate === 0 ? -(fv_ + payment * nper) : -(fv_ + (payment * (1 + rate * type) * ((1 + rate) ** nper - 1)) / rate) / (1 + rate) ** nper);
export function nper(rate: number, payment: number, pv_: number, fv_ = 0, type = 0): number {
  if (rate === 0) return -(pv_ + fv_) / payment;
  const a = payment * (1 + rate * type) - fv_ * rate;
  const b = payment * (1 + rate * type) + pv_ * rate;
  return Math.log(a / b) / Math.log(1 + rate);
}

/** The rate of an annuity, by Newton's method from a guess, falling back to bisection. */
export function rate(nper_: number, payment: number, pv_: number, fv_ = 0, type = 0, guess = 0.1): number {
  const f = (r: number): number => (r === 0 ? pv_ + payment * nper_ + fv_ : pv_ * (1 + r) ** nper_ + (payment * (1 + r * type) * ((1 + r) ** nper_ - 1)) / r + fv_);
  let r = guess;
  for (let i = 0; i < 100; i++) {
    const h = 1e-7;
    const d = (f(r + h) - f(r - h)) / (2 * h);
    if (d === 0 || !Number.isFinite(d)) break;
    const next = r - f(r) / d;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - r) < 1e-12) return next;
    r = next <= -1 ? (r - 1) / 2 : next;
  }
  // bracket and bisect
  let lo = -0.99;
  let hi = 10;
  if (Math.sign(f(lo)) === Math.sign(f(hi))) return Number.NaN;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(f(mid)) === Math.sign(f(lo))) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function ipmt(rate_: number, per: number, nper_: number, pv_: number, fv_ = 0, type = 0): number {
  if (per < 1 || per > nper_) return Number.NaN;
  if (type === 1 && per === 1) return 0;
  const payment = pmt(rate_, nper_, pv_, fv_, type);
  const balance = type === 1 ? fv(rate_, per - 2, payment, pv_, 1) : fv(rate_, per - 1, payment, pv_, 0);
  const interest = balance * rate_;
  return type === 1 ? interest / (1 + rate_) : interest;
}

export const npv = (rate_: number, values: readonly number[]): number => values.reduce((s, v, i) => s + v / (1 + rate_) ** (i + 1), 0);

/** The rate where the net present value of the cash flows (the first one at time 0) is 0. */
export function irr(values: readonly number[], guess = 0.1): number {
  if (!values.some((v) => v > 0) || !values.some((v) => v < 0)) return Number.NaN;
  const f = (r: number): number => values.reduce((s, v, i) => s + v / (1 + r) ** i, 0);
  let r = guess;
  for (let i = 0; i < 100; i++) {
    const h = 1e-7;
    const d = (f(r + h) - f(r - h)) / (2 * h);
    if (d === 0 || !Number.isFinite(d)) break;
    const next = r - f(r) / d;
    if (!Number.isFinite(next) || next <= -1) break;
    if (Math.abs(next - r) < 1e-12) return next;
    r = next;
  }
  let lo = -0.999999;
  let hi = 1;
  while (Math.sign(f(lo)) === Math.sign(f(hi)) && hi < 1e6) hi *= 2;
  if (Math.sign(f(lo)) === Math.sign(f(hi))) return Number.NaN;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(f(mid)) === Math.sign(f(lo))) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function mirr(values: readonly number[], finance: number, reinvest: number): number {
  const count = values.length;
  const positives = values.map((v) => (v > 0 ? v : 0));
  const negatives = values.map((v) => (v < 0 ? v : 0));
  if (!positives.some((v) => v > 0) || !negatives.some((v) => v < 0)) return Number.NaN;
  const up = -npv(reinvest, positives) * (1 + reinvest) ** count;
  const down = npv(finance, negatives) * (1 + finance);
  return (up / down) ** (1 / (count - 1)) - 1;
}

/** XNPV: cash flows on irregular dates (as day numbers), discounted over 365-day years from the first date. */
export const xnpv = (rate_: number, values: readonly number[], days: readonly number[]): number => values.reduce((s, v, i) => s + v / (1 + rate_) ** ((days[i] - days[0]) / 365), 0);
export function xirr(values: readonly number[], days: readonly number[], guess = 0.1): number {
  if (!values.some((v) => v > 0) || !values.some((v) => v < 0)) return Number.NaN;
  const f = (r: number): number => xnpv(r, values, days);
  let lo = -0.999999;
  let hi = 1;
  while (Math.sign(f(lo)) === Math.sign(f(hi)) && hi < 1e6) hi *= 2;
  if (Math.sign(f(lo)) === Math.sign(f(hi))) return Number.NaN;
  void guess;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(f(mid)) === Math.sign(f(lo))) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export const FINANCIAL_FUNCTIONS: Record<string, Fn> = {
  PMT: (a) => {
    const v = read(a, [undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(pmt(v[0], v[1], v[2], v[3], v[4]));
  },
  PV: (a) => {
    const v = read(a, [undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(pv(v[0], v[1], v[2], v[3], v[4]));
  },
  FV: (a) => {
    const v = read(a, [undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(fv(v[0], v[1], v[2], v[3], v[4]));
  },
  NPER: (a) => {
    const v = read(a, [undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(nper(v[0], v[1], v[2], v[3], v[4]));
  },
  RATE: (a) => {
    const v = read(a, [undefined, undefined, undefined, 0, 0, 0.1]);
    return v === null ? null : finite(rate(v[0], v[1], v[2], v[3], v[4], v[5]));
  },
  IPMT: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(ipmt(v[0], v[1], v[2], v[3], v[4], v[5]));
  },
  PPMT: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, 0, 0]);
    return v === null ? null : finite(pmt(v[0], v[2], v[3], v[4], v[5]) - ipmt(v[0], v[1], v[2], v[3], v[4], v[5]));
  },
  // ISPMT(rate, per, nper, pv): the interest of a loan paid back in equal principal parts.
  ISPMT: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined]);
    return v === null ? null : finite(-v[3] * v[0] * (1 - v[1] / v[2]));
  },
  CUMIPMT: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, undefined, 0]);
    if (v === null || v[0] <= 0 || v[1] <= 0 || v[2] <= 0 || v[3] < 1 || v[4] < v[3]) return null;
    let sum = 0;
    for (let per = Math.trunc(v[3]); per <= v[4]; per++) sum += ipmt(v[0], per, v[1], v[2], 0, v[5]);
    return finite(sum);
  },
  CUMPRINC: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, undefined, 0]);
    if (v === null || v[0] <= 0 || v[1] <= 0 || v[2] <= 0 || v[3] < 1 || v[4] < v[3]) return null;
    let sum = 0;
    for (let per = Math.trunc(v[3]); per <= v[4]; per++) sum += pmt(v[0], v[1], v[2], 0, v[5]) - ipmt(v[0], per, v[1], v[2], 0, v[5]);
    return finite(sum);
  },
  SLN: (a) => {
    const v = read(a, [undefined, undefined, undefined]);
    return v === null || v[2] === 0 ? null : (v[0] - v[1]) / v[2];
  },
  SYD: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined]);
    return v === null || v[2] <= 0 || v[3] < 1 || v[3] > v[2] ? null : ((v[0] - v[1]) * (v[2] - v[3] + 1) * 2) / (v[2] * (v[2] + 1));
  },
  DDB: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, 2]);
    if (v === null || v[2] <= 0 || v[3] < 1 || v[3] > v[2] || v[0] < 0 || v[1] < 0) return null;
    const [cost, salvage, life, period, factor] = v;
    let book = cost;
    let depreciation = 0;
    for (let i = 1; i <= Math.ceil(period); i++) {
      depreciation = Math.max(0, Math.min((book * factor) / life, book - salvage));
      book -= depreciation;
    }
    return depreciation;
  },
  DB: (a) => {
    const v = read(a, [undefined, undefined, undefined, undefined, 12]);
    if (v === null || v[2] <= 0 || v[3] < 1 || v[0] <= 0) return null;
    const [cost, salvage, life, period, month] = v;
    const r = Math.round((1 - (salvage / cost) ** (1 / life)) * 1000) / 1000;
    let total = 0;
    let dep = 0;
    for (let i = 1; i <= period; i++) {
      dep = i === 1 ? (cost * r * month) / 12 : i === life + 1 ? ((cost - total) * r * (12 - month)) / 12 : (cost - total) * r;
      total += dep;
    }
    return dep;
  },
  EFFECT: (a) => {
    const v = read(a, [undefined, undefined]);
    return v === null || v[0] <= 0 || v[1] < 1 ? null : (1 + v[0] / Math.trunc(v[1])) ** Math.trunc(v[1]) - 1;
  },
  NOMINAL: (a) => {
    const v = read(a, [undefined, undefined]);
    return v === null || v[0] <= 0 || v[1] < 1 ? null : Math.trunc(v[1]) * ((1 + v[0]) ** (1 / Math.trunc(v[1])) - 1);
  },
  PDURATION: (a) => {
    const v = read(a, [undefined, undefined, undefined]);
    return v === null || v[0] <= 0 || v[1] <= 0 || v[2] <= 0 ? null : Math.log(v[2] / v[1]) / Math.log(1 + v[0]);
  },
  RRI: (a) => {
    const v = read(a, [undefined, undefined, undefined]);
    return v === null || v[0] <= 0 || v[1] === 0 ? null : (v[2] / v[1]) ** (1 / v[0]) - 1;
  },
  // DOLLARDE(fractional dollar, fraction) and DOLLARFR: prices quoted as 1.08 (1 and 8/16) and their decimals.
  DOLLARDE: (a) => {
    const v = read(a, [undefined, undefined]);
    const f = v === null ? null : whole(v[1]);
    if (v === null || f === null || f < 1) return null;
    const sign = Math.sign(v[0]);
    const x = Math.abs(v[0]);
    const int = Math.trunc(x);
    const digits = Math.ceil(Math.log10(f));
    return sign * (int + ((x - int) * 10 ** digits) / f);
  },
  DOLLARFR: (a) => {
    const v = read(a, [undefined, undefined]);
    const f = v === null ? null : whole(v[1]);
    if (v === null || f === null || f < 1) return null;
    const sign = Math.sign(v[0]);
    const x = Math.abs(v[0]);
    const int = Math.trunc(x);
    const digits = Math.ceil(Math.log10(f));
    return sign * (int + ((x - int) * f) / 10 ** digits);
  },
};
