// Hypothesis tests: the t-tests, the z-test, the F-test, one-way and two-factor ANOVA, and the chi-square tests, with the same numbers Excel's Analysis ToolPak reports
// (statistic, degrees of freedom, p one- and two-tailed). Inputs are plain numbers with empty cells already removed.
import { chiSquareRightTail, fCdf, fRightTail, normalCdf, tCdf, tInverse } from "./distributions";
import { mean, sum, variance } from "./descriptive";

export interface TTestResult {
  kind: "two-sample-unequal-variance" | "two-sample-equal-variance" | "paired" | "one-sample";
  n1: number;
  n2: number;
  mean1: number;
  mean2: number;
  variance1: number;
  variance2: number;
  /** The test statistic. */
  t: number;
  df: number;
  /** P(T ≤ t) when t < 0, P(T ≥ t) otherwise: the probability in the tail the statistic points to. */
  pOneTail: number;
  pTwoTail: number;
  /** The t that cuts the probability in half at the two-tail level `alpha` (0.05). */
  tCriticalTwoTail: number;
  tCriticalOneTail: number;
  /** Only for the pooled test. */
  pooledVariance?: number;
  /** Only for the paired test: the correlation of the two lists. */
  pearson?: number;
}

function finishT(partial: Omit<TTestResult, "pOneTail" | "pTwoTail" | "tCriticalOneTail" | "tCriticalTwoTail">, alpha: number): TTestResult {
  const tail = tCdf(-Math.abs(partial.t), partial.df);
  return { ...partial, pOneTail: tail, pTwoTail: 2 * tail, tCriticalOneTail: -tInverse(alpha, partial.df), tCriticalTwoTail: -tInverse(alpha / 2, partial.df) };
}

/** Two samples, variances not assumed equal (Welch). */
export function tTestUnequalVariance(a: readonly number[], b: readonly number[], alpha = 0.05): TTestResult {
  const [n1, n2] = [a.length, b.length];
  const [m1, m2] = [mean(a), mean(b)];
  const [v1, v2] = [variance(a), variance(b)];
  const se1 = v1 / n1;
  const se2 = v2 / n2;
  const df = (se1 + se2) ** 2 / (se1 ** 2 / (n1 - 1) + se2 ** 2 / (n2 - 1));
  return finishT({ kind: "two-sample-unequal-variance", n1, n2, mean1: m1, mean2: m2, variance1: v1, variance2: v2, t: (m1 - m2) / Math.sqrt(se1 + se2), df }, alpha);
}

/** Two samples, variances assumed equal (pooled). */
export function tTestEqualVariance(a: readonly number[], b: readonly number[], alpha = 0.05): TTestResult {
  const [n1, n2] = [a.length, b.length];
  const [m1, m2] = [mean(a), mean(b)];
  const [v1, v2] = [variance(a), variance(b)];
  const df = n1 + n2 - 2;
  const pooled = ((n1 - 1) * v1 + (n2 - 1) * v2) / df;
  return finishT({ kind: "two-sample-equal-variance", n1, n2, mean1: m1, mean2: m2, variance1: v1, variance2: v2, t: (m1 - m2) / Math.sqrt(pooled * (1 / n1 + 1 / n2)), df, pooledVariance: pooled }, alpha);
}

/** Paired samples: the test of the mean of the differences. */
export function tTestPaired(a: readonly number[], b: readonly number[], alpha = 0.05): TTestResult {
  const n = Math.min(a.length, b.length);
  const x = a.slice(0, n);
  const y = b.slice(0, n);
  const d = x.map((v, i) => v - y[i]);
  const md = mean(d);
  const sd = Math.sqrt(variance(d));
  const [vx, vy] = [variance(x), variance(y)];
  const cov = sum(x.map((v, i) => (v - mean(x)) * (y[i] - mean(y)))) / (n - 1);
  return finishT({ kind: "paired", n1: n, n2: n, mean1: mean(x), mean2: mean(y), variance1: vx, variance2: vy, t: md / (sd / Math.sqrt(n)), df: n - 1, pearson: cov / Math.sqrt(vx * vy) }, alpha);
}

/** One sample against a hypothesised mean. */
export function tTestOneSample(a: readonly number[], hypothesisedMean: number, alpha = 0.05): TTestResult {
  const n = a.length;
  const v = variance(a);
  return finishT({ kind: "one-sample", n1: n, n2: 0, mean1: mean(a), mean2: hypothesisedMean, variance1: v, variance2: 0, t: (mean(a) - hypothesisedMean) / Math.sqrt(v / n), df: n - 1 }, alpha);
}

