// The statistics tools of Excel's Analysis ToolPak and KNIME's Statistics nodes, as steps: a table of descriptive statistics, hypothesis tests, a correlation matrix, regression and a
// forecast. Each step turns the table into the report it makes (or, for regression's "predictions", adds the fitted columns to it), so what it says can be joined, charted, saved or
// checked like any other table. The mathematics is in lib/stats/ and is held to scipy and statsmodels there.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { toNumber } from "../../../../formula/values";
import { toMs, msToText } from "../../../../formula/textDate";
import * as d from "../../../../stats/descriptive";
import * as t from "../../../../stats/tests";
import * as np from "../../../../stats/nonparametric";
import { confidenceT, normalCdf, tCdf, tInverse } from "../../../../stats/distributions";
import { logistic, ols, polynomialDesign, ridge, elasticNet, predictLogistic, predictOls } from "../../../../stats/regression";
import { backtestHoldout, decompose, detectSeasonality, fitEts, fitTrendline, forecastSheet } from "../../../../stats/forecast";
import { autoArima, fitArima } from "../../../../stats/arima";
import { stepwiseSelect, type StepwiseCriterion, type StepwiseDirection } from "../../../../stats/stepwise";
import { breuschPagan, whiteTest } from "../../../../stats/heteroscedasticity";
import { GLM_FAMILIES, defaultLink, glm, type GlmFamily, type GlmLink } from "../../../../stats/glm";
import { solveLinearProgram, type ConstraintSense } from "../../../../stats/optimize";
import { dataTable, dataTable2, goalSeek, tornado } from "../../../../stats/whatif";
import { evaluateFormulaColumn } from "../../expressionEngine";

type Params = Record<string, unknown>;
type State = Record<string, never>;

export function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): Transform<Params, State> {
  const tool: Transform<Params, State> = {
    id: def.id,
    name: def.name,
    category: "aggregate",
    priority: 6,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}) as State,
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {} as State), state: {} as State };
    },
  };
  registerTransform(tool);
  return tool;
}

export const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
export const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
export const num = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
export const find = (df: DataFrame, name: string): Column => {
  const c = df.columns.find((x) => x.name === name);
  if (!c) throw new Error(`There is no column "${name}".`);
  return c;
};
/** A column as numbers (null where a cell is empty or not a number). A date column is read as its days. */
export const numbers = (c: Column): (number | null)[] => c.values.map((v) => (typeof v === "boolean" ? null : toNumber(v)));
export const present = (xs: readonly (number | null)[]): number[] => xs.filter((x): x is number => x !== null && Number.isFinite(x));
export const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64" || (c.type !== "datetime" && c.values.some((v) => v !== null) && c.values.filter((v) => v !== null && v !== "").every((v) => toNumber(v) !== null));

export const column = (name: string, type: ColumnType, values: CellValue[]): Column => ({ name, type, values });
export const table = (cols: Column[]): DataFrame => ({ columns: cols, rowCount: cols[0]?.values.length ?? 0 });

const requireColumn = (p: Params, key: string, label: string): string => {
  const name = text(p[key]);
  if (!name) throw new Error(`Pick ${label}.`);
  return name;
};

// ---- Descriptive statistics --------------------------------------------------------------------------------------------------------------------------
const STAT_ROWS = [
  "Count", "Missing", "Mean", "Standard error", "Median", "Mode", "Standard deviation", "Sample variance", "Kurtosis", "Skewness", "Range", "Minimum", "First quartile", "Third quartile", "Maximum", "Sum", "Confidence level",
] as const;

function describeColumn(values: (number | null)[], confidence: number): Record<(typeof STAT_ROWS)[number], number | null> {
  const x = present(values);
  const sorted = d.sortedCopy(x);
  const n = x.length;
  const nan = (v: number): number | null => (Number.isFinite(v) ? v : null);
  const mode = d.modeFirst(x);
  return {
    Count: n,
    Missing: values.length - n,
    Mean: n ? d.mean(x) : null,
    "Standard error": nan(d.standardError(x)),
    Median: n ? d.percentileInc(sorted, 0.5) : null,
    // a mode needs a value that occurs more than once
    Mode: nan(mode),
    "Standard deviation": nan(d.stdev(x)),
    "Sample variance": nan(d.variance(x)),
    Kurtosis: nan(d.kurtosis(x)),
    Skewness: nan(d.skewness(x)),
    Range: n ? sorted[n - 1] - sorted[0] : null,
    Minimum: n ? sorted[0] : null,
    "First quartile": n ? d.percentileInc(sorted, 0.25) : null,
    "Third quartile": n ? d.percentileInc(sorted, 0.75) : null,
    Maximum: n ? sorted[n - 1] : null,
    Sum: n ? d.sum(x) : null,
    "Confidence level": n > 1 ? nan(confidenceT(1 - confidence, d.stdev(x), n)) : null,
  };
}

stateless({
  id: "describe-statistics",
  name: "Descriptive Statistics",
  description: "A table of the usual statistics of some number columns (count, mean, median, mode, spread, skewness, quartiles, confidence level), as Excel's Descriptive Statistics tool gives.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = every number column)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      confidence: { type: "number", label: "Confidence level for the mean", default: 0.95, minimum: 0.5, maximum: 0.999 },
      layout: {
        type: "select",
        label: "Layout",
        enum: ["statistics-down", "columns-down"],
        options: [
          { value: "statistics-down", label: "One row per statistic", hint: "Statistic, then a column for each variable, as Excel's tool" },
          { value: "columns-down", label: "One row per column", hint: "A row for each variable, a column for each statistic" },
        ],
        default: "statistics-down",
      },
    },
  },
  transform(df, p) {
    const chosen = names(p.columns);
    const cols = (chosen.length > 0 ? chosen.map((n) => find(df, n)) : df.columns.filter(isNumeric)).filter((c) => c.type !== "datetime");
    if (cols.length === 0) throw new Error("There are no number columns to describe.");
    const confidence = num(p.confidence, 0.95);
    const stats = cols.map((c) => ({ name: c.name, stats: describeColumn(numbers(c), confidence) }));
    if (text(p.layout) === "columns-down") {
      const out = table([column("column", "string", stats.map((s) => s.name)), ...STAT_ROWS.map((row) => column(row === "Confidence level" ? `Confidence level (${(confidence * 100).toFixed(1)}%)` : row, row === "Count" || row === "Missing" ? "int64" : "float64", stats.map((s) => s.stats[row])))]);
      return { df: out, diagnostics: [`Described ${cols.length} column${cols.length === 1 ? "" : "s"}`] };
    }
    const out = table([
      column("statistic", "string", STAT_ROWS.map((row) => (row === "Confidence level" ? `Confidence level (${(confidence * 100).toFixed(1)}%)` : row))),
      ...stats.map((s) => column(s.name, "float64", STAT_ROWS.map((row) => s.stats[row]))),
    ]);
    return { df: out, diagnostics: [`Described ${cols.length} column${cols.length === 1 ? "" : "s"}`] };
  },
});

// ---- Correlation ---------------------------------------------------------------------------------------------------------------------------------------
function ranksOf(x: number[]): number[] {
  return np.ranks(x).ranks;
}
function kendallTau(x: number[], y: number[]): { tau: number; p: number } {
  const n = x.length;
  let concordant = 0;
  let discordant = 0;
  let tiesX = 0;
  let tiesY = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = Math.sign(x[i] - x[j]);
    const b = Math.sign(y[i] - y[j]);
    if (a === 0 && b === 0) continue;
    if (a === 0) tiesX++;
    else if (b === 0) tiesY++;
    else if (a === b) concordant++;
    else discordant++;
  }
  const tau = (concordant - discordant) / Math.sqrt((concordant + discordant + tiesX) * (concordant + discordant + tiesY));
  const variance = (2 * (2 * n + 5)) / (9 * n * (n - 1));
  return { tau, p: 2 * normalCdf(-Math.abs(tau) / Math.sqrt(variance)) };
}

stateless({
  id: "correlation-matrix",
  name: "Correlation Matrix",
  description: "How strongly each pair of number columns moves together: Pearson, Spearman (ranks) or Kendall, as a matrix or as a list of pairs with p-values.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = every number column)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      method: { type: "select", label: "Method", enum: ["pearson", "spearman", "kendall"], default: "pearson", options: [{ value: "pearson", label: "Pearson", hint: "Straight-line relationship" }, { value: "spearman", label: "Spearman", hint: "Any steadily rising or falling relationship, by ranks" }, { value: "kendall", label: "Kendall", hint: "Agreement of orderings (tau-b)" }] },
      layout: { type: "select", label: "Layout", enum: ["matrix", "pairs"], default: "matrix", options: [{ value: "matrix", label: "A matrix" }, { value: "pairs", label: "A list of pairs, with p-values" }] },
    },
  },
  transform(df, p) {
    const chosen = names(p.columns);
    const cols = (chosen.length > 0 ? chosen.map((n) => find(df, n)) : df.columns.filter(isNumeric)).filter((c) => c.type !== "datetime");
    if (cols.length < 2) throw new Error("A correlation needs at least two number columns.");
    const method = text(p.method, "pearson");
    const data = cols.map(numbers);
    const pair = (a: number, b: number): { r: number; p: number; n: number } => {
      const both = d.pairsOf(data[a], data[b]);
      const n = both.x.length;
      if (n < 3) return { r: Number.NaN, p: Number.NaN, n };
      if (method === "kendall") {
        const k = kendallTau(both.x, both.y);
        return { r: k.tau, p: k.p, n };
      }
      const pairs = method === "spearman" ? { x: ranksOf(both.x), y: ranksOf(both.y) } : both;
      const r = d.pearson(pairs);
      const tStat = r * Math.sqrt((n - 2) / Math.max(1e-300, 1 - r * r));
      return { r, p: Math.abs(r) === 1 ? 0 : 2 * tCdf(-Math.abs(tStat), n - 2), n };
    };
    if (text(p.layout, "matrix") === "pairs") {
      const rows: { a: string; b: string; r: number; p: number; n: number }[] = [];
      for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) rows.push({ a: cols[i].name, b: cols[j].name, ...pair(i, j) });
      return { df: table([column("column_a", "string", rows.map((r) => r.a)), column("column_b", "string", rows.map((r) => r.b)), column("correlation", "float64", rows.map((r) => (Number.isFinite(r.r) ? r.r : null))), column("p_value", "float64", rows.map((r) => (Number.isFinite(r.p) ? r.p : null))), column("rows_used", "int64", rows.map((r) => r.n))]), diagnostics: [`${rows.length} pair${rows.length === 1 ? "" : "s"}, ${method}`] };
    }
    const grid = cols.map((_, i) => cols.map((__, j) => (i === j ? 1 : pair(Math.min(i, j), Math.max(i, j)).r)));
    return { df: table([column("column", "string", cols.map((c) => c.name)), ...cols.map((c, j) => column(c.name, "float64", grid.map((row) => (Number.isFinite(row[j]) ? row[j] : null))))]), diagnostics: [`${method} correlation of ${cols.length} columns`] };
  },
});

