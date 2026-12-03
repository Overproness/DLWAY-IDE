// Bond and security functions on Excel's day-count bases (0 = 30/360 US, 1 = actual/actual, 2 = actual/360, 3 = actual/365, 4 = 30/360 European): the coupon dates and counts
// (COUPPCD, COUPNCD, COUPNUM, COUPDAYBS, COUPDAYS, COUPDAYSNC), the price and yield of a coupon bond (PRICE, YIELD), its duration (DURATION, MDURATION), accrued interest
// (ACCRINT, ACCRINTM), discount securities (DISC, PRICEDISC, INTRATE, RECEIVED), Treasury bills (TBILLPRICE, TBILLYIELD, TBILLEQ) and fractional prices .
// Dates are the text or dates of the formula language; a date result is written as a date. Anything that is not valid (settlement on or after maturity, a frequency other than 1, 2, 4,
// a negative rate) is an empty cell, as Excel's #NUM!.
import { isBlank, toNumber } from "../values";
import { days360, msToText, toMs, yearFraction } from "../textDate";
import { Fn, finite, whole } from "./shared";

const DAY_MS = 86_400_000;
const days = (a: number, b: number): number => Math.round((b - a) / DAY_MS);
const n = (v: unknown, fallback?: number): number | null => (v === undefined || isBlank(v) ? (fallback ?? null) : toNumber(v));

/** The date `months` after another, keeping the day of the month, or the last day of the month when `endOfMonth` is set (a bond that matures on the last day pays on last days). */
function addMonths(ms: number, months: number, endOfMonth: boolean): number {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastOfTarget = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = endOfMonth ? lastOfTarget : Math.min(d.getUTCDate(), lastOfTarget);
  return Date.UTC(y, m, day);
}
const isLastDay = (ms: number): boolean => new Date(ms + DAY_MS).getUTCDate() === 1;

interface Schedule {
  /** The coupon date on or before settlement, and the next one after it. */
  previous: number;
  next: number;
  /** How many coupons are paid from settlement to maturity. */
  count: number;
}

function schedule(settlement: number, maturity: number, frequency: number): Schedule | null {
  if (![1, 2, 4].includes(frequency) || settlement >= maturity) return null;
  const step = 12 / frequency;
  const eom = isLastDay(maturity);
  // Step back from maturity by whole coupon periods until a date is on or before settlement.
  let count = 0;
  let next = maturity;
  let k = 0;
  for (;;) {
    const candidate = addMonths(maturity, -step * (k + 1), eom);
    if (candidate <= settlement) return { previous: candidate, next, count: count + 1 };
    next = candidate;
    count++;
    k++;
    if (k > 4000) return null;
  }
}

const dateOf = (v: unknown): number | null => toMs(v);
const BASES = new Set([0, 1, 2, 3, 4]);
const basisOf = (v: unknown): number | null => {
  const b = v === undefined || isBlank(v) ? 0 : whole(v);
  return b !== null && BASES.has(b) ? b : null;
};

/** The days from a coupon date to settlement, as the basis counts them. */
const daysBetween = (a: number, b: number, basis: number): number => (basis === 0 ? days360(a, b, false) : basis === 4 ? days360(a, b, true) : days(a, b));

interface CouponTerms {
  s: number;
  m: number;
  f: number;
  basis: number;
  sched: Schedule;
  /** A: days from the previous coupon to settlement. */
  accrued: number;
  /** E: days in the coupon period. */
  period: number;
  /** DSC: days from settlement to the next coupon. */
  toNext: number;
}

function terms(settlementV: unknown, maturityV: unknown, frequencyV: unknown, basisV: unknown): CouponTerms | null {
  const s = dateOf(settlementV);
  const m = dateOf(maturityV);
  const f = whole(frequencyV);
  const basis = basisOf(basisV);
  if (s === null || m === null || f === null || basis === null) return null;
  const sched = schedule(s, m, f);
  if (!sched) return null;
  const accrued = daysBetween(sched.previous, s, basis);
  const period = basis === 1 ? days(sched.previous, sched.next) : basis === 3 ? 365 / f : 360 / f;
  const toNext = basis === 0 || basis === 4 ? period - accrued : days(s, sched.next);
  return { s, m, f, basis, sched, accrued, period, toNext };
}