export interface ZTestResult {
  z: number;
  pOneTail: number;
  pTwoTail: number;
  mean1: number;
  mean2: number;
}
/** Two samples with known variances (the ToolPak's z-Test). */
export function zTestTwoSample(a: readonly number[], b: readonly number[], variance1: number, variance2: number): ZTestResult {
  const z = (mean(a) - mean(b)) / Math.sqrt(variance1 / a.length + variance2 / b.length);
  const tail = normalCdf(-Math.abs(z));
  return { z, pOneTail: tail, pTwoTail: 2 * tail, mean1: mean(a), mean2: mean(b) };
}
/** Excel's Z.TEST(array, x, sigma): the one-tailed probability that the sample mean is as large as it is when the population mean is x. */
export function zTestOneSample(a: readonly number[], hypothesisedMean: number, sigma?: number): number {
  const s = sigma ?? Math.sqrt(variance(a));
  return 1 - normalCdf((mean(a) - hypothesisedMean) / (s / Math.sqrt(a.length)));
}

export interface FTestResult {
  f: number;
  df1: number;
  df2: number;
  /** One-tail: P(F ≤ f) when f < 1, P(F ≥ f) otherwise. The ToolPak's number. */
  pOneTail: number;
  /** Excel's F.TEST: the two-tailed probability that the two variances are not different. */
  pTwoTail: number;
  variance1: number;
  variance2: number;
}
export function fTest(a: readonly number[], b: readonly number[]): FTestResult {
  const [v1, v2] = [variance(a), variance(b)];
  const f = v1 / v2;
  const [df1, df2] = [a.length - 1, b.length - 1];
  const upper = fRightTail(f, df1, df2);
  const lower = fCdf(f, df1, df2);
  return { f, df1, df2, pOneTail: f < 1 ? lower : upper, pTwoTail: Math.min(1, 2 * Math.min(lower, upper)), variance1: v1, variance2: v2 };
}

export interface AnovaGroup {
  name: string;
  count: number;
  sum: number;
  mean: number;
  variance: number;
}
export interface AnovaResult {
  groups: AnovaGroup[];
  ssBetween: number;
  ssWithin: number;
  ssTotal: number;
  dfBetween: number;
  dfWithin: number;
  msBetween: number;
  msWithin: number;
  f: number;
  p: number;
  /** The F that cuts off `alpha` of the right tail. */
  fCritical: number;
  etaSquared: number;
}
/** One-way ANOVA: does the mean differ between groups. */
export function anovaOneWay(groups: { name: string; values: readonly number[] }[], alpha = 0.05): AnovaResult {
  const all = groups.flatMap((g) => g.values);
  const grand = mean(all);
  const k = groups.length;
  const n = all.length;
  const summary = groups.map((g) => ({ name: g.name, count: g.values.length, sum: sum(g.values), mean: mean(g.values), variance: g.values.length > 1 ? variance(g.values) : Number.NaN }));
  const ssBetween = sum(summary.map((g) => g.count * (g.mean - grand) ** 2));
  const ssWithin = sum(groups.map((g) => sum(g.values.map((v) => (v - mean(g.values)) ** 2))));
  const dfBetween = k - 1;
  const dfWithin = n - k;
  const msBetween = ssBetween / dfBetween;
  const msWithin = ssWithin / dfWithin;
  const f = msBetween / msWithin;
  return {
    groups: summary,
    ssBetween,
    ssWithin,
    ssTotal: ssBetween + ssWithin,
    dfBetween,
    dfWithin,
    msBetween,
    msWithin,
    f,
    p: fRightTail(f, dfBetween, dfWithin),
    fCritical: fInverseRight(alpha, dfBetween, dfWithin),
    etaSquared: ssBetween / (ssBetween + ssWithin),
  };
}

