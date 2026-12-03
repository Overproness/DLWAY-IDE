// Functions that read whole columns, beyond the base set: LARGE, SMALL, QUARTILE, SLOPE, T.TEST, SUMIFS, NPV, IRR and the like. A column is written as [Column] and means that
// column over the rows in view (the whole table in a calculated column, a bar's rows in a chart). The engine gives each function its arguments as either a column's cells or a value
// worked out for the current row. Every function gives an empty cell (null) when its input cannot give an answer (too few numbers, a divisor of 0).
import * as s from "../../stats/descriptive";
import * as t from "../../stats/tests";
import { chiSquareRightTail } from "../../stats/distributions";
import { isBlank, numbersIn, toNumber } from "../values";
import { toMs } from "../textDate";
import * as fin from "./financial";
import { fitEts, detectSeasonality, type EtsFit } from "../../stats/forecast";
import { finite, text } from "./shared";

export type ColumnArg = { kind: "column"; name: string; cells: unknown[] } | { kind: "value"; value: unknown };

export interface ColumnFunction {
  /** Fewest and most arguments. */
  arity: [number, number];
  /** Whether the argument at this position (of `count`) is read as a column when it is written as [Column]. Default: every one. */
  columnAt?: (index: number, count: number) => boolean;
  run(args: ColumnArg[]): unknown;
}

const isColumn = (a: ColumnArg | undefined): a is Extract<ColumnArg, { kind: "column" }> => a?.kind === "column";
/** The numbers a column holds, or the one value given. */
const numbersOf = (a: ColumnArg | undefined): number[] => (!a ? [] : isColumn(a) ? numbersIn(a.cells) : numbersIn([a.value]));
const valueOf = (a: ColumnArg | undefined): unknown => (a && !isColumn(a) ? a.value : isColumn(a) ? a.cells[0] : undefined);
const numberOf = (a: ColumnArg | undefined): number | null => toNumber(valueOf(a));
const result = (n: number): number | null => (Number.isFinite(n) ? n : null);

// ---- Excel's criteria: 5, "x", ">5", "<>x", "a*", "=" --------------------------------------------------------------------------------------------
function wildcardToRegex(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "~" && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "*") out += "[\\s\\S]*";
    else if (c === "?") out += "[\\s\\S]";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

/** A test for one cell from a criterion as Excel reads it in COUNTIF and SUMIF. */
export function criterionMatcher(criterion: unknown): (cell: unknown) => boolean {
  if (typeof criterion === "number" || typeof criterion === "boolean") {
    const want = Number(criterion);
    return (cell) => toNumber(cell) === want;
  }
  const raw = text(criterion);
  const op = /^(>=|<=|<>|>|<|=)?([\s\S]*)$/.exec(raw)!;
  const operator = op[1] ?? "=";
  const operand = op[2];
  const numberOperand = operand.trim() !== "" ? toNumber(operand) : null;
  if (operand === "") {
    // "" and "=" match an empty cell; "<>" matches a filled one
    return operator === "<>" ? (cell) => !isBlank(cell) : (cell) => isBlank(cell);
  }
  return (cell) => {
    if (numberOperand !== null) {
      const n = typeof cell === "boolean" ? null : toNumber(cell);
      if (operator === "=") return n === numberOperand || (n === null && text(cell).toLowerCase() === operand.toLowerCase());
      if (operator === "<>") return n !== numberOperand;
      if (n === null) return false;
      return operator === ">" ? n > numberOperand : operator === ">=" ? n >= numberOperand : operator === "<" ? n < numberOperand : n <= numberOperand;
    }
    const cellText = isBlank(cell) ? "" : text(cell);
    if (operator === "=" || operator === "<>") {
      const hit = /[*?~]/.test(operand) ? wildcardToRegex(operand).test(cellText) : cellText.toLowerCase() === operand.toLowerCase();
      return operator === "=" ? hit : !hit;
    }
    // ordering of text and dates
    const a = toMs(cell);
    const b = toMs(operand);
    const [x, y] = a !== null && b !== null ? [a, b] : [cellText.toLowerCase(), operand.toLowerCase()];
    return operator === ">" ? x > y : operator === ">=" ? x >= y : operator === "<" ? x < y : x <= y;
  };
}