/** The price per 100 of face value of a bond that pays coupons: the present value of what it pays at the yield, less the interest already accrued. */
function bondPrice(t: CouponTerms, rate: number, yld: number, redemption: number): number {
  const N = t.sched.count;
  const coupon = (100 * rate) / t.f;
  const growth = 1 + yld / t.f;
  const dsc = t.toNext / t.period;
  if (N === 1) return (redemption + coupon) / (1 + dsc * (yld / t.f)) - coupon * (t.accrued / t.period);
  let price = redemption / growth ** (N - 1 + dsc);
  for (let k = 1; k <= N; k++) price += coupon / growth ** (k - 1 + dsc);
  return price - coupon * (t.accrued / t.period);
}

function bondYield(t: CouponTerms, rate: number, price: number, redemption: number): number | null {
  const N = t.sched.count;
  if (N === 1) {
    const par = 100;
    const dsc = t.toNext / t.period;
    const a = t.accrued / t.period;
    const numerator = redemption / par + rate / t.f - (price / par + a * (rate / t.f));
    const denominator = price / par + a * (rate / t.f);
    return (numerator / denominator) * (t.f / dsc);
  }
  // Newton's method on the price, falling back to bisection if it does not settle.
  let y = rate;
  for (let i = 0; i < 100; i++) {
    const h = 1e-7;
    const f0 = bondPrice(t, rate, y, redemption) - price;
    const slope = (bondPrice(t, rate, y + h, redemption) - bondPrice(t, rate, y - h, redemption)) / (2 * h);
    if (!Number.isFinite(slope) || slope === 0) break;
    const next = y - f0 / slope;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - y) < 1e-12) return next;
    y = next;
  }
  let lo = -0.99 * t.f;
  let hi = 10;
  const sign = Math.sign(bondPrice(t, rate, lo, redemption) - price);
  if (sign === Math.sign(bondPrice(t, rate, hi, redemption) - price)) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(bondPrice(t, rate, mid, redemption) - price) === sign) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function macaulay(t: CouponTerms, coupon: number, yld: number): number {
  const N = t.sched.count;
  const c = (100 * coupon) / t.f;
  const growth = 1 + yld / t.f;
  const dsc = t.toNext / t.period;
  let weighted = 0;
  let value = 0;
  for (let k = 1; k <= N; k++) {
    const flow = k === N ? c + 100 : c;
    const time = k - 1 + dsc;
    const pv = flow / growth ** time;
    value += pv;
    weighted += (time / t.f) * pv;
  }
  return weighted / value;
}

const fraction = (a: number, b: number, basis: number): number | null => yearFraction(a, b, basis);
const dateText = (ms: number): string => msToText(ms);

