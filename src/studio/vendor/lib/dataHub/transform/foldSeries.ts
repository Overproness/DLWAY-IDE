// The time-series tools written as SQL, so a recipe that uses them still runs inside DuckDB on a table too big for the browser's memory: Lag / Lead, Rolling window (the last N values)
// and Difference. Each gives the same table as the step in memory (lib/ml/preprocessing/transforms/timeseries/lagLead.ts, timeseries/rollingWindow.ts, analysis/timeSeriesTools.ts);
// live proof in __tests__/live/seriesFold.live.test.ts.
//
// What they rely on, and what makes one refuse (the step then runs in memory, as with every folder):
//  - the rows' own order is a number taken once, `row_number() OVER ()`, as for the folders of foldWrangle.ts: the series is read in the order of the table;
//  - the columns are number columns; a column of text that reads as numbers is read differently in memory, so a step that names one stays in memory;
//  - a decimal column that holds NaN or an infinity stays in memory: there those are numbers that carry through the sums, in SQL they would have to be left out;
//  - the Rolling window that is a span of time (7 days, 12 hours) stays in memory: its dates are text in layouts of their own.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import { describe, numberOf, numberTargets, numbered, text, type Described, type Folder, type Params } from "./foldWrangle";

/** The names the folders here give to their own columns: a table that has one of them is left to the step in memory. */
const RESERVED = /^_(rn|[dvk]\d+_\d+)$/;

