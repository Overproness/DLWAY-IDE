// "Is A really better than B?" (M5, §4.5). Two analyses, and the word "better" only when both agree:
//
//   across seeds     the variation from run to run: a paired t-test on the per-seed differences when the seeds and the split are the same on both sides, a Welch test when they are not, with
//                    the rank test (Wilcoxon, Mann-Whitney) beside it as a check that does not assume a normal distribution;
//   on the same rows the variation from the test rows: a paired bootstrap of the metric's difference over the rows both were scored on, and McNemar (classification) or Wilcoxon
//                    (regression) on the rows where they differ. It needs each model's answer for each row.
//
// The difference and its interval come before any p-value. A p-value alone never decides, and when several comparisons are made together the p-values are Holm-adjusted.

import { tInverse } from "@/lib/stats/distributions";
import { mean, stdev } from "@/lib/stats/descriptive";
import { tTestPaired, tTestUnequalVariance } from "@/lib/stats/tests";
import { adjustPValues, bootstrapCI, mannWhitney, mcnemar, sampleSizeTwoMeans, wilcoxonSignedRank } from "@/lib/stats/nonparametric";

export type Direction = "higher" | "lower";

export interface Side {
  name: string;
  /** The metric on each run of this side. */
  values: readonly number[];
  /** The seed of each run, in the same order, when they have them. */
  seeds?: readonly (number | null)[];
}

/** What each model said about each held-out row, in the same row order for both sides. */
export interface RowAnswers {
  task: "classification" | "regression";
  actual: readonly number[];
  a: readonly number[];
  b: readonly number[];
}

export interface CompareInput {
  a: Side;
  b: Side;
  metric: { name: string; direction: Direction };
  /** Both sides trained on the same split (a seed that changes only the initialisation), so runs with the same seed can be paired. */
  sameSplit?: boolean;
  rows?: RowAnswers;
  /** Why there are no rows, when the caller looked for them. */
  rowsNote?: string;
  /** The difference that would matter, for the power hint. Left out: half a point for a fraction, 1% of the mean otherwise. */
  careAbout?: number;
  /** How many comparisons are made together, for the Holm note. */
  comparisons?: number;
  /** Bootstrap resamples of the rows (2,000 when left out; the plan's 10,000 is for a result that will be quoted). */
  resamples?: number;
}

export interface Interval {
  difference: number;
  low: number;
  high: number;
}

export interface AcrossSeeds {
  test: "paired-t" | "welch";
  check: "wilcoxon" | "mann-whitney";
  n: { a: number; b: number };
  /** A minus B. */
  interval: Interval;
  p: number;
  pCheck: number;
}

export interface OnRows {
  rows: number;
  /** A minus B on the metric. */
  interval: Interval;
  test: "mcnemar" | "wilcoxon";
  p: number;
  /** The rows where one was right and the other not (classification). */
  discordant: { aOnly: number; bOnly: number } | null;
}

export type Verdict = "a-better" | "b-better" | "no-reliable-difference";

export interface Comparison {
  verdict: Verdict;
  acrossSeeds: AcrossSeeds | null;
  onRows: OnRows | null;
  /** Why an analysis was not run. */
  notes: string[];
  /** The words to show: the difference first, then what it rests on. */
  text: string;
  /** Seeds per model to detect the difference that matters, when the verdict is "no reliable difference". */
  seedsNeeded: number | null;
}

const SEEDS_NEEDED_CAP = 1000;

function intervalOfDifferences(differences: readonly number[]): Interval | null {
  const n = differences.length;
  if (n < 2) return null;
  const m = mean(differences);
  const half = -tInverse(0.025, n - 1) * (stdev(differences) / Math.sqrt(n));
  return { difference: m, low: m - half, high: m + half };
}