/** The positions of the rows where every (column, criterion) pair matches. */
function matchingRows(pairs: { cells: unknown[]; match: (cell: unknown) => boolean }[], length: number): number[] {
  const rows: number[] = [];
  for (let i = 0; i < length; i++) if (pairs.every((p) => p.match(p.cells[i]))) rows.push(i);
  return rows;
}

function criteriaPairs(args: ColumnArg[], from: number): { cells: unknown[]; match: (cell: unknown) => boolean }[] | null {
  const pairs: { cells: unknown[]; match: (cell: unknown) => boolean }[] = [];
  for (let i = from; i + 1 < args.length + 1 && i < args.length; i += 2) {
    const col = args[i];
    if (!isColumn(col) || args[i + 1] === undefined) return null;
    pairs.push({ cells: col.cells, match: criterionMatcher(valueOf(args[i + 1])) });
  }
  return pairs.length === 0 ? null : pairs;
}

/** The (sum, criteria) shape of SUMIFS, AVERAGEIFS, MINIFS and MAXIFS: the column to summarise first, then column / criterion pairs. */
const conditional = (summary: (xs: number[]) => number | null): ColumnFunction => ({
  arity: [3, 255],
  columnAt: (i) => i === 0 || i % 2 === 1,
  run(args) {
    const target = args[0];
    if (!isColumn(target)) return null;
    const pairs = criteriaPairs(args, 1);
    if (!pairs) return null;
    const picked = matchingRows(pairs, target.cells.length).map((i) => target.cells[i]);
    return summary(numbersIn(picked));
  },
});

// ---- the functions -----------------------------------------------------------------------------------------------------------------------------
const paired = (y: ColumnArg | undefined, x: ColumnArg | undefined): s.Pairs | null => {
  if (!isColumn(y) || !isColumn(x)) return null;
  return s.pairsOf(
    y.cells.map((c) => (isBlank(c) ? null : toNumber(c))),
    x.cells.map((c) => (isBlank(c) ? null : toNumber(c))),
  );
};

const twoColumns = (a: ColumnArg[]): [number[], number[]] | null => (isColumn(a[0]) && isColumn(a[1]) ? [numbersOf(a[0]), numbersOf(a[1])] : null);

const simple = (f: (xs: number[]) => number): ColumnFunction => ({ arity: [1, 1], run: (a) => (numbersOf(a[0]).length === 0 ? null : result(f(numbersOf(a[0])))) });

// ---- exponential smoothing: FORECAST.ETS and its relatives ---------------------------------------------------------------------------------------------------
const DAY_MS = 86_400_000;
/** A point on a timeline: a number as it is, a date as its day number. */
const timeOf = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const ms = toMs(v);
  return ms === null ? null : ms / DAY_MS;
};

interface EtsInput {
  /** The values on an even grid, the first at `first`, each `step` after the one before. */
  y: number[];
  first: number;
  step: number;
  /** A date or number of the timeline as a point on the grid's axis (months are counted as months, not as 28, 30 or 31 days). */
  at: (v: unknown) => number | null;
}