export const BOND_FUNCTIONS: Record<string, Fn> = {
  COUPPCD: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? dateText(t.sched.previous) : null;
  },
  COUPNCD: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? dateText(t.sched.next) : null;
  },
  COUPNUM: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? t.sched.count : null;
  },
  COUPDAYBS: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? t.accrued : null;
  },
  COUPDAYS: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? t.period : null;
  },
  COUPDAYSNC: (a) => {
    const t = terms(a[0], a[1], a[2], a[3]);
    return t ? t.toNext : null;
  },
  PRICE: (a) => {
    const t = terms(a[0], a[1], a[5], a[6]);
    const rate = n(a[2]);
    const yld = n(a[3]);
    const redemption = n(a[4]);
    if (!t || rate === null || yld === null || redemption === null || rate < 0 || yld < 0 || redemption <= 0) return null;
    return finite(bondPrice(t, rate, yld, redemption));
  },
  YIELD: (a) => {
    const t = terms(a[0], a[1], a[5], a[6]);
    const rate = n(a[2]);
    const price = n(a[3]);
    const redemption = n(a[4]);
    if (!t || rate === null || price === null || redemption === null || rate < 0 || price <= 0 || redemption <= 0) return null;
    const y = bondYield(t, rate, price, redemption);
    return y === null ? null : finite(y);
  },
  DURATION: (a) => {
    const t = terms(a[0], a[1], a[4], a[5]);
    const coupon = n(a[2]);
    const yld = n(a[3]);
    if (!t || coupon === null || yld === null || coupon < 0 || yld < 0) return null;
    return finite(macaulay(t, coupon, yld));
  },
  MDURATION: (a) => {
    const t = terms(a[0], a[1], a[4], a[5]);
    const coupon = n(a[2]);
    const yld = n(a[3]);
    if (!t || coupon === null || yld === null || coupon < 0 || yld < 0) return null;
    return finite(macaulay(t, coupon, yld) / (1 + yld / t.f));
  },
  ACCRINT: (a) => {
    const issue = dateOf(a[0]);
    const settlement = dateOf(a[2]);
    const rate = n(a[3]);
    const par = n(a[4], 1000);
    const f = whole(a[5]);
    const basis = basisOf(a[6]);
    if (issue === null || settlement === null || rate === null || par === null || f === null || basis === null || ![1, 2, 4].includes(f) || rate <= 0 || par <= 0 || issue >= settlement) return null;
    const frac = fraction(issue, settlement, basis);
    return frac === null ? null : finite(par * rate * frac);
  },
  ACCRINTM: (a) => {
    const issue = dateOf(a[0]);
    const settlement = dateOf(a[1]);
    const rate = n(a[2]);
    const par = n(a[3], 1000);
    const basis = basisOf(a[4]);
    if (issue === null || settlement === null || rate === null || par === null || basis === null || rate <= 0 || par <= 0 || issue >= settlement) return null;
    const frac = fraction(issue, settlement, basis);
    return frac === null ? null : finite(par * rate * frac);
  },
  DISC: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const price = n(a[2]);
    const redemption = n(a[3]);
    const basis = basisOf(a[4]);
    if (s === null || m === null || price === null || redemption === null || basis === null || s >= m || price <= 0 || redemption <= 0) return null;
    const frac = fraction(s, m, basis);
    return frac === null || frac === 0 ? null : finite(((redemption - price) / redemption) / frac);
  },
  PRICEDISC: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const discount = n(a[2]);
    const redemption = n(a[3]);
    const basis = basisOf(a[4]);
    if (s === null || m === null || discount === null || redemption === null || basis === null || s >= m || discount <= 0 || redemption <= 0) return null;
    const frac = fraction(s, m, basis);
    return frac === null ? null : finite(redemption - discount * redemption * frac);
  },
  INTRATE: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const investment = n(a[2]);
    const redemption = n(a[3]);
    const basis = basisOf(a[4]);
    if (s === null || m === null || investment === null || redemption === null || basis === null || s >= m || investment <= 0 || redemption <= 0) return null;
    const frac = fraction(s, m, basis);
    return frac === null || frac === 0 ? null : finite(((redemption - investment) / investment) / frac);
  },
  RECEIVED: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const investment = n(a[2]);
    const discount = n(a[3]);
    const basis = basisOf(a[4]);
    if (s === null || m === null || investment === null || discount === null || basis === null || s >= m || investment <= 0 || discount <= 0) return null;
    const frac = fraction(s, m, basis);
    return frac === null ? null : finite(investment / (1 - discount * frac));
  },
  TBILLPRICE: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const discount = n(a[2]);
    if (s === null || m === null || discount === null || s >= m || discount <= 0 || days(s, m) > 365) return null;
    return finite(100 * (1 - (discount * days(s, m)) / 360));
  },
  TBILLYIELD: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const price = n(a[2]);
    if (s === null || m === null || price === null || s >= m || price <= 0 || days(s, m) > 365) return null;
    return finite(((100 - price) / price) * (360 / days(s, m)));
  },
  TBILLEQ: (a) => {
    const s = dateOf(a[0]);
    const m = dateOf(a[1]);
    const discount = n(a[2]);
    if (s === null || m === null || discount === null || s >= m || discount <= 0 || days(s, m) > 365) return null;
    const dsm = days(s, m);
    if (dsm <= 182) return finite((365 * discount) / (360 - discount * dsm));
    // A bill longer than half a year: Excel's own formula for the bond-equivalent yield.
    const price = 100 * (1 - (discount * dsm) / 360);
    const a2 = dsm / 365;
    return finite((-2 * a2 + 2 * Math.sqrt(a2 * a2 - (2 * a2 - 1) * (1 - 100 / price))) / (2 * a2 - 1));
  },
};
