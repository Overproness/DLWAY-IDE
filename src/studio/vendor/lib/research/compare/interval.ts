// The interval a repeated run gives (M9, §4.3): the mean of runs that differ only in their seed, and the 95% t-interval of it. It is only ever made from real repeated runs; one run has a value and
// no interval, and says so.

/** Two-sided 95% Student t critical values for 1 to 30 degrees of freedom. */
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];

export function tCritical95(degreesOfFreedom: number): number {
  if (degreesOfFreedom < 1) return Number.NaN;
  return degreesOfFreedom <= 30 ? T95[degreesOfFreedom - 1] : degreesOfFreedom <= 60 ? 2.0 : 1.96;
}

export interface RunInterval {
  n: number;
  mean: number;
  /** The sample standard deviation; null for one run. */
  std: number | null;
  /** The 95% interval of the mean; null for one run, which has no variation to say anything about. */
  low: number | null;
  high: number | null;
}

export function intervalOf(values: readonly number[]): RunInterval {
  const finite = values.filter(Number.isFinite);
  const n = finite.length;
  if (n === 0) return { n: 0, mean: Number.NaN, std: null, low: null, high: null };
  const mean = finite.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { n, mean, std: null, low: null, high: null };
  const std = Math.sqrt(finite.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const half = tCritical95(n - 1) * (std / Math.sqrt(n));
  return { n, mean, std, low: mean - half, high: mean + half };
}