/** The month a date is in, counted from year 0: a timeline of the first of each month is a steady step of one. */
const monthIndex = (v: unknown): number | null => {
  const ms = toMs(v);
  if (ms === null) return null;
  const d = new Date(ms);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
/** True when the timeline is dates that all fall on the same day of the month (or all on the last), at least a month apart: then it is monthly. */
function isMonthly(cells: unknown[]): boolean {
  const dates = cells.map((c) => (typeof c === "number" ? null : toMs(c))).filter((m): m is number => m !== null);
  if (dates.length < 3 || dates.length !== cells.filter((c) => !isBlank(c)).length) return false;
  const days = new Set(dates.map((m) => new Date(m).getUTCDate()));
  const lastDay = dates.every((m) => new Date(m + DAY_MS).getUTCDate() === 1);
  const sorted = [...new Set(dates)].sort((a, b) => a - b);
  const minGap = Math.min(...sorted.slice(1).map((m, i) => m - sorted[i]));
  return (days.size === 1 || lastDay) && minGap >= 27 * DAY_MS;
}

/** The values of a column placed on the timeline: the same time more than once is combined (1 average … 7 sum), the step is the smallest gap, and a time with no value is filled in
 *  (data completion 1, by a straight line between its neighbours) or set to 0 (completion 0). Null when there are fewer than three points or no timeline. */
function etsInput(valuesArg: ColumnArg | undefined, timelineArg: ColumnArg | undefined, completion: number, aggregation: number): EtsInput | null {
  if (!isColumn(valuesArg) || !isColumn(timelineArg)) return null;
  const n = Math.min(valuesArg.cells.length, timelineArg.cells.length);
  const at = isMonthly(timelineArg.cells) ? monthIndex : timeOf;
  const byTime = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const t = at(timelineArg.cells[i]);
    const v = toNumber(valuesArg.cells[i]);
    if (t === null || v === null) continue;
    byTime.set(t, [...(byTime.get(t) ?? []), v]);
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  if (times.length < 3) return null;
  const combine = (xs: number[]): number => {
    switch (aggregation) {
      case 2:
      case 3:
        return xs.length;
      case 4:
        return Math.max(...xs);
      case 5: {
        const sorted = [...xs].sort((p, q) => p - q);
        const mid = sorted.length >> 1;
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      }
      case 6:
        return Math.min(...xs);
      case 7:
        return xs.reduce((a, b) => a + b, 0);
      default:
        return xs.reduce((a, b) => a + b, 0) / xs.length;
    }
  };
  let step = Infinity;
  for (let i = 1; i < times.length; i++) step = Math.min(step, times[i] - times[i - 1]);
  if (!(step > 0) || !Number.isFinite(step)) return null;
  const count = Math.round((times[times.length - 1] - times[0]) / step) + 1;
  if (count > 100_000) return null;
  const y: (number | null)[] = new Array(count).fill(null);
  for (const t of times) y[Math.round((t - times[0]) / step)] = combine(byTime.get(t)!);
  // fill what is missing
  for (let i = 0; i < count; i++) {
    if (y[i] !== null) continue;
    if (completion === 0) {
      y[i] = 0;
      continue;
    }
    let lo = i - 1;
    let hi = i + 1;
    while (y[lo] === null) lo--;
    while (y[hi] === null) hi++;
    y[i] = (y[lo] as number) + (((y[hi] as number) - (y[lo] as number)) * (i - lo)) / (hi - lo);
  }
  return { y: y as number[], first: times[0], step, at };
}

/** The period to fit: 1 asks for it to be found, 0 for no season, a number for that many steps. */
const etsPeriod = (seasonality: number | null, y: number[]): number => (seasonality === 0 ? 1 : seasonality === null || seasonality === 1 ? detectSeasonality(y) : Math.max(1, Math.floor(seasonality)));
const etsOf = (input: EtsInput, period: number): EtsFit => fitEts(input.y, { period, trend: "additive", seasonal: period > 1 ? "additive" : "none" });

function etsAt(a: ColumnArg[], valueAt: (fit: EtsFit, steps: number, period: number, confidence: number, input: EtsInput) => number | null, offset = 0): number | null {
  const input = etsInput(a[1 + offset], a[2 + offset], numberOf(a[5 + offset]) ?? 1, numberOf(a[6 + offset]) ?? 1);
  const target = input ? input.at(valueOf(a[0])) : null;
  if (target === null || !input) return null;
  const period = etsPeriod(numberOf(a[4 + offset]), input.y);
  const fit = etsOf(input, period);
  const steps = Math.round((target - (input.first + (input.y.length - 1) * input.step)) / input.step);
  return valueAt(fit, steps, period, numberOf(a[3 + offset]) ?? 0.95, input);
}

/** The summary a SUBTOTAL or AGGREGATE function number stands for, over the numbers of a column. 1–11 are Excel's SUBTOTAL list; 12–19 are the ones AGGREGATE adds (which take a second number, k). */
function summaryByNumber(code: number, xs: number[], cells: unknown[], k: number | null): number | null {
  const present = cells.filter((c) => !isBlank(c)).length;
  switch (code) {
    case 1:
      return xs.length ? result(s.mean(xs)) : null;
    case 2:
      return xs.length;
    case 3:
      return present;
    case 4:
      return xs.length ? Math.max(...xs) : null;
    case 5:
      return xs.length ? Math.min(...xs) : null;
    case 6:
      return xs.length ? result(xs.reduce((p, v) => p * v, 1)) : null;
    case 7:
      return xs.length > 1 ? result(s.stdev(xs)) : null;
    case 8:
      return xs.length ? result(s.stdev(xs, true)) : null;
    case 9:
      return xs.length ? result(s.sum(xs)) : 0;
    case 10:
      return xs.length > 1 ? result(s.variance(xs)) : null;
    case 11:
      return xs.length ? result(s.variance(xs, true)) : null;
    case 12: {
      if (xs.length === 0) return null;
      const sorted = s.sortedCopy(xs);
      const mid = sorted.length >> 1;
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
    case 13:
      return xs.length ? result(s.modeFirst(xs)) : null;
    case 14:
      return k === null ? null : result(s.kth(xs, k, true));
    case 15:
      return k === null ? null : result(s.kth(xs, k, false));
    case 16:
      return k === null ? null : result(s.percentileInc(s.sortedCopy(xs), k));
    case 17:
      return k === null ? null : result(s.quartileInc(s.sortedCopy(xs), k));
    case 18:
      return k === null ? null : result(s.percentileExc(s.sortedCopy(xs), k));
    case 19:
      return k === null ? null : result(s.quartileExc(s.sortedCopy(xs), k));
    default:
      return null;
  }
}

export const COLUMN_FUNCTIONS: Record<string, ColumnFunction> = {
  // SUBTOTAL(function number, column): 1–11 average, count, count of filled, maximum, minimum, product, standard deviation (sample, population), sum, variance (sample, population); 101–111 are the
  // same, which in Excel also leave out hidden rows. A table here has no hidden rows (a filter removes rows), so they give the same.
  SUBTOTAL: {
    arity: [2, 2],
    columnAt: (i) => i === 1,
    run: (a) => {
      const code = numberOf(a[0]);
      if (code === null) return null;
      const base = code > 100 ? code - 100 : code;
      return base >= 1 && base <= 11 && isColumn(a[1]) ? summaryByNumber(base, numbersOf(a[1]), a[1].cells, null) : null;
    },
  },
  // AGGREGATE(function number, options, column, [k]): the functions of SUBTOTAL and median, mode, large, small, percentile and quartile (14–19 take k). The options say what to leave out (errors, hidden
  // rows, nested subtotals); a column here holds no errors or hidden rows, so every option gives the same.
  AGGREGATE: {
    arity: [3, 4],
    columnAt: (i) => i === 2,
    run: (a) => {
      const code = numberOf(a[0]);
      const option = numberOf(a[1]);
      if (code === null || option === null || option < 0 || option > 7 || !isColumn(a[2])) return null;
      return summaryByNumber(code, numbersOf(a[2]), a[2].cells, numberOf(a[3]));
    },
  },
  // FORECAST.ETS(target date, values, timeline, [seasonality], [data completion], [aggregation]): the value of an exponential-smoothing model (additive trend and season, as Excel's AAA
  // version) at a date after the last, or its fitted value at one inside the timeline. The smoothing constants are found by least squares, so digits differ from Excel's in the later places.
  "FORECAST.ETS": {
    arity: [3, 6],
    columnAt: (i) => i === 1 || i === 2,
    run: (a) => {
      const input = etsInput(a[1], a[2], numberOf(a[4]) ?? 1, numberOf(a[5]) ?? 1);
      const target = input ? input.at(valueOf(a[0])) : null;
      if (target === null || !input) return null;
      const fit = etsOf(input, etsPeriod(numberOf(a[3]), input.y));
      const steps = Math.round((target - (input.first + (input.y.length - 1) * input.step)) / input.step);
      if (steps <= 0) return result(fit.fitted[Math.max(0, input.y.length - 1 + steps)] ?? Number.NaN);
      return result(fit.forecast(steps)[steps - 1].value);
    },
  },
  // FORECAST.ETS.CONFINT(target date, values, timeline, [confidence level], [seasonality], [data completion], [aggregation]): the half-width of the interval around that forecast.
  "FORECAST.ETS.CONFINT": {
    arity: [3, 7],
    columnAt: (i) => i === 1 || i === 2,
    run: (a) => etsAt(a, (fit, steps, _p, confidence) => {
      if (steps <= 0) return null;
      const point = fit.forecast(steps, confidence)[steps - 1];
      return result((point.upper - point.lower) / 2);
    }),
  },
  // FORECAST.ETS.SEASONALITY(values, timeline, [data completion], [aggregation]): the length of the season found in the values, in steps of the timeline (1 for none).
  "FORECAST.ETS.SEASONALITY": {
    arity: [2, 4],
    columnAt: (i) => i < 2,
    run: (a) => {
      const input = etsInput(a[0], a[1], numberOf(a[2]) ?? 1, numberOf(a[3]) ?? 1);
      return input ? detectSeasonality(input.y) : null;
    },
  },
  // FORECAST.ETS.STAT(values, timeline, statistic, [seasonality], [data completion], [aggregation]): 1 alpha, 2 beta, 3 gamma, 4 MASE, 5 SMAPE, 6 MAE, 7 RMSE, 8 the step of the timeline.
  "FORECAST.ETS.STAT": {
    arity: [3, 6],
    columnAt: (i) => i < 2,
    run: (a) => {
      const kind = numberOf(a[2]);
      const input = etsInput(a[0], a[1], numberOf(a[4]) ?? 1, numberOf(a[5]) ?? 1);
      if (!input || kind === null) return null;
      if (kind === 8) return input.step;
      const fit = etsOf(input, etsPeriod(numberOf(a[3]), input.y));
      const table: Record<number, number> = { 1: fit.alpha, 2: fit.beta, 3: fit.gamma, 4: fit.mase, 5: fit.mape, 6: fit.mae, 7: fit.rmse };
      return kind in table ? result(table[kind]) : null;
    },
  },
  SUMPRODUCT: {
    arity: [1, 255],
    run(args) {
      const columns = args.filter(isColumn);
      if (columns.length === 0 || columns.length !== args.length) return null;
      const n = Math.min(...columns.map((c) => c.cells.length));
      let sum = 0;
      for (let i = 0; i < n; i++) sum += columns.reduce((p, c) => p * (typeof c.cells[i] === "boolean" ? 0 : (toNumber(c.cells[i]) ?? 0)), 1);
      return sum;
    },
  },
  SUMSQ: { arity: [1, 255], run: (args) => (args.flatMap(numbersOf).length === 0 ? null : s.sumOfSquares(args.flatMap(numbersOf))) },
  LARGE: { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.kth(numbersOf(a[0]), numberOf(a[1]) ?? Number.NaN, true)) },
  SMALL: { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.kth(numbersOf(a[0]), numberOf(a[1]) ?? Number.NaN, false)) },
  // RANK.EQ(number, column, [order]): order 0 (default) puts the largest first.
  "RANK.EQ": { arity: [2, 3], columnAt: (i) => i === 1, run: (a) => (numberOf(a[0]) === null ? null : result(s.rankEq(numbersOf(a[1]), numberOf(a[0])!, (numberOf(a[2]) ?? 0) !== 0))) },
  "RANK.AVG": { arity: [2, 3], columnAt: (i) => i === 1, run: (a) => (numberOf(a[0]) === null ? null : result(s.rankAvg(numbersOf(a[1]), numberOf(a[0])!, (numberOf(a[2]) ?? 0) !== 0))) },
  "PERCENTRANK.INC": { arity: [2, 3], columnAt: (i) => i === 0, run: (a) => (numberOf(a[1]) === null ? null : result(s.percentRank(numbersOf(a[0]), numberOf(a[1])!, false, numberOf(a[2]) ?? 3))) },
  "PERCENTRANK.EXC": { arity: [2, 3], columnAt: (i) => i === 0, run: (a) => (numberOf(a[1]) === null ? null : result(s.percentRank(numbersOf(a[0]), numberOf(a[1])!, true, numberOf(a[2]) ?? 3))) },
  "QUARTILE.INC": { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.quartileInc(s.sortedCopy(numbersOf(a[0])), numberOf(a[1]) ?? Number.NaN)) },
  "QUARTILE.EXC": { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.quartileExc(s.sortedCopy(numbersOf(a[0])), numberOf(a[1]) ?? Number.NaN)) },
  "PERCENTILE.EXC": { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.percentileExc(s.sortedCopy(numbersOf(a[0])), numberOf(a[1]) ?? Number.NaN)) },
  "MODE.SNGL": simple(s.modeFirst),
  GEOMEAN: simple(s.geometricMean),
  HARMEAN: simple(s.harmonicMean),
  TRIMMEAN: { arity: [2, 2], columnAt: (i) => i === 0, run: (a) => result(s.trimmedMean(numbersOf(a[0]), numberOf(a[1]) ?? Number.NaN)) },
  AVEDEV: simple(s.averageDeviation),
  DEVSQ: simple(s.sumOfSquaredDeviations),
  SKEW: simple(s.skewness),
  "SKEW.P": simple(s.skewnessPopulation),
  KURT: simple(s.kurtosis),
  "COVARIANCE.S": { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.covariance(p)) : null; } },
  "COVARIANCE.P": { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.covariance(p, true)) : null; } },
  PEARSON: { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.pearson(p)) : null; } },
  RSQ: { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.rSquared(p)) : null; } },
  // SLOPE(known y, known x), INTERCEPT, STEYX: in Excel's order, y first.
  SLOPE: { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.slope(p)) : null; } },
  INTERCEPT: { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.intercept(p)) : null; } },
  STEYX: { arity: [2, 2], run: (a) => { const p = paired(a[0], a[1]); return p ? result(s.standardErrorOfEstimate(p)) : null; } },
  // FORECAST.LINEAR(x, known y, known x)
  "FORECAST.LINEAR": {
    arity: [3, 3],
    columnAt: (i) => i > 0,
    run: (a) => {
      const p = paired(a[1], a[2]);
      const x = numberOf(a[0]);
      return p && x !== null ? result(s.forecastLinear(x, p)) : null;
    },
  },
  // T.TEST(column 1, column 2, tails, type): type 1 paired, 2 equal variances, 3 unequal variances.
  "T.TEST": {
    arity: [4, 4],
    columnAt: (i) => i < 2,
    run: (a) => {
      const cols = twoColumns(a);
      const tails = numberOf(a[2]);
      const type = numberOf(a[3]);
      if (!cols || (tails !== 1 && tails !== 2) || (type !== 1 && type !== 2 && type !== 3)) return null;
      const [x, y] = cols;
      if (type === 1 && x.length !== y.length) return null;
      if (x.length < 2 || y.length < 2) return null;
      const r = type === 1 ? t.tTestPaired(x, y) : type === 2 ? t.tTestEqualVariance(x, y) : t.tTestUnequalVariance(x, y);
      return result(tails === 1 ? r.pOneTail : r.pTwoTail);
    },
  },
  "F.TEST": { arity: [2, 2], run: (a) => { const cols = twoColumns(a); return cols && cols[0].length > 1 && cols[1].length > 1 ? result(t.fTest(cols[0], cols[1]).pTwoTail) : null; } },
  // Z.TEST(column, x, [sigma]): the one-tailed probability of a sample mean as large as the observed one.
  "Z.TEST": { arity: [2, 3], columnAt: (i) => i === 0, run: (a) => { const x = numberOf(a[1]); const sigma = a[2] ? numberOf(a[2]) : undefined; return x === null || numbersOf(a[0]).length < 2 ? null : result(t.zTestOneSample(numbersOf(a[0]), x, sigma ?? undefined)); } },
  // CHISQ.TEST(actual, expected): the goodness of fit of one column of counts to another.
  "CHISQ.TEST": {
    arity: [2, 2],
    run: (a) => {
      const cols = twoColumns(a);
      if (!cols || cols[0].length !== cols[1].length || cols[0].length < 2) return null;
      const chi = cols[0].reduce((sum, o, i) => sum + (o - cols[1][i]) ** 2 / cols[1][i], 0);
      return result(chiSquareRightTail(chi, cols[0].length - 1));
    },
  },
  // MATCH(value, column, [type = 1]): the place (from 1) of a value in a column. Type 0 is an exact match; 1 the largest value not above it, -1 the smallest not below it.
  MATCH: {
    arity: [2, 3],
    columnAt: (i) => i === 1,
    run: (a) => {
      const type = numberOf(a[2]) ?? 1;
      const at = positionOfValue(isColumn(a[1]) ? a[1].cells : [], valueOf(a[0]), type === 0 ? 0 : type > 0 ? -1 : 1, 1);
      return at < 0 ? null : at + 1;
    },
  },
  // XMATCH(value, column, [match mode = 0], [search mode = 1])
  XMATCH: {
    arity: [2, 4],
    columnAt: (i) => i === 1,
    run: (a) => {
      const at = positionOfValue(isColumn(a[1]) ? a[1].cells : [], valueOf(a[0]), numberOf(a[2]) ?? 0, numberOf(a[3]) ?? 1);
      return at < 0 ? null : at + 1;
    },
  },
  // INDEX(column, row): the value at a place (from 1) of a column.
  INDEX: {
    arity: [2, 2],
    columnAt: (i) => i === 0,
    run: (a) => {
      const n = positiveInt(a[1]);
      return isColumn(a[0]) && n !== null && n >= 1 && n <= a[0].cells.length ? (isBlank(a[0].cells[n - 1]) ? null : a[0].cells[n - 1]) : null;
    },
  },
  // XLOOKUP(value, lookup column, return column, [if not found], [match mode = 0], [search mode = 1])
  XLOOKUP: {
    arity: [3, 6],
    columnAt: (i) => i === 1 || i === 2,
    run: (a) => {
      if (!isColumn(a[1]) || !isColumn(a[2])) return null;
      const at = positionOfValue(a[1].cells, valueOf(a[0]), numberOf(a[4]) ?? 0, numberOf(a[5]) ?? 1);
      if (at < 0) return a.length > 3 ? valueOf(a[3]) ?? null : null;
      const v = a[2].cells[at];
      return isBlank(v) ? null : v;
    },
  },
  // LOOKUP(value, lookup column, [result column]): the last value not above it, in a column that is in order.
  LOOKUP: {
    arity: [2, 3],
    columnAt: (i) => i > 0,
    run: (a) => {
      if (!isColumn(a[1])) return null;
      const at = positionOfValue(a[1].cells, valueOf(a[0]), -1, -1);
      if (at < 0) return null;
      const out = isColumn(a[2]) ? a[2].cells[at] : a[1].cells[at];
      return isBlank(out) ? null : out;
    },
  },
  // Criteria forms: SUMIFS(sum column, column, criterion, …) and the like.
  SUMIFS: conditional((xs) => xs.reduce((sum, v) => sum + v, 0)),
  AVERAGEIFS: conditional((xs) => (xs.length === 0 ? null : s.mean(xs))),
  MINIFS: conditional((xs) => (xs.length === 0 ? null : Math.min(...xs))),
  MAXIFS: conditional((xs) => (xs.length === 0 ? null : Math.max(...xs))),
  COUNTIFS: {
    arity: [2, 254],
    columnAt: (i) => i % 2 === 0,
    run(args) {
      const pairs = criteriaPairs(args, 0);
      return pairs ? matchingRows(pairs, pairs[0].cells.length).length : null;
    },
  },
  // NPV(rate, value, value, …): values may be a column. IRR(value, …): the first value is at time 0.
  NPV: { arity: [2, 255], columnAt: (i) => i > 0, run: (a) => { const rate = numberOf(a[0]); const v = a.slice(1).flatMap(numbersOf); return rate === null || v.length === 0 ? null : result(fin.npv(rate, v)); } },
  IRR: { arity: [1, 255], run: (a) => { const v = a.flatMap(numbersOf); return v.length < 2 ? null : result(fin.irr(v)); } },
  // MIRR(values column, finance rate, reinvest rate)
  MIRR: { arity: [3, 3], columnAt: (i) => i === 0, run: (a) => { const fr = numberOf(a[1]); const rr = numberOf(a[2]); return fr === null || rr === null ? null : result(fin.mirr(numbersOf(a[0]), fr, rr)); } },
  // XNPV(rate, values column, dates column), XIRR(values column, dates column)
  XNPV: {
    arity: [3, 3],
    columnAt: (i) => i > 0,
    run: (a) => {
      const rate = numberOf(a[0]);
      const [v, days] = datedFlows(a[1], a[2]);
      return rate === null || v.length === 0 ? null : result(fin.xnpv(rate, v, days));
    },
  },
  XIRR: {
    arity: [2, 2],
    run: (a) => {
      const [v, days] = datedFlows(a[0], a[1]);
      return v.length < 2 ? null : result(fin.xirr(v, days));
    },
  },
};