/** Across seeds: pair the runs by seed when the seeds and the split are the same on both sides. */
export function acrossSeeds(a: Side, b: Side, sameSplit: boolean): { result: AcrossSeeds | null; note: string | null } {
  if (a.values.length < 2 || b.values.length < 2) return { result: null, note: `Across seeds: each side needs at least 2 runs (A has ${a.values.length}, B has ${b.values.length}).` };
  const seedsA = a.seeds ?? [];
  const seedsB = b.seeds ?? [];
  const paired = sameSplit && seedsA.length === a.values.length && seedsB.length === b.values.length && seedsA.every((s) => s !== null) && seedsB.every((s) => s !== null) && seedsA.length === seedsB.length && [...seedsA].sort().join() === [...seedsB].sort().join();
  if (paired) {
    const order = (seeds: readonly (number | null)[]) => seeds.map((s, i) => [s as number, i] as const).sort((x, y) => x[0] - y[0]).map(([, i]) => i);
    const x = order(seedsA).map((i) => a.values[i]);
    const y = order(seedsB).map((i) => b.values[i]);
    const differences = x.map((v, i) => v - y[i]);
    const interval = intervalOfDifferences(differences)!;
    const t = tTestPaired(x, y);
    const check = wilcoxonSignedRank(differences);
    return { result: { test: "paired-t", check: "wilcoxon", n: { a: x.length, b: y.length }, interval, p: t.pTwoTail, pCheck: check.p }, note: null };
  }
  const t = tTestUnequalVariance(a.values, b.values);
  const difference = mean(a.values) - mean(b.values);
  const se = Math.sqrt(t.variance1 / t.n1 + t.variance2 / t.n2);
  const half = -tInverse(0.025, t.df) * se;
  const check = mannWhitney(a.values, b.values);
  return { result: { test: "welch", check: "mann-whitney", n: { a: a.values.length, b: b.values.length }, interval: { difference, low: difference - half, high: difference + half }, p: t.pTwoTail, pCheck: check.p }, note: null };
}

const accuracyOf = (actual: readonly number[], predicted: readonly number[], index: readonly number[]) => index.reduce((s, i) => s + (actual[i] === predicted[i] ? 1 : 0), 0) / index.length;
const rmseOf = (actual: readonly number[], predicted: readonly number[], index: readonly number[]) => Math.sqrt(index.reduce((s, i) => s + (actual[i] - predicted[i]) ** 2, 0) / index.length);
const maeOf = (actual: readonly number[], predicted: readonly number[], index: readonly number[]) => index.reduce((s, i) => s + Math.abs(actual[i] - predicted[i]), 0) / index.length;
/** The unweighted mean of the F1 of the classes that appear in the sample, as the evaluation records compute it. */
function macroF1Of(actual: readonly number[], predicted: readonly number[], index: readonly number[]): number {
  const tp = new Map<number, number>();
  const seen = new Map<number, number>();
  for (const i of index) {
    seen.set(actual[i], (seen.get(actual[i]) ?? 0) + 1);
    seen.set(predicted[i], (seen.get(predicted[i]) ?? 0) + 1);
    if (actual[i] === predicted[i]) tp.set(actual[i], (tp.get(actual[i]) ?? 0) + 1);
  }
  let sum = 0;
  // F1 of a class = 2·TP / (its actual rows + its predicted rows).
  for (const [label, count] of seen) sum += (2 * (tp.get(label) ?? 0)) / count;
  return seen.size ? sum / seen.size : 0;
}