// ---- Hypothesis tests ------------------------------------------------------------------------------------------------------------------------------------
const TESTS = [
  { value: "t-test-welch", label: "t-test, two groups (unequal variances)", hint: "Compare two means; the safe default" },
  { value: "t-test-pooled", label: "t-test, two groups (equal variances)", hint: "Compare two means that have the same spread" },
  { value: "t-test-paired", label: "t-test, paired", hint: "The same subjects measured twice (two columns)" },
  { value: "t-test-one-sample", label: "t-test, one sample", hint: "Is the mean different from a value?" },
  { value: "z-test", label: "z-test, two groups", hint: "Compare two means when the variances are known" },
  { value: "f-test", label: "F-test of two variances", hint: "Is one group more spread out than the other?" },
  { value: "anova-one-way", label: "ANOVA, one factor", hint: "Compare the means of two or more groups" },
  { value: "anova-two-way", label: "ANOVA, two factors", hint: "Two things that may change the mean: the first column, and a second one. Every combination needs the same number of rows" },
  { value: "chi-square-independence", label: "Chi-square, independence", hint: "Are two categories related?" },
  { value: "chi-square-goodness-of-fit", label: "Chi-square, goodness of fit", hint: "Do observed counts fit expected counts? (two columns)" },
  { value: "mann-whitney", label: "Mann–Whitney U", hint: "Compare two groups without assuming a normal curve" },
  { value: "wilcoxon", label: "Wilcoxon signed-rank", hint: "Paired values, or one column against 0, without assuming a normal curve" },
  { value: "kruskal-wallis", label: "Kruskal–Wallis", hint: "Compare two or more groups without assuming a normal curve" },
  { value: "ks-two-sample", label: "Kolmogorov–Smirnov, two groups", hint: "Do two groups have the same distribution?" },
  { value: "shapiro-wilk", label: "Shapiro–Wilk", hint: "Is the column normally distributed?" },
  { value: "fisher-exact", label: "Fisher's exact test", hint: "Two yes/no columns (a 2 × 2 table)" },
  { value: "mcnemar", label: "McNemar test", hint: "The same yes/no result measured twice (two columns)" },
  { value: "proportion-z-test", label: "Proportion z-test", hint: "A share against a value, or the shares of two groups" },
];

interface Row {
  measure: string;
  value: number | null;
  reading?: string;
}

const significance = (p: number, alpha: number): string => (!Number.isFinite(p) ? "" : p < alpha ? `Significant at ${alpha}: unlikely to be chance` : `Not significant at ${alpha}`);

/** The values of a column split by another column's values, in the order the groups first appear. */
function split(df: DataFrame, valueName: string, groupName: string): { name: string; values: number[] }[] {
  const v = numbers(find(df, valueName));
  const g = find(df, groupName).values;
  const groups = new Map<string, number[]>();
  for (let i = 0; i < df.rowCount; i++) {
    if (v[i] === null || g[i] === null || g[i] === "") continue;
    const key = String(g[i]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(v[i]!);
  }
  // alphabetical, so "the first group" does not depend on which row comes first (Express, then Standard, as R and pandas order them)
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: "base" })).map(([name, values]) => ({ name, values }));
}

/** Two samples from a "compare … by group" or a "compare two columns" setting. */
function twoSamples(df: DataFrame, p: Params, paired = false): { a: number[]; b: number[]; aName: string; bName: string } {
  const value = requireColumn(p, "valueColumn", "the column to compare");
  const group = text(p.groupColumn);
  const second = text(p.secondColumn);
  if (second) {
    const x = numbers(find(df, value));
    const y = numbers(find(df, second));
    if (paired) {
      const both = d.pairsOf(x, y);
      return { a: both.y, b: both.x, aName: value, bName: second };
    }
    return { a: present(x), b: present(y), aName: value, bName: second };
  }
  if (!group) throw new Error("Pick the column that tells the two groups apart, or a second column to compare with.");
  const groups = split(df, value, group);
  if (groups.length !== 2) throw new Error(`This test compares two groups, and "${group}" has ${groups.length}.`);
  return { a: groups[0].values, b: groups[1].values, aName: groups[0].name, bName: groups[1].name };
}

function categories(df: DataFrame, a: string, b: string): { rowsKeys: string[]; colsKeys: string[]; counts: number[][] } {
  const x = find(df, a).values;
  const y = find(df, b).values;
  const rowsKeys: string[] = [];
  const colsKeys: string[] = [];
  const cells = new Map<string, number>();
  for (let i = 0; i < df.rowCount; i++) {
    if (x[i] === null || y[i] === null || x[i] === "" || y[i] === "") continue;
    const r = String(x[i]);
    const c = String(y[i]);
    if (!rowsKeys.includes(r)) rowsKeys.push(r);
    if (!colsKeys.includes(c)) colsKeys.push(c);
    cells.set(`${r}\u0001${c}`, (cells.get(`${r}\u0001${c}`) ?? 0) + 1);
  }
  rowsKeys.sort();
  colsKeys.sort();
  return { rowsKeys, colsKeys, counts: rowsKeys.map((r) => colsKeys.map((c) => cells.get(`${r}\u0001${c}`) ?? 0)) };
}

