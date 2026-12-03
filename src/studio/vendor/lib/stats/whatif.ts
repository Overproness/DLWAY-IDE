// What-if analysis: Goal Seek, one- and two-variable Data Tables, Scenario Manager summaries, Monte Carlo simulation with seeded draws, and sensitivity (tornado) analysis. A model is a plain
// function of its inputs, so the same engine serves a formula, a measure or a spreadsheet-style calculation.
import { percentileInc, mean, sortedCopy, stdev } from "./descriptive";
import { normalInv } from "./special";
import { seededRandom } from "./optimize";

export interface GoalSeekResult {
  /** The input that gives the target (or the closest found). */
  x: number;
  /** What the model gives at that input. */
  value: number;
  converged: boolean;
  iterations: number;
}

/**
 * Finds the input that makes `f` equal `target`, as Excel's Goal Seek does: secant steps from the guess, and when those do not settle, a bracket around the guess that is narrowed by
 * bisection. `lower` and `upper` limit where it looks.
 */
export function goalSeek(f: (x: number) => number, target: number, options: { guess?: number; lower?: number; upper?: number; tolerance?: number; maxIterations?: number } = {}): GoalSeekResult {
  const g = (x: number): number => f(x) - target;
  const tolerance = options.tolerance ?? 1e-10;
  const lo = options.lower ?? -Infinity;
  const hi = options.upper ?? Infinity;
  const clamp = (x: number): number => Math.min(hi, Math.max(lo, x));
  let x0 = clamp(options.guess ?? 0);
  let iterations = 0;
  // secant
  let x1 = clamp(x0 + (Math.abs(x0) > 1e-8 ? Math.abs(x0) * 1e-4 : 1e-4));
  let f0 = g(x0);
  let f1 = g(x1);
  for (; iterations < (options.maxIterations ?? 100); iterations++) {
    if (Math.abs(f1) <= tolerance) return { x: x1, value: f(x1), converged: true, iterations };
    if (f1 === f0 || !Number.isFinite(f0) || !Number.isFinite(f1)) break;
    const x2 = clamp(x1 - (f1 * (x1 - x0)) / (f1 - f0));
    x0 = x1;
    f0 = f1;
    x1 = x2;
    f1 = g(x1);
    if (x1 === x0) break;
  }
  if (Math.abs(f1) <= tolerance) return { x: x1, value: f(x1), converged: true, iterations };
  // bracket around the guess, then bisect
  const centre = clamp(options.guess ?? 0);
  let step = Math.max(1, Math.abs(centre));
  let a = centre;
  let b = centre;
  let fa = g(a);
  let fb = fa;
  for (let k = 0; k < 80 && Math.sign(fa) === Math.sign(fb) && fa !== 0; k++) {
    a = clamp(centre - step);
    b = clamp(centre + step);
    fa = g(a);
    fb = g(b);
    step *= 2;
  }
  if (fa === 0) return { x: a, value: f(a), converged: true, iterations };
  if (Math.sign(fa) === Math.sign(fb)) {
    const best = Math.abs(f1) < Math.abs(fa) ? x1 : a;
    return { x: best, value: f(best), converged: false, iterations };
  }
  for (let k = 0; k < 300; k++, iterations++) {
    const m = (a + b) / 2;
    const fm = g(m);
    if (Math.abs(fm) <= tolerance || b - a < 1e-15 * (1 + Math.abs(m))) return { x: m, value: f(m), converged: true, iterations };
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else b = m;
  }
  const m = (a + b) / 2;
  return { x: m, value: f(m), converged: Math.abs(g(m)) < 1e-6, iterations };
}

/** A one-variable Data Table: the model's result for each input. */
export function dataTable(f: (x: number) => number, inputs: readonly number[]): { input: number; result: number }[] {
  return inputs.map((input) => ({ input, result: f(input) }));
}

/** A two-variable Data Table: rows for the first input, columns for the second. */
export function dataTable2(f: (row: number, column: number) => number, rowInputs: readonly number[], columnInputs: readonly number[]): number[][] {
  return rowInputs.map((r) => columnInputs.map((c) => f(r, c)));
}

/** A Scenario Manager summary: for each named scenario (a set of input values) the result cells of the model. */
export function scenarioSummary<I extends Record<string, number>, O extends Record<string, number>>(model: (inputs: I) => O, scenarios: { name: string; inputs: I }[]): { name: string; inputs: I; results: O }[] {
  return scenarios.map((s) => ({ name: s.name, inputs: s.inputs, results: model(s.inputs) }));
}

