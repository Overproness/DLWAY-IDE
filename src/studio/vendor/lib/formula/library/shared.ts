// What the function files of the library share: reading an argument as a number, a whole number, text or a true/false, and the signature of a function.
import { isBlank, toBoolean, toNumber } from "../values";

export type Fn = (args: unknown[]) => unknown;

export const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
export const whole = (v: unknown): number | null => {
  const n = toNumber(v);
  return n === null ? null : Math.trunc(n);
};
export const num = toNumber;
export const flag = (v: unknown, fallback = false): boolean => (v === undefined || isBlank(v) ? fallback : toBoolean(v));
export const finite = (n: number): number | null => (Number.isFinite(n) ? n : null);

/** A function of numbers: an empty cell or text that is not a number in any argument gives an empty cell; NaN and infinity do too. */
export const numeric =
  (count: number, f: (...n: number[]) => number | null): Fn =>
  (a) => {
    const ns: number[] = [];
    for (let i = 0; i < count; i++) {
      const n = toNumber(a[i]);
      if (n === null) return null;
      ns.push(n);
    }
    const out = f(...ns);
    return out === null || !Number.isFinite(out) ? null : out;
  };