/** On the same rows: the metric's difference with a paired bootstrap over the rows, and the test of the rows where the two differ. */
export function onSameRows(rows: RowAnswers, metric: string, options: { seed?: number; resamples?: number } = {}): { result: OnRows | null; note: string | null } {
  const n = rows.actual.length;
  if (n < 10 || rows.a.length !== n || rows.b.length !== n) return { result: null, note: "On the same rows: there are fewer than 10 rows both were scored on, or the answers do not line up." };
  const name = metric.toLowerCase();
  const measure = rows.task === "classification" ? (name.includes("acc") ? accuracyOf : name.includes("f1") ? macroF1Of : null) : name.includes("mae") ? maeOf : name.includes("rmse") ? rmseOf : null;
  if (!measure) return { result: null, note: `On the same rows: the metric ${metric} cannot be recomputed from the rows' answers here (accuracy, macro-F1, RMSE and MAE can).` };
  const indices = Array.from({ length: n }, (_, i) => i);
  const diff = (sample: number[]) => measure(rows.actual, rows.a, sample) - measure(rows.actual, rows.b, sample);
  const boot = bootstrapCI(indices, diff, { resamples: options.resamples ?? 2000, seed: options.seed ?? 20260101 });
  const interval = { difference: boot.estimate, low: boot.low, high: boot.high };
  if (rows.task === "classification") {
    let aOnly = 0;
    let bOnly = 0;
    for (let i = 0; i < n; i++) {
      const ra = rows.a[i] === rows.actual[i];
      const rb = rows.b[i] === rows.actual[i];
      if (ra && !rb) aOnly++;
      else if (!ra && rb) bOnly++;
    }
    const test = mcnemar(aOnly, bOnly, aOnly + bOnly < 25);
    return { result: { rows: n, interval, test: "mcnemar", p: aOnly + bOnly === 0 ? 1 : test.p, discordant: { aOnly, bOnly } }, note: null };
  }
  const errors = rows.actual.map((v, i) => Math.abs(v - rows.a[i]) - Math.abs(v - rows.b[i]));
  const nonzero = errors.filter((e) => e !== 0);
  return { result: { rows: n, interval, test: "wilcoxon", p: nonzero.length === 0 ? 1 : wilcoxonSignedRank(nonzero).p, discordant: null }, note: null };
}

const points = (value: number, fraction: boolean) => (fraction ? `${(value * 100).toFixed(1)} points` : String(Number(value.toPrecision(4))));
const signed = (value: number, fraction: boolean) => `${value >= 0 ? "+" : "-"}${points(Math.abs(value), fraction)}`;

/** Whether an interval is wholly in A's favour (+1), wholly in B's (-1), or includes no difference (0), for the metric's direction. */
function favours(interval: Interval, direction: Direction): -1 | 0 | 1 {
  const [low, high] = direction === "higher" ? [interval.low, interval.high] : [-interval.high, -interval.low];
  return low > 0 ? 1 : high < 0 ? -1 : 0;
}