function runTest(df: DataFrame, p: Params): Row[] {
  const test = text(p.test, "t-test-welch");
  const alpha = num(p.alpha, 0.05);
  const rows: Row[] = [];
  const add = (measure: string, value: number | null, reading?: string): void => void rows.push({ measure, value: value !== null && Number.isFinite(value) ? value : null, reading });
  const tReport = (r: t.TTestResult, aName: string, bName: string): void => {
    add(`Mean of ${aName}`, r.mean1);
    if (r.kind !== "one-sample") add(`Mean of ${bName}`, r.mean2);
    else add("Hypothesised mean", r.mean2);
    add(`Variance of ${aName}`, r.variance1);
    if (r.kind !== "one-sample") add(`Variance of ${bName}`, r.variance2);
    add("Observations", r.n1);
    if (r.pooledVariance !== undefined) add("Pooled variance", r.pooledVariance);
    if (r.pearson !== undefined) add("Pearson correlation", r.pearson);
    add("t statistic", r.t);
    add("Degrees of freedom", r.df);
    add("P (one-tail)", r.pOneTail);
    add("t critical (one-tail)", r.tCriticalOneTail);
    add("P (two-tail)", r.pTwoTail, significance(r.pTwoTail, alpha));
    add("t critical (two-tail)", r.tCriticalTwoTail);
  };
  switch (test) {
    case "t-test-welch":
    case "t-test-pooled":
    case "t-test-paired": {
      const s = twoSamples(df, p, test === "t-test-paired");
      if (s.a.length < 2 || s.b.length < 2) throw new Error("Each group needs at least 2 values.");
      tReport(test === "t-test-welch" ? t.tTestUnequalVariance(s.a, s.b, alpha) : test === "t-test-pooled" ? t.tTestEqualVariance(s.a, s.b, alpha) : t.tTestPaired(s.a, s.b, alpha), s.aName, s.bName);
      break;
    }
    case "t-test-one-sample": {
      const x = present(numbers(find(df, requireColumn(p, "valueColumn", "the column to test"))));
      if (x.length < 2) throw new Error("The column needs at least 2 values.");
      tReport(t.tTestOneSample(x, num(p.hypothesizedValue, 0), alpha), text(p.valueColumn), "");
      break;
    }
    case "z-test": {
      const s = twoSamples(df, p);
      const v1 = num(p.variance1, d.variance(s.a));
      const v2 = num(p.variance2, d.variance(s.b));
      const r = t.zTestTwoSample(s.a, s.b, v1, v2);
      add(`Mean of ${s.aName}`, r.mean1);
      add(`Mean of ${s.bName}`, r.mean2);
      add(`Variance of ${s.aName} (known)`, v1);
      add(`Variance of ${s.bName} (known)`, v2);
      add("Observations (first)", s.a.length);
      add("Observations (second)", s.b.length);
      add("z", r.z);
      add("P (one-tail)", r.pOneTail);
      add("P (two-tail)", r.pTwoTail, significance(r.pTwoTail, alpha));
      break;
    }
    case "f-test": {
      const s = twoSamples(df, p);
      const r = t.fTest(s.a, s.b);
      add(`Variance of ${s.aName}`, r.variance1);
      add(`Variance of ${s.bName}`, r.variance2);
      add("F", r.f);
      add("Degrees of freedom (first)", r.df1);
      add("Degrees of freedom (second)", r.df2);
      add("P (one-tail)", r.pOneTail);
      add("P (two-tail)", r.pTwoTail, significance(r.pTwoTail, alpha));
      break;
    }
    case "anova-one-way": {
      const groups = split(df, requireColumn(p, "valueColumn", "the column to compare"), requireColumn(p, "groupColumn", "the column that tells the groups apart")).filter((g) => g.values.length > 0);
      if (groups.length < 2) throw new Error("ANOVA needs at least two groups.");
      const r = t.anovaOneWay(groups, alpha);
      for (const g of r.groups) add(`${g.name}: count, sum, mean`, g.count, `sum ${g.sum}, mean ${g.mean}`);
      add("Sum of squares between groups", r.ssBetween);
      add("Sum of squares within groups", r.ssWithin);
      add("Degrees of freedom between", r.dfBetween);
      add("Degrees of freedom within", r.dfWithin);
      add("Mean square between", r.msBetween);
      add("Mean square within", r.msWithin);
      add("F", r.f);
      add("P-value", r.p, significance(r.p, alpha));
      add("F critical", r.fCritical);
      add("Eta squared (share of the variation the groups explain)", r.etaSquared);
      break;
    }
    case "anova-two-way": {
      const value = requireColumn(p, "valueColumn", "the column to compare");
      const first = requireColumn(p, "groupColumn", "the first factor (a column)");
      const second = requireColumn(p, "secondColumn", "the second factor (a column)");
      const v = numbers(find(df, value));
      const a = find(df, first).values;
      const b = find(df, second).values;
      const cells = new Map<string, number[]>();
      const aKeys: string[] = [];
      const bKeys: string[] = [];
      for (let i = 0; i < df.rowCount; i++) {
        if (v[i] === null || a[i] === null || b[i] === null || a[i] === "" || b[i] === "") continue;
        const ka = String(a[i]);
        const kb = String(b[i]);
        if (!aKeys.includes(ka)) aKeys.push(ka);
        if (!bKeys.includes(kb)) bKeys.push(kb);
        const key = `${ka}\u0001${kb}`;
        cells.set(key, [...(cells.get(key) ?? []), v[i] as number]);
      }
      const grid = aKeys.map((ka) => bKeys.map((kb) => cells.get(`${ka}\u0001${kb}`) ?? []));
      const size = grid[0]?.[0]?.length ?? 0;
      if (aKeys.length < 2 || bKeys.length < 2 || size === 0 || grid.some((row) => row.some((c) => c.length !== size))) throw new Error("A two-factor ANOVA needs every combination of the two factors to have the same number of rows (and at least one).");
      for (const r of t.anovaTwoWay(grid)) {
        add(`${r.source}: sum of squares`, r.ss);
        add(`${r.source}: degrees of freedom`, r.df);
        if (r.f !== null) add(`${r.source}: F`, r.f);
        if (r.p !== null) add(`${r.source}: P-value`, r.p, significance(r.p, alpha));
      }
      break;
    }
    case "chi-square-independence": {
      const c = categories(df, requireColumn(p, "valueColumn", "the first category column"), requireColumn(p, "secondColumn", "the second category column"));
      if (c.rowsKeys.length < 2 || c.colsKeys.length < 2) throw new Error("Each category column needs at least two different values.");
      const r = t.chiSquareIndependence(c.counts, c.rowsKeys.length === 2 && c.colsKeys.length === 2 && p.yates === true);
      add("Chi-square", r.chiSquare);
      add("Degrees of freedom", r.df);
      add("P-value", r.p, significance(r.p, alpha));
      add("Cramér's V (strength of the relationship, 0 to 1)", r.cramersV ?? null);
      add("Cells with an expected count under 5", r.expected.flat().filter((e) => e < 5).length);
      break;
    }
    case "chi-square-goodness-of-fit": {
      const o = numbers(find(df, requireColumn(p, "valueColumn", "the column of observed counts")));
      const e = numbers(find(df, requireColumn(p, "secondColumn", "the column of expected counts")));
      const both = d.pairsOf(o, e);
      if (both.x.length < 2) throw new Error("There need to be at least two rows of counts.");
      const r = t.chiSquareGoodnessOfFit(both.y, both.x);
      add("Chi-square", r.chiSquare);
      add("Degrees of freedom", r.df);
      add("P-value", r.p, significance(r.p, alpha));
      break;
    }
    case "mann-whitney": {
      const s = twoSamples(df, p);
      const r = np.mannWhitney(s.a, s.b);
      add("U (first group)", r.u1);
      add("U (second group)", r.u2);
      if (r.z !== undefined) add("z", r.z);
      add("P-value (two-tailed)", r.p, `${r.method === "exact" ? "Exact" : "Normal approximation"}. ${significance(r.p, alpha)}`);
      break;
    }
    case "wilcoxon": {
      const value = requireColumn(p, "valueColumn", "the column to test");
      const second = text(p.secondColumn);
      const x = numbers(find(df, value));
      const diffs = second ? (() => { const both = d.pairsOf(x, numbers(find(df, second))); return both.y.map((v, i) => v - both.x[i]); })() : present(x).map((v) => v - num(p.hypothesizedValue, 0));
      const r = np.wilcoxonSignedRank(diffs);
      add("Pairs used (zero differences dropped)", r.n);
      add("W+ (sum of positive ranks)", r.wPlus);
      add("W− (sum of negative ranks)", r.wMinus);
      if (r.z !== undefined) add("z", r.z);
      add("P-value (two-tailed)", r.p, `${r.method === "exact" ? "Exact" : "Normal approximation"}. ${significance(r.p, alpha)}`);
      break;
    }
    case "kruskal-wallis": {
      const groups = split(df, requireColumn(p, "valueColumn", "the column to compare"), requireColumn(p, "groupColumn", "the column that tells the groups apart")).filter((g) => g.values.length > 0);
      if (groups.length < 2) throw new Error("Kruskal–Wallis needs at least two groups.");
      const r = np.kruskalWallis(groups.map((g) => g.values));
      add("H", r.h);
      add("Degrees of freedom", r.df);
      add("P-value", r.p, significance(r.p, alpha));
      break;
    }
    case "ks-two-sample": {
      const s = twoSamples(df, p);
      const r = np.ksTwoSample(s.a, s.b);
      add("D (largest gap between the two distributions)", r.d);
      add("P-value", r.p, `${r.method === "exact" ? "Exact" : "Asymptotic"}. ${significance(r.p, alpha)}`);
      break;
    }
    case "shapiro-wilk": {
      const x = present(numbers(find(df, requireColumn(p, "valueColumn", "the column to test"))));
      const r = np.shapiroWilk(x);
      add("W", r.w);
      add("Values", x.length);
      add("P-value", r.p, r.p < alpha ? `Not normal at ${alpha}` : `No evidence against a normal distribution at ${alpha}`);
      break;
    }
    case "fisher-exact": {
      const c = categories(df, requireColumn(p, "valueColumn", "the first yes/no column"), requireColumn(p, "secondColumn", "the second yes/no column"));
      if (c.rowsKeys.length !== 2 || c.colsKeys.length !== 2) throw new Error("Fisher's exact test needs two columns with two values each.");
      const r = np.fisherExact([[c.counts[0][0], c.counts[0][1]], [c.counts[1][0], c.counts[1][1]]]);
      add("Odds ratio", r.oddsRatio);
      add("P-value (two-tailed)", r.p, significance(r.p, alpha));
      add("P-value (first group lower)", r.pLess);
      add("P-value (first group higher)", r.pGreater);
      break;
    }
    case "mcnemar": {
      const c = categories(df, requireColumn(p, "valueColumn", "the first yes/no column"), requireColumn(p, "secondColumn", "the second yes/no column"));
      if (c.rowsKeys.length !== 2 || c.colsKeys.length !== 2) throw new Error("McNemar's test needs two columns with two values each.");
      const r = np.mcnemar(c.counts[0][1], c.counts[1][0], p.exact === true);
      add("Pairs that changed one way", c.counts[0][1]);
      add("Pairs that changed the other way", c.counts[1][0]);
      add("Statistic", r.statistic);
      add("P-value", r.p, significance(r.p, alpha));
      break;
    }
    case "proportion-z-test": {
      const success = text(p.successValue);
      const value = requireColumn(p, "valueColumn", "the yes/no column");
      const group = text(p.groupColumn);
      const isSuccess = (v: CellValue): boolean => (success ? String(v) === success : v === true || v === 1 || /^(yes|true|y|1)$/i.test(String(v)));
      if (group) {
        const g = find(df, group).values;
        const v = find(df, value).values;
        const keys = [...new Set(g.filter((x) => x !== null && x !== "").map(String))];
        if (keys.length !== 2) throw new Error(`The two-group test needs two groups, and "${group}" has ${keys.length}.`);
        const counts = keys.map((k) => { let n = 0; let s = 0; for (let i = 0; i < df.rowCount; i++) if (String(g[i]) === k && v[i] !== null && v[i] !== "") { n++; if (isSuccess(v[i])) s++; } return { n, s }; });
        const r = np.proportionZTest(counts[0].s, counts[0].n, undefined, counts[1].s, counts[1].n);
        add(`Share of ${keys[0]}`, r.estimate);
        add(`Share of ${keys[1]}`, counts[1].s / counts[1].n);
        add("Difference", r.difference);
        add("z", r.z);
        add("P-value (two-tailed)", r.p, significance(r.p, alpha));
      } else {
        const v = find(df, value).values.filter((x) => x !== null && x !== "");
        const s = v.filter(isSuccess).length;
        const r = np.proportionZTest(s, v.length, num(p.hypothesizedValue, 0.5));
        const w = np.wilsonInterval(s, v.length, 1 - alpha);
        add("Share", r.estimate);
        add("Wilson interval, lower", w[0]);
        add("Wilson interval, upper", w[1]);
        add("z", r.z);
        add("P-value (two-tailed)", r.p, significance(r.p, alpha));
      }
      break;
    }
    default:
      throw new Error(`Unknown test "${test}".`);
  }
  return rows;
}

stateless({
  id: "statistical-test",
  name: "Statistical Test",
  description: "Run a hypothesis test (t-test, ANOVA, chi-square, Mann–Whitney, Shapiro–Wilk …) on columns of the table and get the report of its numbers: statistic, degrees of freedom, p-value, and a plain reading.",
  paramsSchema: {
    properties: {
      test: { type: "select", label: "Test", enum: TESTS.map((x) => x.value), options: TESTS, default: "t-test-welch" },
      valueColumn: { type: "columns", label: "Column to test", columnRole: "input", minColumns: 1, maxColumns: 1, required: true },
      groupColumn: { type: "columns", label: "Groups are told apart by (a column)", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "test", in: ["t-test-welch", "t-test-pooled", "z-test", "f-test", "anova-one-way", "anova-two-way", "mann-whitney", "kruskal-wallis", "ks-two-sample", "proportion-z-test"] } },
      secondColumn: { type: "columns", label: "Second column", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "test", in: ["t-test-welch", "t-test-pooled", "t-test-paired", "z-test", "f-test", "anova-two-way", "chi-square-independence", "chi-square-goodness-of-fit", "mann-whitney", "wilcoxon", "ks-two-sample", "fisher-exact", "mcnemar"] } },
      hypothesizedValue: { type: "number", label: "Value to compare with", default: 0, visibleWhen: { field: "test", in: ["t-test-one-sample", "wilcoxon", "proportion-z-test"] } },
      successValue: { type: "string", label: "The value that counts as a success", default: "", visibleWhen: { field: "test", in: ["proportion-z-test"] } },
      variance1: { type: "number", label: "Known variance of the first group (empty: the sample's)", advanced: true, visibleWhen: { field: "test", in: ["z-test"] } },
      variance2: { type: "number", label: "Known variance of the second group (empty: the sample's)", advanced: true, visibleWhen: { field: "test", in: ["z-test"] } },
      alpha: { type: "number", label: "Significance level (alpha)", default: 0.05, minimum: 0.0001, maximum: 0.5 },
      yates: { type: "boolean", label: "Continuity correction for a 2 × 2 table", default: false, advanced: true, visibleWhen: { field: "test", in: ["chi-square-independence"] } },
      exact: { type: "boolean", label: "Exact test", default: false, advanced: true, visibleWhen: { field: "test", in: ["mcnemar"] } },
    },
    required: ["test", "valueColumn"],
  },
  validateParams: (p) => (!text(p.valueColumn) ? "Pick the column to test." : null),
  transform(df, p) {
    const rows = runTest(df, p);
    return { df: table([column("measure", "string", rows.map((r) => r.measure)), column("value", "float64", rows.map((r) => r.value)), column("reading", "string", rows.map((r) => r.reading ?? null))]), diagnostics: [`${TESTS.find((x) => x.value === text(p.test))?.label ?? text(p.test)}: ${rows.length} measures`] };
  },
});

