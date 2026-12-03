// Kaplan–Meier: the chance of getting past each moment without the event happening (a customer not yet placing a second order, a machine not yet failing), when some of the people observed have not had the event by the time
// observation stopped (censored). The standard error is Greenwood's.

export interface SurvivalPoint {
  time: number;
  /** Subjects still being followed just before this time. */
  atRisk: number;
  events: number;
  censored: number;
  survival: number;
  standardError: number;
  /** A 95% interval on the log-log scale, kept inside 0–1. */
  lower: number;
  upper: number;
}

/** `durations` are how long each was observed; `events[i]` is true when the event happened at that time and false when observation stopped without it. */
export function kaplanMeier(durations: readonly number[], events: readonly boolean[]): SurvivalPoint[] {
  const n = durations.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => durations[a] - durations[b]);
  const times = [...new Set(order.map((i) => durations[i]))];
  const out: SurvivalPoint[] = [];
  let atRisk = n;
  let survival = 1;
  let greenwood = 0;
  for (const time of times) {
    const at = order.filter((i) => durations[i] === time);
    const d = at.filter((i) => events[i]).length;
    const c = at.length - d;
    if (d > 0) {
      survival *= 1 - d / atRisk;
      greenwood += atRisk - d > 0 ? d / (atRisk * (atRisk - d)) : 0;
    }
    if (d > 0 || c > 0) {
      const se = survival * Math.sqrt(greenwood);
      let lower = survival;
      let upper = survival;
      if (survival > 0 && survival < 1 && greenwood > 0) {
        const logLog = Math.log(-Math.log(survival));
        const seLogLog = Math.sqrt(greenwood) / Math.abs(Math.log(survival));
        lower = Math.exp(-Math.exp(logLog + 1.959964 * seLogLog));
        upper = Math.exp(-Math.exp(logLog - 1.959964 * seLogLog));
      }
      out.push({ time, atRisk, events: d, censored: c, survival, standardError: se, lower, upper });
    }
    atRisk -= at.length;
  }
  return out;
}

/** The first time the curve is at or below one half, or null when it never gets there. */
export function medianSurvival(curve: readonly SurvivalPoint[]): number | null {
  return curve.find((p) => p.survival <= 0.5)?.time ?? null;
}

/** The Lorenz curve of non-negative amounts (the share held by the poorest k out of n) and the Gini coefficient. */
export function lorenz(values: readonly number[]): { points: { population: number; share: number }[]; gini: number } {
  const xs = [...values].sort((a, b) => a - b);
  const total = xs.reduce((a, b) => a + b, 0);
  const n = xs.length;
  let run = 0;
  const points = [{ population: 0, share: 0 }, ...xs.map((x, i) => ({ population: (i + 1) / n, share: total === 0 ? (i + 1) / n : (run += x) / total }))];
  const gini = total === 0 || n === 0 ? 0 : (2 * xs.reduce((a, x, i) => a + (i + 1) * x, 0)) / (n * total) - (n + 1) / n;
  return { points, gini };
}