// ---- Monte Carlo ----------------------------------------------------------------------------------------------------------------------------------------
export type Distribution =
  | { kind: "constant"; value: number }
  | { kind: "uniform"; min: number; max: number }
  | { kind: "normal"; mean: number; sd: number }
  | { kind: "lognormal"; mu: number; sigma: number }
  | { kind: "triangular"; min: number; mode: number; max: number }
  | { kind: "discrete"; values: number[]; weights?: number[] };

/** One draw from a distribution, from a source of uniform numbers. */
export function draw(d: Distribution, rand: () => number): number {
  switch (d.kind) {
    case "constant":
      return d.value;
    case "uniform":
      return d.min + (d.max - d.min) * rand();
    case "normal":
      return d.mean + d.sd * normalInv(Math.min(1 - 1e-12, Math.max(1e-12, rand())));
    case "lognormal":
      return Math.exp(d.mu + d.sigma * normalInv(Math.min(1 - 1e-12, Math.max(1e-12, rand()))));
    case "triangular": {
      const u = rand();
      const c = (d.mode - d.min) / (d.max - d.min);
      return u < c ? d.min + Math.sqrt(u * (d.max - d.min) * (d.mode - d.min)) : d.max - Math.sqrt((1 - u) * (d.max - d.min) * (d.max - d.mode));
    }
    case "discrete": {
      const w = d.weights ?? d.values.map(() => 1);
      const total = w.reduce((s, v) => s + v, 0);
      let t = rand() * total;
      for (let i = 0; i < d.values.length; i++) {
        t -= w[i];
        if (t < 0) return d.values[i];
      }
      return d.values[d.values.length - 1];
    }
  }
}

export interface MonteCarloResult {
  runs: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  percentiles: Record<number, number>;
  /** The share of runs above each threshold asked for. */
  probabilityAbove: Record<number, number>;
  histogram: { from: number; to: number; count: number }[];
  results: number[];
}

/** Runs a model many times with its inputs drawn from distributions. The same seed gives the same answer. */
export function monteCarlo(model: (inputs: Record<string, number>) => number, inputs: Record<string, Distribution>, options: { runs?: number; seed?: number; thresholds?: number[]; bins?: number } = {}): MonteCarloResult {
  const runs = options.runs ?? 10_000;
  const rand = seededRandom(options.seed ?? 42);
  const names = Object.keys(inputs);
  const results: number[] = [];
  for (let r = 0; r < runs; r++) {
    const values: Record<string, number> = {};
    for (const name of names) values[name] = draw(inputs[name], rand);
    results.push(model(values));
  }
  const sorted = sortedCopy(results);
  const percentiles: Record<number, number> = {};
  for (const p of [1, 5, 10, 25, 50, 75, 90, 95, 99]) percentiles[p] = percentileInc(sorted, p / 100);
  const bins = options.bins ?? 20;
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  const width = (hi - lo) / bins || 1;
  const histogram = Array.from({ length: bins }, (_, i) => ({ from: lo + i * width, to: lo + (i + 1) * width, count: 0 }));
  for (const v of results) histogram[Math.min(bins - 1, Math.floor((v - lo) / width))].count++;
  const probabilityAbove: Record<number, number> = {};
  for (const t of options.thresholds ?? []) probabilityAbove[t] = results.filter((v) => v > t).length / runs;
  return { runs, mean: mean(results), sd: stdev(results), min: lo, max: hi, percentiles, probabilityAbove, histogram, results };
}

// ---- sensitivity ----------------------------------------------------------------------------------------------------------------------------------------
export interface TornadoBar {
  input: string;
  base: number;
  /** The result with the input lowered (and raised) by the share asked for. */
  low: number;
  high: number;
  /** The width of the swing, for ordering. */
  swing: number;
}

/** What each input does to the result when it alone moves up and down by `share` (0.1 is ±10%), biggest swing first. */
export function tornado(model: (inputs: Record<string, number>) => number, base: Record<string, number>, share = 0.1): TornadoBar[] {
  const baseline = model(base);
  return Object.keys(base)
    .map((input) => {
      const low = model({ ...base, [input]: base[input] * (1 - share) });
      const high = model({ ...base, [input]: base[input] * (1 + share) });
      return { input, base: baseline, low, high, swing: Math.abs(high - low) };
    })
    .sort((a, b) => b.swing - a.swing);
}

/** The input at which the result crosses zero (break-even), looked for with Goal Seek. */
export const breakEven = (f: (x: number) => number, options: { guess?: number; lower?: number; upper?: number } = {}): GoalSeekResult => goalSeek(f, 0, options);