// ---- Regression ------------------------------------------------------------------------------------------------------------------------------------------
stateless({
  id: "regression-analysis",
  name: "Regression",
  description: "Fit a line (or curve) to a number column from other columns, as Excel's Regression tool does: a summary with the ANOVA, a table of coefficients with p-values and intervals, or the table with the fitted values and residuals added. Linear, polynomial, ridge, lasso and logistic.",
  paramsSchema: {
    properties: {
      targetColumn: { type: "columns", label: "Column to predict (Y)", columnRole: "target", minColumns: 1, maxColumns: 1, required: true },
      featureColumns: { type: "multiselect", label: "Columns that predict it (X)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"], required: true },
      model: {
        type: "select",
        label: "Model",
        enum: ["linear", "polynomial", "ridge", "lasso", "logistic", "glm"],
        default: "linear",
        options: [{ value: "linear", label: "Linear (least squares)" }, { value: "polynomial", label: "Polynomial (one X)", hint: "A curve: X, X², X³ …" }, { value: "ridge", label: "Ridge", hint: "Least squares with the coefficients pulled toward 0" }, { value: "lasso", label: "Lasso", hint: "Like ridge, and sets useless predictors to exactly 0" }, { value: "logistic", label: "Logistic (a 0/1 outcome)", hint: "The chance of 1, with odds ratios" }, { value: "glm", label: "Generalized linear model", hint: "Counts (Poisson), shares (binomial), skewed positive numbers (gamma) … with a link to a straight line" }],
      },
      degree: { type: "number", label: "Degree", default: 2, minimum: 2, maximum: 6, visibleWhen: { field: "model", in: ["polynomial"] } },
      penalty: { type: "number", label: "Penalty (lambda)", default: 0.1, minimum: 0, visibleWhen: { field: "model", in: ["ridge", "lasso"] } },
      family: { type: "select", label: "Distribution of the outcome", enum: GLM_FAMILIES.map((f) => f.value), default: "poisson", options: GLM_FAMILIES.map((f) => ({ value: f.value, label: f.label, hint: f.description })), visibleWhen: { field: "model", in: ["glm"] } },
      link: { type: "select", label: "Link", enum: ["default", "identity", "log", "logit", "inverse", "sqrt", "probit"], default: "default", options: [{ value: "default", label: "The usual one for the distribution" }, { value: "identity", label: "Identity", hint: "The mean is the straight line itself" }, { value: "log", label: "Log", hint: "Effects multiply: rate ratios" }, { value: "logit", label: "Logit", hint: "Odds ratios" }, { value: "inverse", label: "Inverse", hint: "The canonical link of the gamma" }, { value: "sqrt", label: "Square root" }, { value: "probit", label: "Probit" }], visibleWhen: { field: "model", in: ["glm"] } },
      exposureColumn: { type: "columns", label: "Exposure (counts become rates per unit of it)", description: "The log of this column is added to the line without a coefficient: person-years, days, population.", columnRole: "input", minColumns: 0, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], visibleWhen: { field: "model", in: ["glm"] } },
      weightsColumn: { type: "columns", label: "Weight of each row (how many observations it stands for)", columnRole: "input", minColumns: 0, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], visibleWhen: { field: "model", in: ["glm"] }, advanced: true },
      selection: {
        type: "select",
        label: "Choose the predictors by a search",
        enum: ["none", "forward", "backward", "both"],
        default: "none",
        options: [{ value: "none", label: "No, use every column picked" }, { value: "forward", label: "Forward", hint: "Start with none and add the column that helps most, while one helps" }, { value: "backward", label: "Backward", hint: "Start with all and drop the column that helps least, while one can go" }, { value: "both", label: "Both ways (stepwise)", hint: "Forward, looking back after each step" }],
        visibleWhen: { field: "model", in: ["linear"] },
      },
      selectionCriterion: {
        type: "select",
        label: "Judge each step by",
        enum: ["aic", "bic", "p-value"],
        default: "aic",
        options: [{ value: "aic", label: "AIC", hint: "Smaller is better" }, { value: "bic", label: "BIC", hint: "Like AIC, with a stronger penalty for more columns" }, { value: "p-value", label: "p-value", hint: "Enter at 0.05 or below, leave above 0.10" }],
        visibleWhen: { field: "selection", in: ["forward", "backward", "both"] },
      },
      output: { type: "select", label: "Result", enum: ["summary", "coefficients", "predictions", "steps", "diagnostics"], default: "coefficients", options: [{ value: "summary", label: "Summary", hint: "R², standard error, the ANOVA table" }, { value: "coefficients", label: "Coefficients", hint: "Each term with its standard error, t, p and interval" }, { value: "predictions", label: "The table with predictions", hint: "Adds the fitted value and the residual to every row" }, { value: "steps", label: "The steps of the search", hint: "Which column entered or left at each step, and the score" }, { value: "diagnostics", label: "Spread of the residuals", hint: "Breusch–Pagan and White tests of whether the errors change with the columns" }] },
      confidence: { type: "number", label: "Confidence level", default: 0.95, minimum: 0.5, maximum: 0.999, advanced: true },
    },
    required: ["targetColumn", "featureColumns"],
  },
  validateParams: (p) => (!text(p.targetColumn) ? "Pick the column to predict." : names(p.featureColumns).length === 0 ? "Pick at least one column that predicts it." : null),
  transform(df, p) {
    const target = requireColumn(p, "targetColumn", "the column to predict");
    const features = names(p.featureColumns);
    const model = text(p.model, "linear");
    const yAll = numbers(find(df, target));
    const xAll = features.map((f) => numbers(find(df, f)));
    const usable = Array.from({ length: df.rowCount }, (_, i) => yAll[i] !== null && xAll.every((x) => x[i] !== null));
    const idx = usable.flatMap((u, i) => (u ? [i] : []));
    const y = idx.map((i) => yAll[i] as number);
    let x = idx.map((i) => xAll.map((col) => col[i] as number));
    let termNames = features;
    if (model === "polynomial") {
      if (features.length !== 1) throw new Error("A polynomial fit takes one X column.");
      const degree = Math.min(6, Math.max(2, Math.trunc(num(p.degree, 2))));
      x = polynomialDesign(x.map((r) => r[0]), degree);
      termNames = Array.from({ length: degree }, (_, k) => (k === 0 ? features[0] : `${features[0]}^${k + 1}`));
    }
    const output = text(p.output, "coefficients");
    const confidence = num(p.confidence, 0.95);
    if (model === "glm") {
      const family = text(p.family, "poisson") as GlmFamily;
      if (!GLM_FAMILIES.some((g) => g.value === family)) throw new Error(`Unknown distribution "${family}".`);
      const chosenLink = text(p.link, "default");
      const link = (chosenLink === "default" || chosenLink === "" ? defaultLink(family) : chosenLink) as GlmLink;
      const exposure = text(p.exposureColumn) ? numbers(find(df, text(p.exposureColumn))) : null;
      const weights = text(p.weightsColumn) ? numbers(find(df, text(p.weightsColumn))) : null;
      const usableG = usable.map((u, i) => u && (!exposure || (exposure[i] !== null && (exposure[i] as number) > 0)) && (!weights || (weights[i] !== null && (weights[i] as number) > 0)));
      const rows = usableG.flatMap((u, i) => (u ? [i] : []));
      const fit = glm(rows.map((i) => xAll.map((col) => col[i] as number)), rows.map((i) => yAll[i] as number), {
        family,
        link,
        names: termNames,
        offset: exposure ? rows.map((i) => Math.log(exposure[i] as number)) : undefined,
        weights: weights ? rows.map((i) => weights[i] as number) : undefined,
        confidence: num(p.confidence, 0.95),
      });
      const label = GLM_FAMILIES.find((g) => g.value === family)!.label;
      if (output === "predictions") {
        return { df: addColumns(df, usableG, [["predicted", fit.fitted], ["linear_predictor", fit.linearPredictor], ["deviance_residual", fit.devianceResiduals], ["pearson_residual", fit.pearsonResiduals]]), diagnostics: [`${label} regression (${link} link), predictions added`] };
      }
      if (output === "summary") {
        const rowsOf: [string, number][] = [["Observations", fit.n], ["Null deviance", fit.nullDeviance], ["Null deviance: degrees of freedom", fit.dfNull], ["Residual deviance", fit.deviance], ["Residual deviance: degrees of freedom", fit.dfResidual], ["Dispersion", fit.dispersion], ["Deviance explained (pseudo R²)", fit.pseudoR2], ["P of the model against the mean alone", fit.modelP], ["Iterations", fit.iterations]];
        if (fit.aic !== null) rowsOf.push(["AIC", fit.aic]);
        return { df: summaryTable(rowsOf), diagnostics: [`${label} regression (${link} link): deviance ${fit.deviance.toFixed(3)} on ${fit.dfResidual} degrees of freedom`] };
      }
      const pct = `${Math.round(num(p.confidence, 0.95) * 1000) / 10}%`;
      const ratio = link === "log" || link === "logit";
      return {
        df: table([column("term", "string", fit.names), column("coefficient", "float64", fit.coefficients), column("standard_error", "float64", fit.standardErrors), column(fit.statisticKind, "float64", fit.statistics), column("p_value", "float64", fit.pValues), column(`lower_${pct}`, "float64", fit.ciLow), column(`upper_${pct}`, "float64", fit.ciHigh), ...(ratio ? [column(link === "logit" ? "odds_ratio" : "rate_ratio", "float64", fit.coefficients.map((c) => Math.exp(c)))] : [])]),
        diagnostics: [`${label} regression (${link} link) of ${target} on ${features.join(", ")}: residual deviance ${fit.deviance.toFixed(3)}${fit.aic !== null ? `, AIC ${fit.aic.toFixed(2)}` : ", dispersion " + fit.dispersion.toFixed(3)}`],
      };
    }
    if (model === "logistic") {
      if (y.some((v) => v !== 0 && v !== 1)) throw new Error(`Logistic regression needs "${target}" to be 0 or 1.`);
      const fit = logistic(x, y, { names: termNames });
      if (output === "predictions") return { df: addColumns(df, usable, [["predicted_probability", predictLogistic(fit, x)]]), diagnostics: ["Logistic regression, predictions added"] };
      if (output === "summary") {
        return { df: summaryTable([["Observations", fit.n], ["Log-likelihood", fit.logLikelihood], ["Null log-likelihood", fit.nullLogLikelihood], ["McFadden pseudo R²", fit.pseudoR2], ["AIC", fit.aic], ["Iterations", fit.iterations]]), diagnostics: ["Logistic regression summary"] };
      }
      return { df: table([column("term", "string", fit.names), column("coefficient", "float64", fit.coefficients), column("standard_error", "float64", fit.standardErrors), column("z", "float64", fit.zStats), column("p_value", "float64", fit.pValues), column("odds_ratio", "float64", fit.oddsRatios), column("odds_ratio_low", "float64", fit.oddsRatioLow), column("odds_ratio_high", "float64", fit.oddsRatioHigh)]), diagnostics: ["Logistic regression coefficients"] };
    }
    if (model === "ridge" || model === "lasso") {
      const lambda = num(p.penalty, 0.1);
      const fit = model === "ridge" ? ridge(x, y, lambda) : elasticNet(x, y, lambda, 1);
      const coefficients = [fit.intercept, ...fit.coefficients];
      const predicted = x.map((r) => fit.intercept + r.reduce((s, v, j) => s + v * fit.coefficients[j], 0));
      if (output === "predictions") return { df: addColumns(df, usable, [["predicted", predicted], ["residual", y.map((v, i) => v - predicted[i])]]), diagnostics: [`${model} regression, predictions added`] };
      if (output === "summary") {
        const ssRes = d.sum(y.map((v, i) => (v - predicted[i]) ** 2));
        const ssTot = d.sum(y.map((v) => (v - d.mean(y)) ** 2));
        return { df: summaryTable([["Observations", y.length], ["R²", 1 - ssRes / ssTot], ["Penalty", lambda], ["Predictors kept", fit.coefficients.filter((c) => c !== 0).length]]), diagnostics: [`${model} regression summary`] };
      }
      return { df: table([column("term", "string", ["Intercept", ...termNames]), column("coefficient", "float64", coefficients)]), diagnostics: [`${model} regression coefficients`] };
    }
    const selection = text(p.selection, "none");
    const searched = termNames;
    let selectionSteps: ReturnType<typeof stepwiseSelect>["steps"] = [];
    if (selection !== "none") {
      const found = stepwiseSelect(x, y, termNames, { direction: selection as StepwiseDirection, criterion: text(p.selectionCriterion, "aic") as StepwiseCriterion });
      if (found.predictors.length === 0) throw new Error("The search kept no column: none of them improves on the average alone.");
      selectionSteps = found.steps;
      x = x.map((r) => found.predictors.map((j) => r[j]));
      termNames = found.predictors.map((j) => termNames[j]);
    }
    if (output === "steps") {
      if (selectionSteps.length === 0) throw new Error("Choose a search (forward, backward or both) to get its steps.");
      const s = selectionSteps;
      return { df: table([column("step", "int64", s.map((r) => r.step)), column("action", "string", s.map((r) => r.action)), column("column", "string", s.map((r) => r.name || null)), column("p_value", "float64", s.map((r) => r.p)), column("aic", "float64", s.map((r) => r.aic)), column("bic", "float64", s.map((r) => r.bic)), column("adjusted_r2", "float64", s.map((r) => r.adjustedR2)), column("columns_kept", "string", s.map((r) => r.predictors.map((j) => searched[j]).join(", ")))]), diagnostics: [`${s.length - 1} steps; kept ${termNames.join(", ")}`] };
    }
    const fit = ols(x, y, { names: termNames, confidence });
    if (output === "diagnostics") {
      const alpha = 1 - confidence;
      const bp = breuschPagan(x, y);
      const wh = whiteTest(x, y);
      const reading = (p: number): string => (p < alpha ? "The spread of the errors changes with the columns (heteroscedasticity)" : "No sign that the spread of the errors changes");
      const rows: [string, number, string | null][] = [["Breusch–Pagan LM (n·R²)", bp.statistic, null], ["Breusch–Pagan degrees of freedom", bp.df, null], ["Breusch–Pagan p-value", bp.p, reading(bp.p)], ["White LM (n·R²)", wh.statistic, null], ["White degrees of freedom", wh.df, null], ["White p-value", wh.p, reading(wh.p)], ["Durbin–Watson", fit.durbinWatson, null]];
      return { df: table([column("measure", "string", rows.map((r) => r[0])), column("value", "float64", rows.map((r) => (Number.isFinite(r[1]) ? r[1] : null))), column("reading", "string", rows.map((r) => r[2]))]), diagnostics: [`Breusch–Pagan p ${bp.p.toPrecision(3)}, White p ${wh.p.toPrecision(3)}`] };
    }
    if (output === "predictions") {
      return { df: addColumns(df, usable, [["predicted", fit.fitted], ["residual", fit.residuals], ["standardized_residual", fit.standardizedResiduals], ["studentized_residual", fit.studentizedResiduals], ["leverage", fit.leverage], ["cooks_distance", fit.cooksDistance]]), diagnostics: ["Least-squares regression, predictions added"] };
    }
    if (output === "summary") {
      return {
        df: summaryTable([
          ["Multiple R", Math.sqrt(Math.max(0, fit.r2))], ["R²", fit.r2], ["Adjusted R²", fit.adjustedR2], ["Standard error", fit.standardError], ["Observations", fit.n],
          ["Regression: degrees of freedom", fit.dfModel], ["Regression: sum of squares", fit.ssRegression], ["Regression: mean square", fit.ssRegression / fit.dfModel],
          ["Residual: degrees of freedom", fit.dfResidual], ["Residual: sum of squares", fit.ssResidual], ["Residual: mean square", fit.ssResidual / fit.dfResidual],
          ["Total: sum of squares", fit.ssTotal], ["F", fit.f], ["Significance F", fit.fP], ["Durbin–Watson", fit.durbinWatson], ["AIC", fit.aic], ["BIC", fit.bic],
        ]),
        diagnostics: [`R² ${fit.r2.toFixed(4)}, adjusted ${fit.adjustedR2.toFixed(4)}`],
      };
    }
    const pct = `${Math.round(confidence * 1000) / 10}%`;
    return {
      df: table([column("term", "string", fit.names), column("coefficient", "float64", fit.coefficients), column("standard_error", "float64", fit.standardErrors), column("t", "float64", fit.tStats), column("p_value", "float64", fit.pValues), column(`lower_${pct}`, "float64", fit.ciLow), column(`upper_${pct}`, "float64", fit.ciHigh), ...(fit.vif.length > 0 ? [column("vif", "float64", [null, ...fit.vif])] : [])]),
      diagnostics: [`Least-squares regression of ${target} on ${features.join(", ")}: R² ${fit.r2.toFixed(4)}`],
    };
  },
});