// ---- lookups within a table: MATCH, XMATCH, INDEX, XLOOKUP, LOOKUP -----------------------------------------------------------------------------------
const comparable = (v: unknown): number | string | null => (isBlank(v) ? null : typeof v === "boolean" ? null : (toNumber(v) ?? text(v).toLowerCase()));

/** The position (from 0) of a value among cells. matchMode 0 exact, -1 exact or the next smaller, 1 exact or the next larger, 2 wildcard; searchMode 1 from the first, -1 from the last. */
function positionOfValue(cells: readonly unknown[], value: unknown, matchMode: number, searchMode: number): number {
  const key = comparable(value);
  if (key === null && matchMode !== 2) return -1;
  const order = Array.from({ length: cells.length }, (_, i) => (searchMode < 0 ? cells.length - 1 - i : i));
  if (matchMode === 2) {
    const re = wildcardToRegex(text(value));
    const hit = order.find((i) => re.test(text(cells[i])));
    return hit ?? -1;
  }
  const exact = order.find((i) => comparable(cells[i]) === key);
  if (exact !== undefined || matchMode === 0) return exact ?? -1;
  // the nearest smaller (or larger) number or word
  let best = -1;
  let bestKey: number | string | null = null;
  for (const i of order) {
    const c = comparable(cells[i]);
    if (c === null || typeof c !== typeof key) continue;
    const beyond = matchMode < 0 ? c < key! : c > key!;
    if (!beyond) continue;
    if (bestKey === null || (matchMode < 0 ? c > bestKey : c < bestKey)) {
      best = i;
      bestKey = c;
    }
  }
  return best;
}