/** True when no decimal column among `columns` holds NaN or an infinity (a whole-number column cannot). */
async function allFinite(engine: EngineHandle, fromSql: string, d: Described, columns: readonly string[]): Promise<boolean> {
  const floating = columns.filter((c) => d.kinds[c]?.floating);
  if (floating.length === 0) return true;
  const any = floating.map((c) => `NOT isfinite(${quoteIdent(c)})`).join(" OR ");
  const found = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${any}`);
  return Number(found.rows[0]?.[0] ?? 0) === 0;
}

/** A number written so that reading it back gives the same double. */
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;

/** The columns the step names (an empty list: none named). Null when the list holds anything but column names. */
function chosenColumns(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((c) => typeof c !== "string" || c === "")) return null;
  return value as string[];
}

/** The number columns a step works on, with a name for each new column, or null to leave the step in memory. */
async function targetsOf(step: { params: unknown }, fromSql: string, engine: EngineHandle, nameOf: (column: string) => string) {
  const p = step.params as Params;
  const chosen = chosenColumns(p.columns);
  if (chosen === null) return null;
  const d = await describe(engine, fromSql);
  if (d.names.some((n) => RESERVED.test(n))) return null;
  const targets = numberTargets(d, chosen);
  if (targets === null) return null;
  const made = targets.map(nameOf);
  // Two columns of one name would be two columns of one name: the step in memory does that, SQL cannot.
  if (made.some((n, i) => d.names.includes(n) || made.indexOf(n) !== i)) return null;
  return { p, d, targets, made };
}

const rowCount = async (engine: EngineHandle, fromSql: string): Promise<number> => Number((await engine.query(`SELECT count(*) FROM (${fromSql})`)).rows[0]?.[0] ?? 0);

// ---- Lag / Lead --------------------------------------------------------------------------------------------------------------------------

const foldLagLead: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const periods = p.periods === undefined || p.periods === null ? 1 : p.periods;
  if (typeof periods !== "number" || !Number.isInteger(periods) || Math.abs(periods) > 1e9) return null;
  const fill = p.fillValue === undefined || p.fillValue === null ? null : p.fillValue;
  if (fill !== null && (typeof fill !== "number" || !Number.isFinite(fill))) return null;
  const label = periods >= 0 ? `lag_${periods}` : `lead_${Math.abs(periods)}`;
  const t = await targetsOf(step, fromSql, engine, (c) => `${c}_${label}`);
  if (!t) return null;
  // A fraction cannot go into a whole-number column the way it does in memory (there it simply sits among the whole numbers).
  if (fill !== null && !Number.isInteger(fill) && t.targets.some((c) => !t.d.kinds[c]?.floating)) return null;
  if (fill !== null && Math.abs(fill) > 9e15) return null;
  if (t.targets.length === 0 || (await rowCount(engine, fromSql)) <= 1) return { sql: `SELECT * FROM (${fromSql})` };
  // The gap is the fill as the column's own kind of number: a double for a decimal column, a whole number for the others (a fraction was refused above).
  const gapFor = (column: string): string => (fill === null ? "NULL" : t.d.kinds[column]?.floating ? dbl(fill) : String(fill));
  const shift = (column: string): string => {
    const c = quoteIdent(column);
    const gap = gapFor(column);
    if (periods === 0) return c;
    if (periods > 0) return `(CASE WHEN _rn > ${periods} THEN lag(${c}, ${periods}) OVER (ORDER BY _rn) ELSE ${gap} END)`;
    return `(CASE WHEN _rn <= count(*) OVER () - ${-periods} THEN lead(${c}, ${-periods}) OVER (ORDER BY _rn) ELSE ${gap} END)`;
  };
  const added = t.targets.map((c, i) => `${shift(c)} AS ${quoteIdent(t.made[i])}`);
  return { sql: `SELECT * EXCLUDE (_rn), ${added.join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn` };
};

// ---- Rolling window ----------------------------------------------------------------------------------------------------------------------

const ROLLING = ["mean", "sum", "std", "min", "max", "count", "median"];

const foldRollingWindow: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  if (p.windowBy === "time") return null;
  const fn = p.fn === undefined || p.fn === null ? "mean" : p.fn;
  if (typeof fn !== "string" || !ROLLING.includes(fn)) return null;
  const window = p.window === undefined || p.window === null ? 3 : p.window;
  if (typeof window !== "number" || !Number.isInteger(window) || window < 1 || window > 1e9) return null;
  const minPeriods = p.minPeriods === undefined || p.minPeriods === null ? 1 : p.minPeriods;
  if (typeof minPeriods !== "number" || !Number.isFinite(minPeriods) || minPeriods < 1) return null;
  const t = await targetsOf(step, fromSql, engine, (c) => `${c}_rolling_${window}_${fn}`);
  if (!t) return null;
  if (t.targets.length === 0 || (await rowCount(engine, fromSql)) <= 1) return { sql: `SELECT * FROM (${fromSql})` };
  if (!(await allFinite(engine, fromSql, t.d, t.targets))) return null;
  // The window holds the last N *numbers*: an empty cell takes no place in it, and a row whose own cell is empty gets what the window held at that point. So each row is given how many
  // numbers there have been up to it (_k), and the window is the numbers from _k − N + 1 to _k, which an empty cell shares with the number before it.
  const counted = t.targets.map((c, i) => `CAST(${quoteIdent(c)} AS DOUBLE) AS _v0_${i}`);
  const level = `SELECT *, ${t.targets.map((_, i) => `count(_v0_${i}) OVER (ORDER BY _rn ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS _k0_${i}`).join(", ")} FROM (SELECT *, ${counted.join(", ")} FROM (${numbered(fromSql)}))`;
  const rolled = (i: number): string => {
    const v = `_v0_${i}`;
    const frame = `OVER (ORDER BY _k0_${i} RANGE BETWEEN ${window - 1} PRECEDING AND CURRENT ROW)`;
    const n = `count(${v}) ${frame}`;
    const value =
      fn === "mean" ? `avg(${v}) ${frame}`
      : fn === "sum" ? `sum(${v}) ${frame}`
      : fn === "min" ? `min(${v}) ${frame}`
      : fn === "max" ? `max(${v}) ${frame}`
      : fn === "count" ? `CAST(${n} AS DOUBLE)`
      : fn === "median" ? `quantile_cont(${v}, 0.5) ${frame}`
      // One number has no spread to speak of: the step in memory gives 0 for it.
      : `(CASE WHEN ${n} = 1 THEN CAST(0 AS DOUBLE) ELSE stddev_samp(${v}) ${frame} END)`;
    return `(CASE WHEN ${n} < ${minPeriods} THEN NULL ELSE ${value} END)`;
  };
  const added = t.targets.map((_, i) => `${rolled(i)} AS ${quoteIdent(t.made[i])}`);
  const keep = t.d.names.map(quoteIdent);
  return { sql: `SELECT ${[...keep, ...added].join(", ")} FROM (${level}) ORDER BY _rn` };
};

// ---- Difference --------------------------------------------------------------------------------------------------------------------------

const foldDifference: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const order = Math.max(1, Math.min(3, Math.trunc(numberOf(p.order, 1))));
  const seasonal = Math.max(0, Math.trunc(numberOf(p.seasonalPeriod, 0)));
  if (seasonal > 1e9) return null;
  const suffix = text(p.suffix, "_diff");
  const chosen = chosenColumns(p.columns);
  if (chosen === null) return null;
  const d = await describe(engine, fromSql);
  if (d.names.some((n) => RESERVED.test(n))) return null;
  // The columns are taken in the order they were chosen (in the table's order when none were); a column that is not there, or not a number column, is for the step in memory to say.
  const isNumber = (n: string): boolean => d.kinds[n]?.kind === "number" || d.kinds[n]?.kind === "integer";
  const targets = chosen.length > 0 ? [...chosen] : d.names.filter(isNumber);
  if (new Set(targets).size !== targets.length) return null;
  if (targets.some((n) => !d.names.includes(n) || !isNumber(n))) return null;
  if (!(await allFinite(engine, fromSql, d, targets))) return null;
  const made = targets.map((n) => `${n}${suffix}`);
  // A new column that has a column's name takes its place, at the end of the table.
  const kept = d.names.filter((n) => !made.includes(n));
  const lags = [...(seasonal > 0 ? [seasonal] : []), ...Array.from({ length: order }, () => 1)];
  let level = `SELECT *, ${targets.map((n, i) => `CAST(${quoteIdent(n)} AS DOUBLE) AS _d0_${i}`).join(", ")} FROM (${numbered(fromSql)})`;
  lags.forEach((lag, k) => {
    // The first values have nothing `lag` rows back, and an empty cell makes the difference empty: both are what a subtraction with NULL gives.
    level = `SELECT *, ${targets.map((_, i) => `(_d${k}_${i} - lag(_d${k}_${i}, ${lag}) OVER (ORDER BY _rn)) AS _d${k + 1}_${i}`).join(", ")} FROM (${level})`;
  });
  const out = [...kept.map(quoteIdent), ...made.map((name, i) => `_d${lags.length}_${i} AS ${quoteIdent(name)}`)];
  return { sql: `SELECT ${out.join(", ")} FROM (${level}) ORDER BY _rn` };
};

export const SERIES_FOLDERS: Record<string, Folder> = {
  "lag-lead": foldLagLead,
  "rolling-window": foldRollingWindow,
  "difference-series": foldDifference,
};