function summaryTable(rows: [string, number][]): DataFrame {
  return table([column("measure", "string", rows.map((r) => r[0])), column("value", "float64", rows.map((r) => (Number.isFinite(r[1]) ? r[1] : null)))]);
}

/** The table with new columns whose values are given for the usable rows only (the others stay empty). */
function addColumns(df: DataFrame, usable: boolean[], added: [string, number[]][]): DataFrame {
  const extra = added.map(([name, values]) => {
    let k = 0;
    return column(name, "float64", usable.map((u) => (u ? values[k++] : null)));
  });
  const taken = new Set(extra.map((c) => c.name));
  return { rowCount: df.rowCount, columns: [...df.columns.filter((c) => !taken.has(c.name)), ...extra] };
}

// ---- Forecast ----------------------------------------------------------------------------------------------------------------------------------------------------
/** The times after the last one: the same step (in whole months when the step is about a month). */
function extendTimes(times: CellValue[], horizon: number, kind: "ms" | "text" | "number"): CellValue[] {
  const valid = times.filter((v): v is number | string => v !== null);
  if (valid.length < 2) return Array.from({ length: horizon }, (_, h) => (typeof valid[0] === "number" ? valid[0] + h + 1 : null));
  if (kind === "number") {
    const nums = valid as number[];
    const step = nums.length > 1 ? (nums[nums.length - 1] - nums[0]) / (nums.length - 1) : 1;
    return Array.from({ length: horizon }, (_, h) => nums[nums.length - 1] + step * (h + 1));
  }
  const ms = valid.map((v) => (kind === "ms" ? (v as number) : toMs(v))).filter((v): v is number => v !== null);
  const gaps = ms.slice(1).map((v, i) => (v - ms[i]) / 86_400_000).sort((a, b) => a - b);
  const medianGap = gaps[Math.floor(gaps.length / 2)] ?? 1;
  const last = ms[ms.length - 1];
  const out: number[] = [];
  const monthly = medianGap >= 27 && medianGap <= 32;
  const quarterly = medianGap >= 89 && medianGap <= 93;
  const yearly = medianGap >= 364 && medianGap <= 366;
  for (let h = 1; h <= horizon; h++) {
    if (monthly || quarterly || yearly) {
      const date = new Date(last);
      const months = (monthly ? 1 : quarterly ? 3 : 12) * h;
      const day = date.getUTCDate();
      const moved = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
      const lastDay = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth() + 1, 0)).getUTCDate();
      moved.setUTCDate(Math.min(day, lastDay));
      out.push(moved.getTime());
    } else out.push(last + medianGap * 86_400_000 * h);
  }
  return kind === "ms" ? out : out.map((v) => msToText(v));
}

