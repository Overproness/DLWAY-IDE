// Which standard deviation a profile shows. The profile divides by n ("population", what the database's stddev_pop does and what the column is when it is all the data), a person who treats
// the rows as a sample of something larger wants the one that divides by n - 1 ("sample", Excel's STDEV.S, pandas' .std()). The choice is kept per browser and read by the profile views
// and by the table/CSV/HTML a profile is written out as; the measured value does not change, only the divisor, so a switch needs no re-profile.

import type { NumericSummary } from "../eda";

export type StdevBasis = "population" | "sample";

export const DEFAULT_STDEV_BASIS: StdevBasis = "population";

export const STDEV_BASIS_LABEL: Record<StdevBasis, string> = { population: "population (divide by n)", sample: "sample (divide by n - 1)" };

/** The standard deviation on the chosen basis. A profile without its value count (an older stored one) and a single value have no sample standard deviation: those stay as measured / empty. */
export function stdevOf(numeric: Pick<NumericSummary, "std" | "n">, basis: StdevBasis): number | null {
  if (basis === "population") return numeric.std;
  const n = numeric.n;
  if (n === undefined) return numeric.std;
  if (n < 2) return null;
  return numeric.std * Math.sqrt(n / (n - 1));
}

export const STDEV_BASIS_KEY = "dlway.profile.stdevBasis";

const listeners = new Set<() => void>();
let cached: StdevBasis | null = null;

function readStored(): StdevBasis {
  try {
    return globalThis.localStorage?.getItem(STDEV_BASIS_KEY) === "sample" ? "sample" : DEFAULT_STDEV_BASIS;
  } catch {
    return DEFAULT_STDEV_BASIS;
  }
}

/** The basis as last chosen in this browser (population until a person picks sample). */
export function stdevBasis(): StdevBasis {
  cached ??= readStored();
  return cached;
}

export function setStdevBasis(basis: StdevBasis): void {
  cached = basis;
  try {
    if (basis === DEFAULT_STDEV_BASIS) globalThis.localStorage?.removeItem(STDEV_BASIS_KEY);
    else globalThis.localStorage?.setItem(STDEV_BASIS_KEY, basis);
  } catch {
    // a browser that refuses storage keeps the choice for this visit only
  }
  for (const listener of [...listeners]) listener();
}

export function subscribeStdevBasis(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget what was read so the next call reads storage again. */
export function resetStdevBasisCache(): void {
  cached = null;
}