export function compareRuns(input: CompareInput): Comparison {
  const { a, b, metric } = input;
  const fraction = [...a.values, ...b.values].every((v) => v >= 0 && v <= 1);
  const notes: string[] = [];
  const across = acrossSeeds(a, b, input.sameSplit === true);
  if (across.note) notes.push(across.note);
  const rows = input.rows ? onSameRows(input.rows, metric.name, { resamples: input.resamples }) : { result: null, note: input.rowsNote ?? "On the same rows: the runs did not keep each row's answer, so only the variation across seeds could be measured." };
  if (rows.note) notes.push(rows.note);
  const analyses = [across.result, rows.result].filter((x): x is AcrossSeeds | OnRows => x !== null);

  let verdict: Verdict = "no-reliable-difference";
  if (analyses.length > 0) {
    const sides = analyses.map((x) => favours(x.interval, metric.direction));
    if (sides.every((s) => s === 1)) verdict = "a-better";
    else if (sides.every((s) => s === -1)) verdict = "b-better";
  }

  // The power hint, from the spread of the runs.
  let seedsNeeded: number | null = null;
  if (verdict === "no-reliable-difference" && a.values.length >= 2 && b.values.length >= 2) {
    const sd = Math.sqrt((stdev(a.values) ** 2 + stdev(b.values) ** 2) / 2);
    const care = input.careAbout ?? (fraction ? 0.005 : Math.max(1e-9, 0.01 * Math.abs(mean([...a.values, ...b.values]))));
    if (sd > 0) seedsNeeded = Math.min(SEEDS_NEEDED_CAP, Math.ceil(sampleSizeTwoMeans(care, sd)));
  }

  const count = Math.max(1, input.comparisons ?? 1);

  const lines: string[] = [];
  const label = (v: Verdict) => (v === "a-better" ? `${a.name} is better than ${b.name}` : v === "b-better" ? `${b.name} is better than ${a.name}` : "No reliable difference between them");
  const head = analyses.length === 0 ? "Nothing could be compared." : `${label(verdict)}.`;
  lines.push(head);
  if (across.result) {
    const r = across.result;
    lines.push(`Across seeds: ${a.name} − ${b.name} = ${signed(r.interval.difference, fraction)} (95% CI ${signed(r.interval.low, fraction)} to ${signed(r.interval.high, fraction)}) over ${r.n.a} and ${r.n.b} runs, ${r.test === "paired-t" ? "paired by seed" : "unpaired (Welch)"}, p = ${r.p.toFixed(3)}; the ${r.check === "wilcoxon" ? "Wilcoxon signed-rank" : "Mann-Whitney"} check gives p = ${r.pCheck.toFixed(3)}.`);
  }
  if (rows.result) {
    const r = rows.result;
    lines.push(`On the same ${r.rows.toLocaleString("en-US")} rows: ${a.name} − ${b.name} = ${signed(r.interval.difference, fraction)} (95% CI ${signed(r.interval.low, fraction)} to ${signed(r.interval.high, fraction)}), ${r.test === "mcnemar" ? "McNemar" : "Wilcoxon"} p = ${r.p.toFixed(3)}${r.discordant ? ` (${r.discordant.aOnly} rows only ${a.name} got right, ${r.discordant.bOnly} only ${b.name})` : ""}.`);
  }
  if (analyses.length === 1 && analyses[0]) lines.push(`Only one analysis was possible (${across.result ? "across seeds" : "on the same rows"}), and the verdict rests on it alone.`);
  if (verdict === "no-reliable-difference" && analyses.length > 0) {
    lines.push("The difference could not be told apart from the variation between runs. That does not mean the two are the same.");
    if (seedsNeeded !== null) lines.push(`With this spread, about ${seedsNeeded} seeds per model would be needed to detect a ${points(input.careAbout ?? (fraction ? 0.005 : Math.abs(mean([...a.values, ...b.values])) * 0.01), fraction)} difference 80% of the time.`);
  }
  if (count > 1) lines.push(`${count} comparisons are made together: the p-values are Holm-adjusted across them (see adjustAcross), the intervals are not.`);
  if (Math.min(a.values.length, b.values.length) === 1) lines.push("1 run on a side: its variation is unknown.");
  return { verdict, acrossSeeds: across.result, onRows: rows.result, notes, text: lines.join(" "), seedsNeeded };
}

/** The p-values of several comparisons made together, Holm-adjusted across all of them (the across-seeds and the same-rows p-values of every comparison are the family). */
export function adjustAcross(comparisons: readonly Comparison[]): { acrossSeeds: (number | null)[]; onRows: (number | null)[] } {
  const slots: { comparison: number; kind: "acrossSeeds" | "onRows"; p: number }[] = [];
  comparisons.forEach((c, comparison) => {
    if (c.acrossSeeds) slots.push({ comparison, kind: "acrossSeeds", p: c.acrossSeeds.p });
    if (c.onRows) slots.push({ comparison, kind: "onRows", p: c.onRows.p });
  });
  const adjusted = adjustPValues(slots.map((s) => s.p), "holm");
  const out = { acrossSeeds: comparisons.map(() => null as number | null), onRows: comparisons.map(() => null as number | null) };
  slots.forEach((slot, i) => {
    out[slot.kind][slot.comparison] = adjusted[i];
  });
  return out;
}