stateless({
  id: "forecast-series",
  name: "Forecast",
  description: "Extend a series forward, as Excel's Forecast Sheet does: exponential smoothing (with the length of the season found automatically), a straight line, or a growth curve, with the band the future values are likely to fall in.",
  paramsSchema: {
    properties: {
      valueColumn: { type: "columns", label: "Values", columnRole: "input", minColumns: 1, maxColumns: 1, required: true },
      timeColumn: { type: "columns", label: "Time (a date or number column; empty: the row order)", columnRole: "input", minColumns: 0, maxColumns: 1 },
      horizon: { type: "number", label: "Periods to forecast", default: 12, minimum: 1, maximum: 1000 },
      method: {
        type: "select",
        label: "Method",
        enum: ["ets", "ets-multiplicative", "linear", "exponential", "arima", "auto-arima"],
        default: "ets",
        options: [{ value: "ets", label: "Exponential smoothing, additive season", hint: "Trend and a repeating season (Excel's Forecast Sheet)" }, { value: "ets-multiplicative", label: "Exponential smoothing, multiplicative season", hint: "A season that grows with the level" }, { value: "linear", label: "Straight line", hint: "FORECAST.LINEAR" }, { value: "exponential", label: "Growth curve", hint: "A steady percentage growth" }, { value: "arima", label: "ARIMA (p, d, q)", hint: "Autoregressive integrated moving average, with the orders you give" }, { value: "auto-arima", label: "Auto-ARIMA", hint: "Tries orders and keeps the one with the smallest AIC" }],
      },
      seasonLength: { type: "number", label: "Length of the season (0: find it)", default: 0, minimum: 0, visibleWhen: { field: "method", in: ["ets", "ets-multiplicative"] } },
      arimaP: { type: "number", label: "Autoregressive order (p)", default: 1, minimum: 0, maximum: 6, visibleWhen: { field: "method", in: ["arima"] } },
      arimaD: { type: "number", label: "Times to difference (d)", default: 1, minimum: 0, maximum: 2, visibleWhen: { field: "method", in: ["arima"] } },
      arimaQ: { type: "number", label: "Moving-average order (q)", default: 1, minimum: 0, maximum: 6, visibleWhen: { field: "method", in: ["arima"] } },
      arimaSeason: { type: "number", label: "Seasonal difference at a lag of (0: none)", default: 0, minimum: 0, visibleWhen: { field: "method", in: ["arima", "auto-arima"] } },
      confidence: { type: "number", label: "Confidence level of the band", default: 0.95, minimum: 0.5, maximum: 0.999 },
      ignoreLast: { type: "number", label: "Leave out the last periods (an unfinished period)", default: 0, minimum: 0, advanced: true },
      output: {
        type: "select",
        label: "Result",
        enum: ["forecast", "accuracy", "decomposition", "backtest"],
        default: "forecast",
        options: [{ value: "forecast", label: "The series and its forecast" }, { value: "accuracy", label: "How well the model fits", hint: "The smoothing constants, RMSE, MAE, MAPE, MASE, AIC" }, { value: "decomposition", label: "Trend, season and what is left", hint: "Needs two full seasons" }, { value: "backtest", label: "A back-test", hint: "Hold out the last periods, forecast them, and score the forecast" }],
        advanced: true,
      },
    },
    required: ["valueColumn"],
  },
  validateParams: (p) => (!text(p.valueColumn) ? "Pick the column of values." : null),
  transform(df, p) {
    const valueName = requireColumn(p, "valueColumn", "the column of values");
    const timeName = text(p.timeColumn);
    const horizon = Math.max(1, Math.min(1000, Math.trunc(num(p.horizon, 12))));
    const order = Array.from({ length: df.rowCount }, (_, i) => i);
    const vals = numbers(find(df, valueName));
    let times: CellValue[] = order.map((i) => i + 1);
    let kind: "ms" | "text" | "number" = "number";
    if (timeName) {
      const tc = find(df, timeName);
      times = tc.values.slice();
      kind = tc.type === "datetime" ? "ms" : tc.type === "string" ? "text" : "number";
      const key = (i: number): number => (kind === "ms" || kind === "number" ? (times[i] as number) : (toMs(times[i]) ?? Number.NaN));
      order.sort((a, b) => key(a) - key(b));
    }
    const allRows = order.filter((i) => vals[i] !== null);
    const rows = allRows.slice(0, Math.max(4, allRows.length - Math.max(0, Math.trunc(num(p.ignoreLast, 0)))));
    const y = rows.map((i) => vals[i] as number);
    const t = rows.map((i) => times[i]);
    const confidence = num(p.confidence, 0.95);
    const method = text(p.method, "ets");
    const output = text(p.output, "forecast");
    const seasonGiven = Math.trunc(num(p.seasonLength, 0));
    const seasonal = method === "ets-multiplicative" ? ("multiplicative" as const) : ("additive" as const);
    const isArima = method === "arima" || method === "auto-arima";
    const arimaFit = (series: readonly number[]): ReturnType<typeof fitArima> => {
      const season = Math.max(0, Math.trunc(num(p.arimaSeason, 0)));
      const order = { p: Math.max(0, Math.trunc(num(p.arimaP, 1))), d: Math.max(0, Math.trunc(num(p.arimaD, 1))), q: Math.max(0, Math.trunc(num(p.arimaQ, 1))) };
      return method === "auto-arima" ? autoArima(series, { seasonalPeriod: season }).best : fitArima(series, order, { seasonalPeriod: season });
    };
    if (isArima && output === "accuracy") {
      const fit = arimaFit(y);
      const resid = fit.residuals.filter((v): v is number => v !== null);
      const rmse = Math.sqrt(resid.reduce((s, v) => s + v * v, 0) / resid.length);
      const mae = resid.reduce((s, v) => s + Math.abs(v), 0) / resid.length;
      return { df: summaryTable([["Autoregressive order (p)", fit.p], ["Differences (d)", fit.d], ["Moving-average order (q)", fit.q], ...fit.ar.map((c, i): [string, number] => [`AR coefficient φ${i + 1}`, c]), ...fit.ma.map((c, i): [string, number] => [`MA coefficient θ${i + 1}`, c]), ["Mean of the differenced series", fit.mean], ["Variance of the errors", fit.sigma2], ["RMSE", rmse], ["MAE", mae], ["AIC", fit.aic], ["BIC", fit.bic]]), diagnostics: [`ARIMA(${fit.p},${fit.d},${fit.q}), AIC ${fit.aic.toFixed(1)}`] };
    }
    if (output !== "forecast") {
      const period = seasonGiven > 0 ? seasonGiven : detectSeasonality(y);
      if (output === "decomposition") {
        if (period < 2) throw new Error("No repeating season was found, so there is nothing to separate. Give the length of the season.");
        const dec = decompose(y, period, seasonal);
        return { df: table([column("period", kind === "ms" ? "datetime" : kind === "text" ? "string" : "float64", t), column("value", "float64", y), column("trend", "float64", dec.trend), column("season", "float64", dec.seasonal), column("remainder", "float64", dec.residual)]), diagnostics: [`Season of ${period}`] };
      }
      if (output === "backtest") {
        const hold = Math.max(1, Math.min(Math.trunc(num(p.horizon, 12)), Math.floor(y.length / 2)));
        const result = backtestHoldout(y, hold, (history, steps) => (isArima ? arimaFit(history).forecast(steps).map((q) => q.value) : method === "linear" ? (() => { const f = fitTrendline(history.map((_, i) => i + 1), history, "linear"); return Array.from({ length: steps }, (_, h) => f.predict(history.length + h + 1)); })() : fitEts(history, { period, seasonal: period > 1 ? seasonal : "none" }).forecast(steps).map((q) => q.value)));
        return { df: table([column("period_held_out", "int64", result.actual.map((_, i) => i + 1)), column("actual", "float64", result.actual), column("predicted", "float64", result.predicted), column("error", "float64", result.actual.map((a, i) => a - result.predicted[i]))]), diagnostics: [`Held out ${hold}: RMSE ${result.rmse.toFixed(3)}, MAPE ${(result.mape * 100).toFixed(2)}%, MASE ${result.mase.toFixed(3)}`] };
      }
      const fit = fitEts(y, { period, seasonal: period > 1 ? seasonal : "none", trend: "additive" });
      return { df: summaryTable([["Smoothing of the level (alpha)", fit.alpha], ["Smoothing of the trend (beta)", fit.beta], ["Smoothing of the season (gamma)", period > 1 ? fit.gamma : Number.NaN], ["Length of the season", period], ["RMSE", fit.rmse], ["MAE", fit.mae], ["MAPE", fit.mape], ["MASE", fit.mase], ["AIC", fit.aic], ["Observations", y.length]]), diagnostics: [`Exponential smoothing, season of ${period}`] };
    }
    let points: { value: number; lower: number; upper: number }[];
    let note: string;
    if (isArima) {
      const fit = arimaFit(y);
      points = fit.forecast(horizon, confidence);
      note = `ARIMA(${fit.p},${fit.d},${fit.q})${fit.seasonalPeriod > 1 ? ` with a seasonal difference at a lag of ${fit.seasonalPeriod}` : ""}, AIC ${fit.aic.toFixed(1)}`;
    } else if (method === "linear" || method === "exponential") {
      const xs = y.map((_, i) => i + 1);
      const fit = fitTrendline(xs, y, method === "linear" ? "linear" : "exponential");
      const resid = y.map((v, i) => v - fit.predict(xs[i]));
      const sigma = Math.sqrt(d.sum(resid.map((r) => r * r)) / Math.max(1, y.length - 2));
      const crit = -tInverse((1 - confidence) / 2, Math.max(1, y.length - 2));
      points = Array.from({ length: horizon }, (_, h) => {
        const value = fit.predict(y.length + h + 1);
        const half = crit * sigma;
        return { value, lower: value - half, upper: value + half };
      });
      note = fit.equation;
    } else {
      const seasonLength = Math.trunc(num(p.seasonLength, 0));
      const result = forecastSheet(y, horizon, { period: seasonLength > 0 ? seasonLength : "auto", confidence, seasonal: method === "ets-multiplicative" ? "multiplicative" : "additive" });
      points = result.points;
      note = `Exponential smoothing, season of ${result.period}, RMSE ${result.fit.rmse.toFixed(3)}`;
    }
    const future = extendTimes(t, horizon, kind);
    const n = y.length;
    const periodType: ColumnType = kind === "ms" ? "datetime" : kind === "text" ? "string" : "float64";
    const out = table([
      column("period", periodType, [...t, ...future]),
      column("value", "float64", [...y, ...points.map(() => null)]),
      column("forecast", "float64", [...y.map(() => null), ...points.map((q) => q.value)]),
      column("lower", "float64", [...y.map(() => null), ...points.map((q) => q.lower)]),
      column("upper", "float64", [...y.map(() => null), ...points.map((q) => q.upper)]),
      column("type", "string", [...y.map(() => "actual"), ...points.map(() => "forecast")]),
    ]);
    return { df: out, diagnostics: [`${note}; ${n} values, ${horizon} forecast`] };
  },
});