const positiveInt = (a: ColumnArg | undefined): number | null => {
  const n = numberOf(a);
  return n === null ? null : Math.trunc(n);
};

/** The cash flows and the day number of each, for the rows that have both a number and a date. */
function datedFlows(values: ColumnArg | undefined, dates: ColumnArg | undefined): [number[], number[]] {
  if (!isColumn(values) || !isColumn(dates)) return [[], []];
  const v: number[] = [];
  const days: number[] = [];
  const n = Math.min(values.cells.length, dates.cells.length);
  for (let i = 0; i < n; i++) {
    const amount = toNumber(values.cells[i]);
    const ms = toMs(dates.cells[i]);
    if (amount !== null && ms !== null) {
      v.push(amount);
      days.push(Math.floor(ms / 86_400_000));
    }
  }
  return [v, days];
}

/** Excel's own names for functions the engine already has, or which are the same with another spelling. */
export const COLUMN_ALIASES: Record<string, string> = {
  "STDEV.S": "STDEV",
  "STDEV.P": "STDEVP",
  "VAR.S": "VAR",
  "VAR.P": "VARP",
  "PERCENTILE.INC": "PERCENTILE",
  QUARTILE: "QUARTILE.INC",
  COVAR: "COVARIANCE.P",
  FORECAST: "FORECAST.LINEAR",
  TTEST: "T.TEST",
  FTEST: "F.TEST",
  ZTEST: "Z.TEST",
  CHITEST: "CHISQ.TEST",
  "STDEV.A": "STDEV",
  COUNTUNIQUE: "DISTINCTCOUNT",
};
void finite;