function fInverseRight(alpha: number, d1: number, d2: number): number {
  // bisection on the right-tail probability, which falls as f grows
  let lo = 0;
  let hi = 1;
  while (fRightTail(hi, d1, d2) > alpha && hi < 1e9) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (fRightTail(mid, d1, d2) > alpha) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface TwoWayAnovaRow {
  source: string;
  ss: number;
  df: number;
  ms: number;
  f: number | null;
  p: number | null;
}
/**
 * Two-factor ANOVA. `cells[i][j]` holds the replicates of row factor level i and column factor level j. With one value per cell it is the ToolPak's "without replication"
 * (no interaction term); with the same number (> 1) in every cell it is "with replication".
 */
export function anovaTwoWay(cells: readonly (readonly (readonly number[])[])[]): TwoWayAnovaRow[] {
  const rows = cells.length;
  const cols = cells[0].length;
  const r = cells[0][0].length;
  const all = cells.flatMap((row) => row.flatMap((c) => c));
  const grand = mean(all);
  const rowMeans = cells.map((row) => mean(row.flatMap((c) => c)));
  const colMeans = Array.from({ length: cols }, (_, j) => mean(cells.flatMap((row) => row[j])));
  const ssRows = cols * r * sum(rowMeans.map((m) => (m - grand) ** 2));
  const ssCols = rows * r * sum(colMeans.map((m) => (m - grand) ** 2));
  const ssTotal = sum(all.map((v) => (v - grand) ** 2));
  const out: TwoWayAnovaRow[] = [];
  if (r === 1) {
    const ssError = ssTotal - ssRows - ssCols;
    const dfRows = rows - 1;
    const dfCols = cols - 1;
    const dfError = dfRows * dfCols;
    const msError = ssError / dfError;
    out.push({ source: "Rows", ss: ssRows, df: dfRows, ms: ssRows / dfRows, f: ssRows / dfRows / msError, p: fRightTail(ssRows / dfRows / msError, dfRows, dfError) });
    out.push({ source: "Columns", ss: ssCols, df: dfCols, ms: ssCols / dfCols, f: ssCols / dfCols / msError, p: fRightTail(ssCols / dfCols / msError, dfCols, dfError) });
    out.push({ source: "Error", ss: ssError, df: dfError, ms: msError, f: null, p: null });
    out.push({ source: "Total", ss: ssTotal, df: rows * cols - 1, ms: Number.NaN, f: null, p: null });
    return out;
  }
  const cellMeans = cells.map((row) => row.map((c) => mean(c)));
  const ssCells = r * sum(cellMeans.flatMap((row) => row.map((m) => (m - grand) ** 2)));
  const ssInteraction = ssCells - ssRows - ssCols;
  const ssError = ssTotal - ssCells;
  const dfRows = rows - 1;
  const dfCols = cols - 1;
  const dfInteraction = dfRows * dfCols;
  const dfError = rows * cols * (r - 1);
  const msError = ssError / dfError;
  const line = (source: string, ss: number, df: number): TwoWayAnovaRow => ({ source, ss, df, ms: ss / df, f: ss / df / msError, p: fRightTail(ss / df / msError, df, dfError) });
  out.push(line("Sample (rows)", ssRows, dfRows), line("Columns", ssCols, dfCols), line("Interaction", ssInteraction, dfInteraction));
  out.push({ source: "Within", ss: ssError, df: dfError, ms: msError, f: null, p: null });
  out.push({ source: "Total", ss: ssTotal, df: rows * cols * r - 1, ms: Number.NaN, f: null, p: null });
  return out;
}

export interface ChiSquareResult {
  chiSquare: number;
  df: number;
  p: number;
  expected: number[][];
  /** Each cell's contribution (O − E)² / E. */
  contributions: number[][];
  /** Cramér's V (0 to 1): how strong the association is. */
  cramersV?: number;
}
/** Chi-square test of independence of a table of counts. `yates` applies the continuity correction to a 2 × 2 table. */
export function chiSquareIndependence(observed: readonly (readonly number[])[], yates = false): ChiSquareResult {
  const rows = observed.length;
  const cols = observed[0].length;
  const rowSums = observed.map((r) => sum(r));
  const colSums = Array.from({ length: cols }, (_, j) => sum(observed.map((r) => r[j])));
  const total = sum(rowSums);
  const expected = observed.map((_, i) => colSums.map((c) => (rowSums[i] * c) / total));
  const correct = yates && rows === 2 && cols === 2;
  const contributions = observed.map((r, i) => r.map((o, j) => (Math.max(0, Math.abs(o - expected[i][j]) - (correct ? 0.5 : 0)) ** 2) / expected[i][j]));
  const chiSquare = sum(contributions.flatMap((r) => r));
  const df = (rows - 1) * (cols - 1);
  return { chiSquare, df, p: chiSquareRightTail(chiSquare, df), expected, contributions, cramersV: Math.sqrt(chiSquare / (total * Math.min(rows - 1, cols - 1))) };
}

/** Chi-square goodness of fit of observed counts to expected counts. */
export function chiSquareGoodnessOfFit(observed: readonly number[], expected: readonly number[], estimatedParameters = 0): ChiSquareResult {
  const contributions = [observed.map((o, i) => (o - expected[i]) ** 2 / expected[i])];
  const chiSquare = sum(contributions[0]);
  const df = observed.length - 1 - estimatedParameters;
  return { chiSquare, df, p: chiSquareRightTail(chiSquare, df), expected: [[...expected]], contributions };
}