// ---- p-values, sample size, bootstrap ----------------------------------------------------------------------------------------------------------------------------
stateless({
  id: "adjust-p-values",
  name: "Correct P-values",
  description: "Adjust a column of p-values for running many tests at once (Bonferroni, Holm, Benjamini–Hochberg or Benjamini–Yekutieli), and mark which stay significant.",
  paramsSchema: {
    properties: {
      pColumn: { type: "columns", label: "Column of p-values", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], required: true },
      method: { type: "select", label: "Correction", enum: ["bonferroni", "holm", "benjamini-hochberg", "benjamini-yekutieli"], default: "holm", options: [{ value: "bonferroni", label: "Bonferroni", hint: "Multiply by the number of tests; the strictest" }, { value: "holm", label: "Holm", hint: "Step-down: never weaker than Bonferroni, still safe" }, { value: "benjamini-hochberg", label: "Benjamini–Hochberg", hint: "Controls the share of false discoveries" }, { value: "benjamini-yekutieli", label: "Benjamini–Yekutieli", hint: "As Benjamini–Hochberg, for tests that may be related" }] },
      alpha: { type: "number", label: "Significance level (alpha)", default: 0.05, minimum: 0.0001, maximum: 0.5 },
    },
    required: ["pColumn"],
  },
  validateParams: (p) => (!text(p.pColumn) ? "Pick the column of p-values." : null),
  transform(df, p) {
    const name = requireColumn(p, "pColumn", "the column of p-values");
    const raw = numbers(find(df, name));
    const idx = raw.flatMap((v, i) => (v !== null ? [i] : []));
    const adjusted = np.adjustPValues(idx.map((i) => raw[i] as number), text(p.method, "holm") as np.Correction);
    const alpha = num(p.alpha, 0.05);
    const adjustedColumn = new Array<CellValue>(df.rowCount).fill(null);
    const significant = new Array<CellValue>(df.rowCount).fill(null);
    idx.forEach((i, k) => {
      adjustedColumn[i] = adjusted[k];
      significant[i] = adjusted[k] <= alpha;
    });
    const taken = new Set([`${name}_adjusted`, `${name}_significant`]);
    return { df: { rowCount: df.rowCount, columns: [...df.columns.filter((c) => !taken.has(c.name)), column(`${name}_adjusted`, "float64", adjustedColumn), column(`${name}_significant`, "boolean", significant)] }, diagnostics: [`${idx.length} p-values corrected (${text(p.method, "holm")})`] };
  },
});

stateless({
  id: "sample-size-calculator",
  name: "Sample Size and Power",
  description: "How many to test in each group to tell two means or two shares apart, the smallest difference a test can see, or its power. Replaces the table with the answer.",
  paramsSchema: {
    properties: {
      calculation: { type: "select", label: "Work out", enum: ["sample-size-means", "sample-size-proportions", "minimum-detectable-effect", "power-means"], default: "sample-size-means", options: [{ value: "sample-size-means", label: "People per group, for two means" }, { value: "sample-size-proportions", label: "People per group, for two shares" }, { value: "minimum-detectable-effect", label: "The smallest difference of means it can see" }, { value: "power-means", label: "The power of a test of two means" }] },
      difference: { type: "number", label: "Difference to detect", default: 5, visibleWhen: { field: "calculation", in: ["sample-size-means", "power-means"] } },
      standardDeviation: { type: "number", label: "Standard deviation", default: 10, minimum: 0, visibleWhen: { field: "calculation", in: ["sample-size-means", "minimum-detectable-effect", "power-means"] } },
      share1: { type: "number", label: "Share in the first group (0 to 1)", default: 0.1, minimum: 0, maximum: 1, visibleWhen: { field: "calculation", in: ["sample-size-proportions"] } },
      share2: { type: "number", label: "Share in the second group (0 to 1)", default: 0.15, minimum: 0, maximum: 1, visibleWhen: { field: "calculation", in: ["sample-size-proportions"] } },
      perGroup: { type: "number", label: "People per group", default: 64, minimum: 2, visibleWhen: { field: "calculation", in: ["minimum-detectable-effect", "power-means"] } },
      alpha: { type: "number", label: "Significance level (alpha)", default: 0.05, minimum: 0.0001, maximum: 0.5 },
      power: { type: "number", label: "Power wanted", default: 0.8, minimum: 0.5, maximum: 0.999, visibleWhen: { field: "calculation", in: ["sample-size-means", "sample-size-proportions", "minimum-detectable-effect"] } },
    },
  },
  transform(_df, p) {
    const alpha = num(p.alpha, 0.05);
    const power = num(p.power, 0.8);
    const sd = num(p.standardDeviation, 10);
    const rows: [string, number][] = [["Significance level (alpha)", alpha]];
    switch (text(p.calculation, "sample-size-means")) {
      case "sample-size-proportions":
        rows.push(["Share, first group", num(p.share1, 0.1)], ["Share, second group", num(p.share2, 0.15)], ["Power", power], ["People per group", np.sampleSizeTwoProportions(num(p.share1, 0.1), num(p.share2, 0.15), alpha, power)]);
        break;
      case "minimum-detectable-effect":
        rows.push(["Standard deviation", sd], ["People per group", num(p.perGroup, 64)], ["Power", power], ["Smallest difference of means it can see", np.minimumDetectableEffect(num(p.perGroup, 64), sd, alpha, power)]);
        break;
      case "power-means":
        rows.push(["Difference", num(p.difference, 5)], ["Standard deviation", sd], ["People per group", num(p.perGroup, 64)], ["Power", np.powerTwoMeans(num(p.difference, 5), sd, num(p.perGroup, 64), alpha)]);
        break;
      default:
        rows.push(["Difference", num(p.difference, 5)], ["Standard deviation", sd], ["Power", power], ["People per group", np.sampleSizeTwoMeans(num(p.difference, 5), sd, alpha, power)]);
    }
    return { df: summaryTable(rows), diagnostics: [rows[rows.length - 1][0]] };
  },
});

stateless({
  id: "bootstrap-interval",
  name: "Bootstrap Interval",
  description: "A confidence interval for a number computed from a column (its mean, median, standard deviation …) by resampling the rows, repeatable with a seed.",
  paramsSchema: {
    properties: {
      valueColumn: { type: "columns", label: "Column", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], required: true },
      statistic: { type: "select", label: "Statistic", enum: ["mean", "median", "standard-deviation", "sum"], default: "mean", options: [{ value: "mean", label: "Mean" }, { value: "median", label: "Median" }, { value: "standard-deviation", label: "Standard deviation" }, { value: "sum", label: "Sum" }] },
      resamples: { type: "number", label: "Resamples", default: 2000, minimum: 100, maximum: 100000 },
      confidence: { type: "number", label: "Confidence level", default: 0.95, minimum: 0.5, maximum: 0.999 },
      seed: { type: "number", label: "Seed (the same seed gives the same interval)", default: 42 },
    },
    required: ["valueColumn"],
  },
  validateParams: (p) => (!text(p.valueColumn) ? "Pick the column." : null),
  transform(df, p) {
    const x = present(numbers(find(df, requireColumn(p, "valueColumn", "the column"))));
    if (x.length < 3) throw new Error("A bootstrap needs at least 3 values.");
    const stat = text(p.statistic, "mean");
    const f = (v: number[]): number => (stat === "median" ? d.percentileInc(d.sortedCopy(v), 0.5) : stat === "standard-deviation" ? d.stdev(v) : stat === "sum" ? d.sum(v) : d.mean(v));
    const r = np.bootstrapCI(x, f, { resamples: Math.trunc(num(p.resamples, 2000)), confidence: num(p.confidence, 0.95), seed: Math.trunc(num(p.seed, 42)) });
    return { df: summaryTable([["Estimate", r.estimate], ["Lower limit", r.low], ["Upper limit", r.high], ["Standard error (of the resampled statistic)", r.standardError], ["Values", x.length], ["Resamples", Math.trunc(num(p.resamples, 2000))]]), diagnostics: [`Bootstrap ${stat}`] };
  },
});

// ---- what-if ------------------------------------------------------------------------------------------------------------------------------------------------
/** The model of a what-if step: a formula over the table (its whole-column functions give one number) and the variable it is a function of. The variable is a name the formula may use; it is not a column. */
function whatIfModel(df: DataFrame, formula: string, variables: string[]): (values: number[]) => number {
  if (!formula.trim()) throw new Error("Write the formula of the model.");
  for (const v of variables) if (!v.trim()) throw new Error("Name the value that changes.");
  const probe = evaluateFormulaColumn({ rowCount: Math.max(1, df.rowCount), columns: [...df.columns.filter((c) => !variables.includes(c.name)), ...variables.map((v) => column(v, "float64", new Array<CellValue>(Math.max(1, df.rowCount)).fill(1)))] }, formula);
  if (probe.error) throw new Error(`The formula says: ${probe.error}`);
  return (values) => {
    const result = evaluateFormulaColumn({ rowCount: Math.max(1, df.rowCount), columns: [...df.columns.filter((c) => !variables.includes(c.name)), ...variables.map((v, i) => column(v, "float64", new Array<CellValue>(Math.max(1, df.rowCount)).fill(values[i])))] }, formula);
    const v = result.values[0];
    return typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : Number.NaN;
  };
}

stateless({
  id: "goal-seek",
  name: "Goal Seek",
  description: "Find the value of one input that makes a formula give a result you want, as Excel's Goal Seek does: write the model as a formula over the table (SUM, AVG … of its columns) and name the value that changes.",
  paramsSchema: {
    properties: {
      formula: { type: "formula", label: "Formula (uses the value that changes by its name)", required: true },
      variable: { type: "string", label: "The value that changes", default: "x", allowNewColumn: true },
      target: { type: "number", label: "Result wanted", default: 0 },
      guess: { type: "number", label: "Starting guess", default: 0 },
      lower: { type: "number", label: "Smallest value to try (empty: no limit)", advanced: true },
      upper: { type: "number", label: "Largest value to try (empty: no limit)", advanced: true },
    },
    required: ["formula", "variable"],
  },
  validateParams: (p) => (!text(p.formula).trim() ? "Write the formula of the model." : !text(p.variable).trim() ? "Name the value that changes." : null),
  transform(df, p) {
    const variable = text(p.variable, "x").trim() || "x";
    const model = whatIfModel(df, text(p.formula), [variable]);
    const lower = typeof p.lower === "number" ? p.lower : undefined;
    const upper = typeof p.upper === "number" ? p.upper : undefined;
    const target = num(p.target, 0);
    const r = goalSeek((x) => model([x]), target, { guess: num(p.guess, 0), lower, upper });
    return { df: table([column("variable", "string", [variable]), column("value", "float64", [r.x]), column("result", "float64", [r.value]), column("target", "float64", [target]), column("found", "boolean", [r.converged])]), diagnostics: [r.converged ? `${variable} = ${r.x}` : "No value gave that result"] };
  },
});

stateless({
  id: "what-if-table",
  name: "What-If Table",
  description: "The result of a formula for a list of values of one input, or for a grid of two, as Excel's Data Table does. The model is a formula over the table; the inputs are values it uses by name.",
  paramsSchema: {
    properties: {
      formula: { type: "formula", label: "Formula (uses the inputs by their names)", required: true },
      mode: {
        type: "select",
        label: "Table of",
        enum: ["table", "sensitivity"],
        default: "table",
        options: [{ value: "table", label: "Values of one or two inputs", hint: "Excel's Data Table" }, { value: "sensitivity", label: "Sensitivity (tornado)", hint: "Move each input up and down by a share, one at a time, and rank them by how far the result swings" }],
      },
      variable: { type: "string", label: "First input", default: "x", allowNewColumn: true, visibleWhen: { field: "mode", in: ["table"] } },
      values: { type: "numberList", label: "Values of the first input", description: "Write them with commas between: 0, 0.05, 0.1", visibleWhen: { field: "mode", in: ["table"] } },
      second: { type: "string", label: "Second input (empty: a one-input table)", default: "", allowNewColumn: true, visibleWhen: { field: "mode", in: ["table"] } },
      secondValues: { type: "numberList", label: "Values of the second input (for a two-input table)", advanced: true, visibleWhen: { field: "mode", in: ["table"] } },
      inputs: { type: "string", label: "Inputs to move (names, with commas between)", default: "", visibleWhen: { field: "mode", in: ["sensitivity"] } },
      baseValues: { type: "numberList", label: "Where each input stands (in the same order)", description: "Write them with commas between: 10, 250, 0.2", visibleWhen: { field: "mode", in: ["sensitivity"] } },
      share: { type: "number", label: "Move each input by (0.1 is ±10%)", default: 0.1, minimum: 0.001, maximum: 1, visibleWhen: { field: "mode", in: ["sensitivity"] } },
    },
    required: ["formula"],
  },
  validateParams: (p) => {
    if (!text(p.formula).trim()) return "Write the formula of the model.";
    if (text(p.mode, "table") === "sensitivity") {
      const inputs = text(p.inputs).split(",").map((s) => s.trim()).filter(Boolean);
      if (inputs.length === 0) return "Name the inputs to move, with commas between.";
      if (!Array.isArray(p.baseValues) || p.baseValues.length !== inputs.length) return `Give where each of the ${inputs.length} inputs stands, in the same order, with commas between.`;
      return null;
    }
    return !Array.isArray(p.values) || p.values.length === 0 ? "Write the values to try, with commas between." : null;
  },
  transform(df, p) {
    if (text(p.mode, "table") === "sensitivity") {
      const inputs = text(p.inputs).split(",").map((s) => s.trim()).filter(Boolean);
      const base = (Array.isArray(p.baseValues) ? p.baseValues : []).map(Number);
      if (inputs.length === 0 || base.length !== inputs.length || base.some((v) => !Number.isFinite(v))) throw new Error("Give each input to move and where it stands, in the same order, with commas between.");
      const share = num(p.share, 0.1);
      const model = whatIfModel(df, text(p.formula), inputs);
      const bars = tornado((v) => model(inputs.map((name) => v[name])), Object.fromEntries(inputs.map((name, i) => [name, base[i]])), share);
      const at = (x: number): number | null => (Number.isFinite(x) ? x : null);
      return {
        df: table([
          column("input", "string", bars.map((b) => b.input)),
          column("base_value", "float64", bars.map((b) => base[inputs.indexOf(b.input)])),
          column("low_value", "float64", bars.map((b) => base[inputs.indexOf(b.input)] * (1 - share))),
          column("high_value", "float64", bars.map((b) => base[inputs.indexOf(b.input)] * (1 + share))),
          column("result_at_low", "float64", bars.map((b) => at(b.low))),
          column("result_at_high", "float64", bars.map((b) => at(b.high))),
          column("base_result", "float64", bars.map((b) => at(b.base))),
          column("swing", "float64", bars.map((b) => at(b.swing))),
        ]),
        diagnostics: [bars.length ? `${bars[0].input} moves the result most (swing ${bars[0].swing.toPrecision(4)})` : "No inputs"],
      };
    }
    const first = text(p.variable, "x").trim() || "x";
    const second = text(p.second).trim();
    const values = (Array.isArray(p.values) ? p.values : []).map(Number).filter(Number.isFinite);
    if (!second) {
      const model = whatIfModel(df, text(p.formula), [first]);
      const rows = dataTable((x) => model([x]), values);
      return { df: table([column(first, "float64", rows.map((r) => r.input)), column("result", "float64", rows.map((r) => (Number.isFinite(r.result) ? r.result : null)))]), diagnostics: [`${rows.length} values of ${first}`] };
    }
    const secondValues = (Array.isArray(p.secondValues) ? p.secondValues : []).map(Number).filter(Number.isFinite);
    if (secondValues.length === 0) throw new Error(`Write the values to try for ${second}.`);
    const model = whatIfModel(df, text(p.formula), [first, second]);
    const grid = dataTable2((a, b) => model([a, b]), values, secondValues);
    return { df: table([column(first, "float64", values), ...secondValues.map((b, j) => column(`${second} = ${b}`, "float64", grid.map((row) => (Number.isFinite(row[j]) ? row[j] : null))))]), diagnostics: [`${values.length} × ${secondValues.length} grid`] };
  },
});

// ---- optimization ---------------------------------------------------------------------------------------------------------------------------------------------
stateless({
  id: "linear-solver",
  name: "Linear Solver",
  description: "Solve a linear program, as Excel's Solver does with the Simplex method: the table has a row for every constraint, a column for each variable's coefficient, a column with its sign (<=, >= or =) and one with its limit.",
  paramsSchema: {
    properties: {
      variableColumns: { type: "multiselect", label: "Columns of the variables (the coefficients of each constraint)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"], required: true },
      senseColumn: { type: "columns", label: "Column with the sign (<=, >=, =)", columnRole: "input", minColumns: 1, maxColumns: 1, required: true },
      limitColumn: { type: "columns", label: "Column with the limit", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], required: true },
      objective: { type: "numberList", label: "What each variable earns (one number for each variable column)", description: "Write them in the order of the columns above, with commas between." },
      goal: { type: "select", label: "Goal", enum: ["maximize", "minimize"], default: "maximize", options: [{ value: "maximize", label: "Make the total as large as possible" }, { value: "minimize", label: "Make the total as small as possible" }] },
      upperLimits: { type: "numberList", label: "Largest value of each variable (empty: no limit)", advanced: true },
      wholeNumbers: { type: "boolean", label: "Variables must be whole numbers", default: false },
      report: { type: "select", label: "Result", enum: ["variables", "constraints", "summary"], default: "variables", options: [{ value: "variables", label: "The variables", hint: "The value of each, and its reduced cost" }, { value: "constraints", label: "The constraints", hint: "Slack, shadow price and whether it limits the answer" }, { value: "summary", label: "Summary", hint: "The best total and whether it was found" }] },
    },
    required: ["variableColumns", "senseColumn", "limitColumn"],
  },
  validateParams: (p) => (names(p.variableColumns).length === 0 ? "Pick the columns of the variables." : !text(p.senseColumn) ? "Pick the column with the signs." : !text(p.limitColumn) ? "Pick the column with the limits." : null),
  transform(df, p) {
    const vars = names(p.variableColumns);
    const sense = find(df, requireColumn(p, "senseColumn", "the column with the signs")).values.map((v) => String(v ?? "").trim());
    const limit = numbers(find(df, requireColumn(p, "limitColumn", "the column with the limits")));
    const coeff = vars.map((v) => numbers(find(df, v)));
    const objective = (Array.isArray(p.objective) ? p.objective : []).map(Number);
    if (objective.length !== vars.length) throw new Error(`Give what each of the ${vars.length} variables earns, in order, with commas between.`);
    const constraints = Array.from({ length: df.rowCount }, (_, i) => i)
      .filter((i) => limit[i] !== null && ["<=", ">=", "=", "=="].includes(sense[i]))
      .map((i) => ({ coefficients: coeff.map((c) => c[i] ?? 0), sense: (sense[i] === "==" ? "=" : sense[i]) as ConstraintSense, rhs: limit[i] as number, row: i }));
    if (constraints.length === 0) throw new Error("No row has a sign (<=, >= or =) and a limit.");
    const uppers = Array.isArray(p.upperLimits) && p.upperLimits.length === vars.length ? p.upperLimits.map(Number) : undefined;
    const solution = solveLinearProgram({ objective, maximize: text(p.goal, "maximize") !== "minimize", constraints, upper: uppers, integer: p.wholeNumbers === true ? vars.map((_, j) => j) : undefined, variableNames: vars });
    const report = text(p.report, "variables");
    if (solution.status !== "optimal") return { df: summaryTable([["Solved", 0]]), diagnostics: [solution.status === "infeasible" ? "No answer keeps every constraint" : "The total has no best value (it can grow without limit)"] };
    if (report === "summary") return { df: summaryTable([["Solved", 1], ["Best total", solution.objective], ["Constraints", constraints.length], ["Constraints that limit the answer", solution.binding.filter(Boolean).length], ["Steps", solution.iterations]]), diagnostics: [`Best total ${solution.objective}`] };
    if (report === "constraints") {
      return { df: table([column("row", "int64", constraints.map((c) => c.row + 1)), column("sign", "string", constraints.map((c) => c.sense)), column("limit", "float64", constraints.map((c) => c.rhs)), column("used", "float64", constraints.map((c, i) => (c.sense === "<=" ? c.rhs - solution.slack[i] : c.sense === ">=" ? c.rhs + solution.slack[i] : c.rhs))), column("slack", "float64", solution.slack), column("shadow_price", "float64", solution.shadowPrices), column("limits_the_answer", "boolean", solution.binding)]), diagnostics: [`${solution.binding.filter(Boolean).length} constraints limit the answer`] };
    }
    return { df: table([column("variable", "string", vars), column("value", "float64", solution.values), column("earns", "float64", objective), column("reduced_cost", "float64", solution.reducedCosts)]), diagnostics: [`Best total ${solution.objective}`] };
  },
});

void predictOls;
