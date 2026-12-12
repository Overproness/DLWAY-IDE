// The steps that learn from the data written as SQL, so a recipe that uses them still runs inside DuckDB on a table too big for the browser's memory: Missing value imputation (statistic),
// Z-score standardization, Min-max scaling, Outlier clipping (winsorize), Percentile flag, Ordinal encoding, Frequency encoding, One-hot encoding and Rare label grouping. Each gives the same
// table as the step in memory (lib/ml/preprocessing/transforms/cleaning/imputeStatistic.ts, scaling/zScore.ts, scaling/minMaxScale.ts, cleaning/winsorize.ts, cleaning/percentileFlag.ts,
// encoding/ordinalEncode.ts, encoding/frequencyEncode.ts, encoding/oneHotEncode.ts, encoding/rareGrouping.ts); live proof in __tests__/live/fitFold.live.test.ts.
//
// How a step that learns from the data folds (the answer for plan 19 P "fit on the train rows"): the folder asks the engine what the step would have learned (a mean, the bounds of a
// percentile, the categories and their counts), from the rows the step in memory learns from, then writes the step as SQL with what it learned inside it. The rows it learns from are
// those of the "split" column marked train (trainRowsOf in lib/ml/preprocessing/trainRows.ts: the same reading of the column, taken from the values the table holds), or every row
// when there is no such column, no train row, or every row is train. A table with a split gets the same result as the step in memory, and nothing of the validation and test rows is
// learned. Medians and percentiles are worked out from the sorted numbers themselves (the positions the step uses, read from the engine, and the step's own arithmetic), so they are the
// same doubles; a mean and a standard deviation come from the engine's own sums, which agree with the step's running (Welford) sums to the last digits (1e-9 relative is checked).
//
// What the step learned also comes back, as the step's own fit() returns it (`state` of the FoldResult), and a folder given such a state (`given`) writes it into the SQL instead of learning
// again: the numbers a pipeline keeps in `fittedStates` (the Deployment bundle, a second run of a flow, validation and test rows) are then those of a step that ran in the engine
// (lib/dataHub/transform/fitOnEngine.ts); live proof in __tests__/live/fittedStates.live.test.ts.
//
// What makes one refuse (the step then runs in memory, as with every folder):
//  - a decimal column that holds NaN or an infinity: in memory those are numbers that carry through the sums, in SQL they would have to be left out;
//  - a text column chosen for a step that reads numbers, or the other way round, and any column kind the step reads differently in memory (dates);
//  - a category named like a property every JavaScript object has (`constructor`, `toString`, ...): the step in memory looks the value up in an object, which answers for them;
//  - more than 1,000 categories in one column (the mapping is written into the SQL), more than 500 indicator columns from one step, an indicator column named like a column that is there,
//    a true/false column that has rare values (the word would sit among true and false), and a one-hot step told to stop on a category the train rows do not have while the table has one;
//  - a column named like a property every JavaScript object has (the step in memory keeps what it learned in an object by column name);
//  - a mean, median or mode of a column with no numbers is left as it was (as in memory);
//  - the first-seen order the mode breaks ties by is the rows' own order, `row_number() OVER ()`, as for the folders of foldWrangle.ts.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import { isTrainValue, SPLIT_COLUMN } from "../../ml/preprocessing/trainRows";
import { describe, numberTargets, numeric, numbered, type Described, type Folder, type Params } from "./foldWrangle";

/** A number written so that reading it back gives the same double. */
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;

const MAX_CATEGORIES = 1000;
const MAX_SPLIT_VALUES = 10_000;
/** The names every JavaScript object answers to: a value called one of them is looked up differently in memory (`"constructor" in {}` is true). */
const INHERITED = new Set([...Object.getOwnPropertyNames(Object.prototype), "__proto__"]);

const RESERVED = /^_rn$/;

const one = async (engine: EngineHandle, sql: string): Promise<unknown[]> => (await engine.query(sql)).rows[0] ?? [];

/** The columns a step may not touch because the folders use the name `_rn`: a table that has it stays with the step in memory. */
const reservedIn = (d: Described): boolean => d.names.some((n) => RESERVED.test(n));

/** True when no decimal column among `columns` holds NaN or an infinity (a whole-number column cannot). */
async function allFinite(engine: EngineHandle, fromSql: string, d: Described, columns: readonly string[]): Promise<boolean> {
  const floating = columns.filter((c) => d.kinds[c]?.floating);
  if (floating.length === 0) return true;
  const any = floating.map((c) => `NOT isfinite(${quoteIdent(c)})`).join(" OR ");
  return Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${any}`))[0] ?? 0) === 0;
}

/**
 * The condition that picks the rows a step learns from, as an SQL text to put after WHERE: "" when it learns from every row. Null when it cannot be told (too many different values
 * in the split column). The split column is read as the step in memory reads it: a text column called `split`, whose train cells are the words `isTrainValue` says.
 */
async function learnFrom(engine: EngineHandle, fromSql: string, d: Described): Promise<string | null> {
  if (!d.names.includes(SPLIT_COLUMN) || d.types[SPLIT_COLUMN] !== "VARCHAR") return "";
  const column = quoteIdent(SPLIT_COLUMN);
  const found = await engine.query(`SELECT DISTINCT ${column} FROM (${fromSql}) WHERE ${column} IS NOT NULL LIMIT ${MAX_SPLIT_VALUES + 1}`);
  if (found.rows.length > MAX_SPLIT_VALUES) return null;
  const train = found.rows.map((r) => r[0]).filter(isTrainValue) as string[];
  if (train.length === 0) return "";
  const condition = `${column} IN (${train.map(quoteLiteral).join(", ")})`;
  const counted = await one(engine, `SELECT count(*), count(*) FILTER (WHERE ${condition}) FROM (${fromSql})`);
  const [total, trained] = [Number(counted[0] ?? 0), Number(counted[1] ?? 0)];
  // Nothing to leave out: no train rows, or every row is one.
  return trained === 0 || trained === total ? "" : condition;
}

const where = (condition: string): string => (condition === "" ? "" : ` WHERE ${condition}`);

/** What the run says when a step learned from the train rows of a split table (the line the step in memory's run puts first): nothing when it learned from every row. */
async function trainNote(engine: EngineHandle, fromSql: string, condition: string): Promise<string[]> {
  if (condition === "") return [];
  const counted = await one(engine, `SELECT count(*), count(*) FILTER (WHERE ${condition}) FROM (${fromSql})`);
  return [`Fitted on the ${Number(counted[1] ?? 0).toLocaleString()} train rows (of ${Number(counted[0] ?? 0).toLocaleString()}), applied to all of them`];
}

/** The chosen columns of a step (an empty list: none named). Null when the list holds anything but column names. */
function chosen(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((c) => typeof c !== "string" || c === "")) return null;
  return value as string[];
}

/** A table of these numbers goes through the step as the engine reads it (no NaN, no infinity) and has no column named like the folders' own. */
async function numbersOk(engine: EngineHandle, fromSql: string, d: Described, columns: readonly string[]): Promise<boolean> {
  return !reservedIn(d) && (await allFinite(engine, fromSql, d, columns));
}

/** The sorted numbers at some positions (0-based) among the numbers a column holds in the rows the step learns from. */
async function sortedAt(engine: EngineHandle, fromSql: string, condition: string, column: string, d: Described, positions: number[]): Promise<Map<number, number> | null> {
  const x = numeric(column, d.kinds[column]);
  if (x === null) return null;
  const wanted = [...new Set(positions)];
  const found = await engine.query(
    `SELECT r, v FROM (SELECT row_number() OVER (ORDER BY v) AS r, v FROM (SELECT ${x} AS v FROM (${fromSql})${where(condition)}) WHERE v IS NOT NULL) WHERE r IN (${wanted.map((p) => p + 1).join(", ")})`,
  );
  const out = new Map<number, number>();
  for (const row of found.rows) out.set(Number(row[0]) - 1, Number(row[1]));
  return wanted.every((p) => out.has(p)) ? out : null;
}

/** The percentile the steps use (linear between the two nearest sorted numbers: the step's own arithmetic on the numbers the engine read). Null when it cannot be told. */
async function percentile(engine: EngineHandle, fromSql: string, condition: string, column: string, d: Described, counts: number, fractions: number[]): Promise<number[] | null> {
  if (counts === 0 || fractions.some((p) => !Number.isFinite(p) || p < 0 || p > 1)) return null;
  const spots = fractions.map((p) => {
    const index = p * (counts - 1);
    return { lo: Math.floor(index), hi: Math.ceil(index), index };
  });
  const sorted = await sortedAt(engine, fromSql, condition, column, d, spots.flatMap((s) => [s.lo, s.hi]));
  if (!sorted) return null;
  return spots.map((s) => (s.lo === s.hi ? sorted.get(s.lo)! : sorted.get(s.lo)! + (sorted.get(s.hi)! - sorted.get(s.lo)!) * (s.index - s.lo)));
}

/** How many numbers a column holds among the rows the step learns from. */
async function numbersIn(engine: EngineHandle, fromSql: string, condition: string, column: string, d: Described): Promise<number> {
  const x = numeric(column, d.kinds[column]);
  if (x === null) return 0;
  return Number((await one(engine, `SELECT count(${x}) FROM (${fromSql})${where(condition)}`))[0] ?? 0);
}

/** `SELECT` with the target columns replaced by the given expressions, the others as they are. */
const replacing = (d: Described, fromSql: string, expressions: Map<string, string>): string => `SELECT ${d.names.map((n) => (expressions.has(n) ? `${expressions.get(n)} AS ${quoteIdent(n)}` : quoteIdent(n))).join(", ")} FROM (${fromSql})`;

const cast = (column: string): string => `CAST(${quoteIdent(column)} AS DOUBLE)`;

/** A property a fitted state holds for a column, read only when it is the state's own (a column called `constructor` is not looked up on the prototype). */
const own = <T>(record: unknown, column: string): T | undefined => (record && typeof record === "object" && Object.hasOwn(record, column) ? (record as Record<string, T>)[column] : undefined);
const recordOf = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
/** What `given` holds under a name, as an object: null when a state was given and holds nothing there (it is not this step's state), undefined when nothing was given. */
function givenRecord(given: Record<string, unknown> | undefined, key: string): Record<string, unknown> | null | undefined {
  if (given === undefined) return undefined;
  return recordOf(given[key]);
}

// ---- Z-score standardization --------------------------------------------------------------------------------------------------------------

const foldZScore: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || targets.includes("__proto__") || !(await numbersOk(engine, fromSql, d, targets))) return null;
  let learned = givenRecord(given, "params");
  if (learned === null) return null;
  if (learned === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    const withMean = (p.withMean ?? true) ? true : false;
    const withStd = (p.withStd ?? true) ? true : false;
    learned = {};
    for (const column of targets) {
      const x = cast(column);
      const stats = await one(engine, `SELECT count(${x}), avg(${x}), stddev_samp(${x}), min(${x}), max(${x}) FROM (${fromSql})${where(condition)}`);
      const n = Number(stats[0] ?? 0);
      if (n === 0) continue;
      const [mean, std, low, high] = [Number(stats[1]), Number(stats[2]), Number(stats[3]), Number(stats[4])];
      // The step's std is exactly 0 for a constant column (and for one number): then it divides by 1.
      const zero = n <= 1 || low === high;
      learned[column] = { mean: withMean ? mean : 0, std: withStd ? (zero ? 1 : std) : 1, zeroVariance: withStd && zero };
    }
  }
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const l = own<{ mean: number; std: number }>(learned, column);
    if (!l) continue;
    if (!Number.isFinite(l.mean) || !Number.isFinite(l.std) || l.std === 0) return null;
    expressions.set(column, `((${cast(column)} - ${dbl(l.mean)}) / ${dbl(l.std)})`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { params: learned } };
};

// ---- Min-max scaling ----------------------------------------------------------------------------------------------------------------------

const foldMinMax: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const [low, high] = [p.targetMin ?? 0, p.targetMax ?? 1];
  if (typeof low !== "number" || typeof high !== "number" || !Number.isFinite(low) || !Number.isFinite(high)) return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || targets.includes("__proto__") || !(await numbersOk(engine, fromSql, d, targets))) return null;
  let learned = givenRecord(given, "bounds");
  if (learned === null) return null;
  if (learned === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    learned = {};
    for (const column of targets) {
      const x = cast(column);
      const stats = await one(engine, `SELECT count(${x}), min(${x}), max(${x}) FROM (${fromSql})${where(condition)}`);
      if (Number(stats[0] ?? 0) === 0) continue;
      learned[column] = { min: Number(stats[1]), max: Number(stats[2]), targetMin: low, targetMax: high };
    }
  }
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const b = own<{ min: number; max: number; targetMin: number; targetMax: number }>(learned, column);
    if (!b) continue;
    const range = b.max - b.min;
    if (!Number.isFinite(range) || !Number.isFinite(b.targetMin) || !Number.isFinite(b.targetMax)) return null;
    const x = cast(column);
    // The step's own arithmetic, in the same order, on the same doubles.
    expressions.set(column, range === 0 ? `(CASE WHEN ${x} IS NULL THEN NULL ELSE ${dbl(b.targetMin)} END)` : `(((${x} - ${dbl(b.min)}) / ${dbl(range)}) * ${dbl(b.targetMax - b.targetMin)} + ${dbl(b.targetMin)})`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { bounds: learned } };
};

// ---- Outlier clipping (winsorize) ---------------------------------------------------------------------------------------------------------

const foldWinsorize: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const [lowerP, upperP] = [p.lowerPercentile, p.upperPercentile];
  if (typeof lowerP !== "number" || typeof upperP !== "number") return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || targets.includes("__proto__") || !(await numbersOk(engine, fromSql, d, targets))) return null;
  let learned = givenRecord(given, "clips");
  if (learned === null) return null;
  if (learned === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    learned = {};
    for (const column of targets) {
      const n = await numbersIn(engine, fromSql, condition, column, d);
      if (n === 0) continue;
      const bounds = await percentile(engine, fromSql, condition, column, d, n, [lowerP, upperP]);
      if (!bounds) return null;
      learned[column] = { lower: bounds[0], upper: bounds[1] };
    }
  }
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const clip = own<{ lower: number; upper: number }>(learned, column);
    if (!clip) continue;
    if (!Number.isFinite(clip.lower) || !Number.isFinite(clip.upper)) return null;
    const x = cast(column);
    expressions.set(column, `(CASE WHEN ${x} IS NULL THEN NULL WHEN ${x} < ${dbl(clip.lower)} THEN ${dbl(clip.lower)} WHEN ${x} > ${dbl(clip.upper)} THEN ${dbl(clip.upper)} ELSE ${x} END)`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { clips: learned } };
};

// ---- Percentile flag ----------------------------------------------------------------------------------------------------------------------

const foldPercentileFlag: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const column = typeof p.column === "string" ? p.column : "";
  if (column === "") return null;
  const asked = p.cutoffs;
  if (asked !== undefined && asked !== null && (!Array.isArray(asked) || asked.some((c) => typeof c !== "number"))) return null;
  const cutoffs = Array.isArray(asked) && asked.length > 0 ? [...(asked as number[])].sort((a, b) => a - b) : [0.25, 0.75];
  const givenLabels = p.labels;
  if (givenLabels !== undefined && givenLabels !== null && (!Array.isArray(givenLabels) || givenLabels.some((l) => typeof l !== "string"))) return null;
  const labelList = (Array.isArray(givenLabels) ? givenLabels : []) as string[];
  // The step's own check, which counts the cut points as they were given: some labels, and not as many as they ask for.
  if (labelList.length > 0 && labelList.length !== (Array.isArray(asked) ? asked.length : 2) + 1) return null;
  const labels = labelList.length === cutoffs.length + 1 ? labelList : Array.from({ length: cutoffs.length + 1 }, (_, i) => `bucket_${i}`);
  const outputRaw = p.outputColumn;
  if (outputRaw !== undefined && outputRaw !== null && typeof outputRaw !== "string") return null;
  const outputName = (typeof outputRaw === "string" ? outputRaw.trim() : "") || `${column}_percentile_flag`;

  const d = await describe(engine, fromSql);
  if (!d.names.includes(column) || numeric(column, d.kinds[column]) === null || !(await numbersOk(engine, fromSql, d, [column]))) return null;
  let boundaries: number[];
  if (given !== undefined) {
    if (!Array.isArray(given.boundaries) || given.boundaries.some((b) => typeof b !== "number" || !Number.isFinite(b)) || (given.boundaries.length !== 0 && given.boundaries.length !== cutoffs.length)) return null;
    boundaries = given.boundaries as number[];
  } else {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    const n = await numbersIn(engine, fromSql, condition, column, d);
    // No numbers to learn from: the step leaves the table as it is.
    const found = n === 0 ? [] : await percentile(engine, fromSql, condition, column, d, n, cutoffs);
    if (!found) return null;
    boundaries = found;
  }
  const state = { column, boundaries, labels, outputColumn: outputName };
  if (boundaries.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state };
  const x = cast(column);
  // The bucket is how many bounds the number reaches; the bounds never go down, so the last one reached names it.
  const reached = boundaries.map((b, i) => `WHEN ${x} >= ${dbl(b)} THEN ${quoteLiteral(labels[i + 1])}`).reverse();
  const flag = `(CASE WHEN ${x} IS NULL THEN NULL ${reached.join(" ")} ELSE ${quoteLiteral(labels[0])} END) AS ${quoteIdent(outputName)}`;
  return { sql: d.names.includes(outputName) ? `SELECT ${d.names.map((nm) => (nm === outputName ? flag : quoteIdent(nm))).join(", ")} FROM (${fromSql})` : `SELECT *, ${flag} FROM (${fromSql})`, state };
};

// ---- Missing value imputation (statistic) -------------------------------------------------------------------------------------------------

type Strategy = "mean" | "median" | "mode";
const STRATEGIES = new Set(["mean", "median", "mode"]);

const foldImputeStatistic: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (reservedIn(d)) return null;
  const kindOf = (column: string): "number" | "text" | "boolean" | "other" => {
    const kind = d.kinds[column];
    if (!kind) return "other";
    return kind.kind === "number" || kind.kind === "integer" ? "number" : kind.kind === "text" ? "text" : kind.kind === "boolean" ? "boolean" : "other";
  };
  const eligible = (column: string, strategy: Strategy | undefined): boolean => (strategy === "mode" ? ["number", "text", "boolean"].includes(kindOf(column)) : kindOf(column) === "number");

  const plan: { column: string; strategy: Strategy }[] = [];
  const perColumn = p.columnStrategies;
  const stateStrategy = perColumn !== undefined ? "per-column methods" : (p.strategy as string);
  if (perColumn !== undefined) {
    if (!perColumn || typeof perColumn !== "object" || Array.isArray(perColumn)) return null;
    const entries = Object.entries(perColumn as Record<string, unknown>);
    // The step says "choose a method" when there is none for any column, and stops when a column is gone or cannot take its method.
    if (entries.length === 0 || entries.some(([column, strategy]) => !STRATEGIES.has(strategy as string) || !d.names.includes(column) || !eligible(column, strategy as Strategy))) return null;
    for (const column of d.names) if (Object.hasOwn(perColumn, column)) plan.push({ column, strategy: (perColumn as Record<string, Strategy>)[column] });
  } else {
    const strategy = p.strategy as Strategy | undefined;
    if (!strategy || !STRATEGIES.has(strategy)) return null;
    const columns = chosen(p.columns);
    if (columns === null) return null;
    // Left to every column of a kind the step reads the same way: a column of another kind (a date) is read differently in memory, so the table must not have one.
    if (columns.length === 0 && strategy === "mode" && d.names.some((n) => kindOf(n) === "other")) return null;
    for (const column of d.names) if ((columns.length === 0 || columns.includes(column)) && eligible(column, strategy)) plan.push({ column, strategy });
  }
  if (plan.some((t) => t.column === "__proto__")) return null;
  if (plan.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state: { fillValues: {}, strategy: stateStrategy } };

  const numberColumns = plan.map((t) => t.column).filter((c) => kindOf(c) === "number");
  if (!(await allFinite(engine, fromSql, d, numberColumns))) return null;
  let fills = givenRecord(given, "fillValues");
  if (fills === null) return null;
  // The text a mode of a number column is written with (the engine's own, so a number past what a double holds is not rounded).
  const exact = new Map<string, string>();
  if (fills === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    fills = {};
    for (const { column, strategy } of plan) {
      const ident = quoteIdent(column);
      if (strategy === "mode") {
        // The value most often seen among the rows it learns from; of equal counts, the one seen first.
        const found = await engine.query(
          `SELECT v FROM (SELECT ${ident} AS v, count(*) AS c, min(_rn) AS f FROM (${numbered(fromSql)})${where(condition)}${condition === "" ? " WHERE" : " AND"} ${ident} IS NOT NULL GROUP BY ${ident}) ORDER BY c DESC, f ASC LIMIT 1`,
        );
        if (found.rows.length === 0) continue;
        const v = found.rows[0][0];
        if (kindOf(column) === "text") fills[column] = String(v);
        else if (kindOf(column) === "boolean") fills[column] = v === true || v === "true";
        else {
          exact.set(column, String(v));
          fills[column] = Number(v);
        }
      } else {
        const n = await numbersIn(engine, fromSql, condition, column, d);
        if (n === 0) continue;
        if (strategy === "mean") {
          const mean = Number((await one(engine, `SELECT avg(${cast(column)}) FROM (${fromSql})${where(condition)}`))[0]);
          if (!Number.isFinite(mean)) return null;
          fills[column] = mean;
        } else {
          const mid = n >> 1;
          const sorted = await sortedAt(engine, fromSql, condition, column, d, n % 2 === 0 ? [mid - 1, mid] : [mid]);
          if (!sorted) return null;
          fills[column] = n % 2 === 0 ? (sorted.get(mid - 1)! + sorted.get(mid)!) / 2 : sorted.get(mid)!;
        }
      }
    }
  }
  const expressions = new Map<string, string>();
  for (const { column, strategy } of plan) {
    const v = own<number | string | boolean>(fills, column);
    if (v === undefined) continue;
    const ident = quoteIdent(column);
    let fill: string;
    if (strategy === "mode") {
      if (kindOf(column) === "text") fill = quoteLiteral(String(v));
      else if (kindOf(column) === "boolean") fill = v === true || v === "true" ? "TRUE" : "FALSE";
      else fill = `CAST(${quoteLiteral(exact.get(column) ?? String(v))} AS ${d.types[column]})`;
    } else {
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      fill = dbl(v);
    }
    // A number column that is filled becomes a decimal column (the fill is a decimal in general); the other kinds keep their own.
    expressions.set(column, `COALESCE(${kindOf(column) === "number" && strategy !== "mode" ? cast(column) : ident}, ${fill})`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { fillValues: fills, strategy: stateStrategy } };
};

// ---- Ordinal and frequency encoding -------------------------------------------------------------------------------------------------------

/** The columns of text and true / false an encoder works on (the chosen ones, or every one). Null when a chosen column is of another kind. */
function categoryTargets(d: Described, columns: string[]): string[] | null {
  const kindOk = (n: string) => d.kinds[n]?.kind === "text" || d.kinds[n]?.kind === "boolean";
  const present = columns.filter((n) => d.names.includes(n));
  if (present.some((n) => !kindOk(n))) return null;
  return d.names.filter((n) => (columns.length > 0 ? present.includes(n) : kindOk(n)));
}

/** A cell as the step's `String(v)` writes it. */
const asText = (column: string): string => `CAST(${quoteIdent(column)} AS VARCHAR)`;

/** The categories of a column (as String(v) writes them) with how many cells hold each, among the rows the step learns from; and every category the whole column holds. Null for too many. */
async function categoriesOf(engine: EngineHandle, fromSql: string, condition: string, column: string): Promise<{ learned: { value: string; count: number }[]; everything: string[] } | null> {
  const t = asText(column);
  const learned = await engine.query(`SELECT ${t} AS v, count(*) AS c FROM (${fromSql})${where(condition)}${condition === "" ? " WHERE" : " AND"} ${quoteIdent(column)} IS NOT NULL GROUP BY 1 LIMIT ${MAX_CATEGORIES + 1}`);
  if (learned.rows.length > MAX_CATEGORIES) return null;
  let everything = learned.rows.map((r) => String(r[0]));
  if (condition !== "") {
    const all = await engine.query(`SELECT DISTINCT ${t} FROM (${fromSql}) WHERE ${quoteIdent(column)} IS NOT NULL LIMIT ${MAX_CATEGORIES + 1}`);
    if (all.rows.length > MAX_CATEGORIES) return null;
    everything = all.rows.map((r) => String(r[0]));
  }
  if (everything.some((v) => INHERITED.has(v))) return null;
  return { learned: learned.rows.map((r) => ({ value: String(r[0]), count: Number(r[1]) })), everything };
}

const foldOrdinalEncode: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const unknown = given !== undefined ? given.unknownValue : (p.unknownValue ?? -1);
  if (typeof unknown !== "number" || !Number.isFinite(unknown)) return null;
  const ordered = p.ordered;
  if (ordered !== undefined && ordered !== null && (typeof ordered !== "object" || Array.isArray(ordered) || Object.values(ordered as object).some((l) => !Array.isArray(l) || l.some((c) => typeof c !== "string")))) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d)) return null;
  // A column named like a property of every object would be looked up in the step's list of orders as that property.
  if ((ordered || given !== undefined) && targets.some((n) => INHERITED.has(n))) return null;
  let mapping = givenRecord(given, "mapping");
  if (mapping === null) return null;
  if (mapping === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    mapping = {};
    for (const column of targets) {
      const found = await categoriesOf(engine, fromSql, condition, column);
      if (!found) return null;
      const given_ = (ordered as Record<string, string[]> | undefined | null) && Object.hasOwn(ordered as object, column) ? (ordered as Record<string, string[]>)[column] : undefined;
      // The step's own mapping: the categories in the order of JavaScript's sort (or the order given), each its place; a name given twice keeps the later place.
      const categories = given_ ?? [...new Set(found.learned.map((c) => c.value))].sort();
      if (categories.length > MAX_CATEGORIES || categories.some((c) => INHERITED.has(c))) return null;
      mapping[column] = Object.fromEntries(categories.map((c, i) => [c, i]));
    }
  }
  const whole = Number.isInteger(unknown) && Math.abs(unknown) < 1e15;
  const number = (n: number): string => (whole ? `CAST(${n} AS BIGINT)` : dbl(n));
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const places = own<Record<string, number>>(mapping, column);
    if (!places) continue;
    const entries = Object.entries(places);
    if (entries.length > MAX_CATEGORIES || entries.some(([c, place]) => INHERITED.has(c) || typeof place !== "number" || !Number.isFinite(place))) return null;
    const arms = entries.map(([category, place]) => `WHEN ${asText(column)} = ${quoteLiteral(category)} THEN ${number(place)}`);
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL ${arms.join(" ")} ELSE ${number(unknown)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { mapping, unknownValue: unknown } };
};

const foldFrequencyEncode: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d) || targets.includes("__proto__")) return null;
  let frequencies = givenRecord(given, "frequencies");
  if (frequencies === null) return null;
  if (frequencies === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    const total = Number((await one(engine, `SELECT count(*) FROM (${fromSql})${where(condition)}`))[0] ?? 0);
    frequencies = {};
    for (const column of targets) {
      const found = await categoriesOf(engine, fromSql, condition, column);
      if (!found) return null;
      // The share (or the count) of each category, worked out as the step does.
      frequencies[column] = Object.fromEntries(found.learned.map((c) => [c.value, p.normalize ? c.count / total : c.count]));
    }
  }
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const shares = own<Record<string, number>>(frequencies, column);
    if (!shares) continue;
    const entries = Object.entries(shares);
    if (entries.length > MAX_CATEGORIES || entries.some(([c, share]) => INHERITED.has(c) || typeof share !== "number" || !Number.isFinite(share))) return null;
    const arms = entries.map(([category, share]) => `WHEN ${asText(column)} = ${quoteLiteral(category)} THEN ${dbl(share)}`);
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL ${arms.join(" ")} ELSE ${dbl(0)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { frequencies } };
};

// ---- One-hot encoding ---------------------------------------------------------------------------------------------------------------------

const MAX_INDICATORS = 500;

const foldOneHotEncode: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  // A column named like a property of every object would be looked up in the step's list of what it learned as that property.
  if (targets === null || reservedIn(d) || targets.some((n) => INHERITED.has(n))) return null;
  let categoryLists = givenRecord(given, "categories");
  if (categoryLists === null) return null;
  if (categoryLists === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    categoryLists = {};
    for (const column of targets) {
      const found = await categoriesOf(engine, fromSql, condition, column);
      if (!found) return null;
      categoryLists[column] = [...new Set(found.learned.map((c) => c.value))].sort();
    }
  }
  const dropFirst = given !== undefined ? given.dropFirst : p.dropFirst;
  const handleUnknown = given !== undefined ? given.handleUnknown : p.handleUnknown;
  const start = dropFirst ? 1 : 0;
  const made = new Map<string, { name: string; sql: string }[]>();
  const taken = new Set(d.names.filter((n) => !targets.includes(n)));
  let indicators = 0;
  for (const column of targets) {
    const categories = own<string[]>(categoryLists, column);
    if (!categories) continue;
    if (!Array.isArray(categories) || categories.some((c) => typeof c !== "string")) return null;
    const t = asText(column);
    // The step in memory stops on a category the train rows do not have when it is told to.
    if (handleUnknown === "error") {
      const outside = categories.length === 0 ? `${quoteIdent(column)} IS NOT NULL` : `${quoteIdent(column)} IS NOT NULL AND ${t} NOT IN (${categories.map(quoteLiteral).join(", ")})`;
      if (Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${outside}`))[0] ?? 0) > 0) return null;
    }
    const columnsMade: { name: string; sql: string }[] = [];
    for (const category of categories.slice(start)) {
      const name = `${column}_${category}`;
      // Two columns of one name would be two columns of one name: the step in memory does that, SQL cannot.
      if (taken.has(name)) return null;
      taken.add(name);
      columnsMade.push({ name, sql: `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL WHEN ${t} = ${quoteLiteral(category)} THEN CAST(1 AS DOUBLE) ELSE CAST(0 AS DOUBLE) END)` });
    }
    indicators += columnsMade.length;
    if (indicators > MAX_INDICATORS) return null;
    made.set(column, columnsMade);
  }
  // Each encoded column is replaced where it stands by its indicators, in the order of the categories.
  const select = d.names.flatMap((n) => (made.has(n) ? made.get(n)!.map((m) => `${m.sql} AS ${quoteIdent(m.name)}`) : [quoteIdent(n)]));
  if (select.length === 0) return null;
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})`, state: { categories: categoryLists, dropFirst, handleUnknown } };
};

// ---- Rare label grouping ------------------------------------------------------------------------------------------------------------------

const foldRareLabelGrouping: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  if (typeof p.threshold !== "number" || !Number.isFinite(p.threshold)) return null;
  const label = given !== undefined ? given.replacementLabel : (p.replacementLabel ?? "Other");
  if (typeof label !== "string") return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d) || targets.some((n) => INHERITED.has(n))) return null;
  let rareLabels = givenRecord(given, "rareLabels");
  if (rareLabels === null) return null;
  if (rareLabels === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    const total = Number((await one(engine, `SELECT count(*) FROM (${fromSql})${where(condition)}`))[0] ?? 0);
    rareLabels = {};
    for (const column of targets) {
      const found = await categoriesOf(engine, fromSql, condition, column);
      if (!found) return null;
      const rare = found.learned.filter((c) => (p.thresholdType === "fraction" ? c.count / total < (p.threshold as number) : c.count < (p.threshold as number))).map((c) => c.value);
      if (rare.length > 0) rareLabels[column] = rare;
    }
  }
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const rare = own<string[]>(rareLabels, column);
    if (!rare || rare.length === 0) continue;
    if (!Array.isArray(rare) || rare.some((c) => typeof c !== "string")) return null;
    // A true/false column given a word would hold both, which SQL cannot.
    if (d.kinds[column]?.kind !== "text") return null;
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL WHEN ${quoteIdent(column)} IN (${rare.map(quoteLiteral).join(", ")}) THEN ${quoteLiteral(label)} ELSE ${quoteIdent(column)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions), state: { rareLabels, replacementLabel: label } };
};

// ---- Outlier detection and Outlier treatment ----------------------------------------------------------------------------------------------

/** A number written for SQL so that reading it back gives the same double, NaN and the infinities included (the step in memory carries them through). */
const dblAny = (v: number): string => (Number.isNaN(v) ? "CAST('nan' AS DOUBLE)" : v === Infinity ? "CAST('inf' AS DOUBLE)" : v === -Infinity ? "CAST('-inf' AS DOUBLE)" : dbl(v));

/** The step's median of sorted numbers (percentile(sorted, 0.5)) and the like, over a short list. */
function percentileOf(sorted: number[], p: number): number {
  const index = p * (sorted.length - 1);
  const [lo, hi] = [Math.floor(index), Math.ceil(index)];
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

/** Outlier Detection's z-score bounds for a column of fewer than 10 numbers: the median and the median absolute deviation (null when the deviation is 0, then the mean and spread are used). */
function robustBounds(values: number[], threshold: number): { lower: number; upper: number } | null {
  const sorted = [...values].sort((a, b) => a - b);
  const median = percentileOf(sorted, 0.5);
  const deviations = values.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = percentileOf(deviations, 0.5);
  if (mad === 0) return null;
  const scaled = 1.4826 * mad;
  return { lower: median - threshold * scaled, upper: median + threshold * scaled };
}

type BoundsMethod =
  | { kind: "z"; threshold: number; robustWhenFew: boolean }
  | { kind: "iqr"; multiplier: number }
  | { kind: "percentiles"; lower: number; upper: number };

/** What the outlier steps learn for each column: the lower and upper limit, from the rows they learn from. Null when it cannot be told. */
async function learnBounds(engine: EngineHandle, fromSql: string, d: Described, condition: string, targets: string[], how: BoundsMethod): Promise<Record<string, { lower: number; upper: number }> | null> {
  const bounds: Record<string, { lower: number; upper: number }> = {};
  for (const column of targets) {
    const n = await numbersIn(engine, fromSql, condition, column, d);
    if (n === 0) continue;
    const x = cast(column);
    if (how.kind === "z") {
      if (how.robustWhenFew && n < 10) {
        const few = await engine.query(`SELECT ${x} FROM (${fromSql})${where(condition)}${condition === "" ? " WHERE" : " AND"} ${x} IS NOT NULL`);
        const robust = robustBounds(few.rows.map((r) => Number(r[0])), how.threshold);
        if (robust) {
          bounds[column] = robust;
          continue;
        }
      }
      const stats = await one(engine, `SELECT avg(${x}), stddev_samp(${x}), min(${x}), max(${x}) FROM (${fromSql})${where(condition)}`);
      const [mean, std, low, high] = [Number(stats[0]), Number(stats[1]), Number(stats[2]), Number(stats[3])];
      // The step's std is exactly 0 for a constant column (and for one number): then it divides by 1.
      const spread = n <= 1 || low === high ? 1 : std;
      bounds[column] = { lower: mean - how.threshold * spread, upper: mean + how.threshold * spread };
    } else if (how.kind === "iqr") {
      const q = await percentile(engine, fromSql, condition, column, d, n, [0.25, 0.75]);
      if (!q) return null;
      const iqr = q[1] - q[0];
      bounds[column] = { lower: q[0] - how.multiplier * iqr, upper: q[1] + how.multiplier * iqr };
    } else {
      const q = await percentile(engine, fromSql, condition, column, d, n, [how.lower, how.upper]);
      if (!q) return null;
      bounds[column] = { lower: q[0], upper: q[1] };
    }
  }
  return bounds;
}

/** The three things an outlier step can do with the bounds. */
type OutlierAction = "flag" | "remove" | "cap";

/** The step's table and its notes once the bounds are known: flags added after each column, the rows that are outliers taken out, or the values capped at the limit. */
async function applyBounds(
  engine: EngineHandle,
  fromSql: string,
  d: Described,
  bounds: Record<string, { lower: number; upper: number }>,
  action: OutlierAction,
  words: { count: (column: string, n: number) => string; removed: (n: number) => string },
): Promise<{ sql: string; notes: string[] } | null> {
  const columns = d.names.filter((n) => Object.hasOwn(bounds, n));
  if (columns.length !== Object.keys(bounds).length || columns.some((c) => numeric(c, d.kinds[c]) === null)) return null;
  const out = (c: string): string => `COALESCE(${cast(c)} < ${dblAny(bounds[c].lower)} OR ${cast(c)} > ${dblAny(bounds[c].upper)}, FALSE)`;
  if (columns.length === 0) return { sql: `SELECT * FROM (${fromSql})`, notes: [] };
  if (action === "flag" && columns.some((c) => d.names.includes(`${c}_is_outlier`))) return null;
  const counts = await one(engine, `SELECT ${[...columns.map((c) => `count(*) FILTER (WHERE ${out(c)})`), `count(*) FILTER (WHERE ${columns.map(out).join(" OR ")})`].map((item, i) => `${item} AS _c${i}`).join(", ")} FROM (${fromSql})`);
  const notes = columns.map((c, i) => words.count(c, Number(counts[i] ?? 0)));
  const rows = Number(counts[columns.length] ?? 0);
  if (action === "cap") {
    const expressions = new Map(columns.map((c) => [c, `(CASE WHEN ${cast(c)} IS NULL THEN NULL WHEN ${cast(c)} < ${dblAny(bounds[c].lower)} THEN ${dblAny(bounds[c].lower)} WHEN ${cast(c)} > ${dblAny(bounds[c].upper)} THEN ${dblAny(bounds[c].upper)} ELSE ${cast(c)} END)`]));
    return { sql: replacing(d, fromSql, expressions), notes };
  }
  if (action === "remove") {
    if (rows > 0) notes.push(words.removed(rows));
    return { sql: `SELECT * FROM (${fromSql}) WHERE NOT (${columns.map(out).join(" OR ")})`, notes };
  }
  const select = d.names.flatMap((n) => (Object.hasOwn(bounds, n) ? [quoteIdent(n), `${out(n)} AS ${quoteIdent(`${n}_is_outlier`)}`] : [quoteIdent(n)]));
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})`, notes };
}

/** The chosen columns of an outlier step: those named, or every number column. Null when a chosen column is not a number, or is named like a property every object has. */
function outlierTargets(d: Described, columns: string[]): string[] | null {
  const targets = numberTargets(d, columns);
  return targets === null || targets.includes("__proto__") ? null : targets;
}

const foldOutlierFlag: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const method = p.method;
  if (method !== "zscore" && method !== "iqr" && method !== "z_score") return null;
  if (typeof p.threshold !== "number" || !Number.isFinite(p.threshold) || (p.mode !== "flag" && p.mode !== "remove")) return null;
  const d = await describe(engine, fromSql);
  const targets = outlierTargets(d, columns);
  if (targets === null || !(await numbersOk(engine, fromSql, d, targets))) return null;
  let bounds = givenRecord(given, "bounds") as Record<string, { lower: number; upper: number }> | null | undefined;
  if (bounds === null) return null;
  let learnedNote: string[] = [];
  if (bounds === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    learnedNote = await trainNote(engine, fromSql, condition);
    const learned = await learnBounds(engine, fromSql, d, condition, targets, method === "zscore" ? { kind: "z", threshold: p.threshold, robustWhenFew: true } : { kind: "iqr", multiplier: p.threshold });
    if (!learned) return null;
    bounds = learned;
  }
  const applied = await applyBounds(engine, fromSql, d, bounds, p.mode === "flag" ? "flag" : "remove", { count: (c, n) => `"${c}": ${n} outliers`, removed: (n) => `Removed ${n} outlier rows` });
  return applied ? { sql: applied.sql, state: { bounds, method: p.method }, notes: [...learnedNote, ...applied.notes] } : null;
};

const foldOutlierTreatment: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const method = p.method;
  if (method !== "z_score" && method !== "iqr" && method !== "percentile_winsorize") return null;
  const action = p.action === "remove_rows" ? "remove" : p.action === "cap_values" ? "cap" : p.action === "flag_only" ? "flag" : null;
  if (action === null) return null;
  const [t, m, lowPct, upPct] = [p.zThreshold ?? 3, p.iqrMultiplier ?? 1.5, p.winsorizeLowerPct ?? 1, p.winsorizeUpperPct ?? 99];
  if ([t, m, lowPct, upPct].some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  const d = await describe(engine, fromSql);
  const targets = outlierTargets(d, columns);
  if (targets === null || !(await numbersOk(engine, fromSql, d, targets))) return null;
  let bounds = givenRecord(given, "bounds") as Record<string, { lower: number; upper: number }> | null | undefined;
  if (bounds === null) return null;
  let learnedNote: string[] = [];
  if (bounds === undefined) {
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null) return null;
    learnedNote = await trainNote(engine, fromSql, condition);
    const how: BoundsMethod = method === "z_score" ? { kind: "z", threshold: t as number, robustWhenFew: false } : method === "iqr" ? { kind: "iqr", multiplier: m as number } : { kind: "percentiles", lower: (lowPct as number) / 100, upper: (upPct as number) / 100 };
    const learned = await learnBounds(engine, fromSql, d, condition, targets, how);
    if (!learned) return null;
    bounds = learned;
  }
  const applied = await applyBounds(engine, fromSql, d, bounds, action, {
    count: (c, n) => (action === "cap" ? `"${c}": capped ${n} value(s)` : `"${c}": ${n} outlier(s)`),
    removed: (n) => `Removed ${n} outlier row(s)`,
  });
  return applied ? { sql: applied.sql, state: { bounds, action: p.action }, notes: [...learnedNote, ...applied.notes] } : null;
};

// ---- Weight of evidence and target encoding -----------------------------------------------------------------------------------------------

/** The column the step is told to learn the target from (`_targetColumn`, put in by the graph and the recipe), when the table has it; and how a cell of it reads as 1 or 0 for the counting. */
function targetOf(d: Described, p: Params): { name: string; kind: "number" | "boolean" } | "none" | null {
  const name = p._targetColumn;
  if (name === undefined || name === null || name === "") return "none";
  if (typeof name !== "string") return null;
  if (!d.names.includes(name)) return "none";
  const kind = d.kinds[name]?.kind;
  // A target of text is read by JavaScript's Number() (" 1 ", "1.0"): left to the step in memory.
  return kind === "number" || kind === "integer" ? { name, kind: "number" } : kind === "boolean" ? { name, kind: "boolean" } : null;
}

const NULL_KEY = "__null__";

/** The category a cell is counted under: its text, or `__null__` for a cell with nothing in it (the step keeps both in one map, so a category of that very name is refused). */
const categoryKey = (column: string): string => `COALESCE(CAST(${quoteIdent(column)} AS VARCHAR), ${quoteLiteral(NULL_KEY)})`;

/** The columns an encoder that learned categories encodes: those of the state it was given (any column the state holds a map for), or those it is to learn (the chosen ones, or every one of text and true / false other than the target). Null when it cannot be told. */
function encodedColumns(d: Described, columns: string[], mapGiven: Record<string, unknown> | undefined, target: string | null): string[] | null {
  if (d.names.some((n) => INHERITED.has(n))) return null;
  const kindOk = (n: string) => d.kinds[n]?.kind === "text" || d.kinds[n]?.kind === "boolean";
  if (mapGiven !== undefined) {
    const held = d.names.filter((n) => Object.hasOwn(mapGiven, n));
    return held.every(kindOk) ? held : null;
  }
  const found = categoryTargets(d, columns);
  // The step in memory would encode the target column itself when it is named: not folded.
  return found === null || (target !== null && found.includes(target) && columns.length > 0) ? null : found.filter((c) => c !== target);
}

/** A column of a text or true / false value, as a `CASE` that gives each category its number, and an empty cell and a category not learned theirs. */
function categoryCase(column: string, learned: Record<string, number>, empty: number, unseen: number): string {
  const arms = Object.entries(learned).filter(([c]) => c !== NULL_KEY).map(([category, value]) => `WHEN ${asText(column)} = ${quoteLiteral(category)} THEN ${dblAny(value)}`);
  return `(CASE WHEN ${quoteIdent(column)} IS NULL THEN ${dblAny(empty)} ${arms.join(" ")} ELSE ${dblAny(unseen)} END)`;
}

/** Whether any cell of these columns is the very text `__null__` (the step in memory keeps that word for an empty cell, so it could not tell the two apart). */
async function holdsNullWord(engine: EngineHandle, fromSql: string, columns: string[]): Promise<boolean> {
  for (const column of columns) {
    const clash = await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${quoteIdent(column)} IS NOT NULL AND ${asText(column)} = ${quoteLiteral(NULL_KEY)}`);
    if (Number(clash[0] ?? 0) > 0) return true;
  }
  return false;
}

/** How many cells of each category among the rows the step learns from, with the sum of the target there (an empty target cell is the number 0 to the step in memory: `Number(null)`). */
async function categoryTallies(engine: EngineHandle, fromSql: string, condition: string, column: string, measures: string): Promise<unknown[][] | null> {
  const found = await engine.query(`SELECT ${categoryKey(column)} AS _cat, ${measures} FROM (${fromSql})${where(condition)} GROUP BY 1 LIMIT ${MAX_CATEGORIES + 1}`);
  return found.rows.length > MAX_CATEGORIES || found.rows.some((r) => INHERITED.has(String(r[0]))) ? null : found.rows;
}

const foldWoeEncode: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const eps = p.epsilon ?? 0.5;
  if (typeof eps !== "number" || Number.isNaN(eps)) return null;
  const d = await describe(engine, fromSql);
  if (reservedIn(d)) return null;
  const mapGiven = givenRecord(given, "woeMap");
  if (mapGiven === null) return null;
  let woeMap: Record<string, unknown>;
  let globalWoe: unknown;
  let targets: string[];
  let learnedNote: string[] = [];
  if (mapGiven !== undefined) {
    woeMap = mapGiven;
    globalWoe = given!.globalWoe;
    const held = encodedColumns(d, columns, mapGiven, null);
    if (held === null) return null;
    targets = held;
  } else {
    const target = targetOf(d, p);
    if (target === null) return null;
    if (target === "none") {
      const condition = await learnFrom(engine, fromSql, d);
      return condition === null ? null : { sql: `SELECT * FROM (${fromSql})`, state: { woeMap: {}, globalWoe: 0 }, notes: [...(await trainNote(engine, fromSql, condition)), "WoE encoded 0 columns"] };
    }
    const learned = encodedColumns(d, columns, undefined, target.name);
    if (learned === null) return null;
    targets = learned;
    // A true / false target is 1 and 0, and an empty target cell is the number 0 (`Number(null)`), a non-event.
    const isOne = target.kind === "boolean" ? quoteIdent(target.name) : `${cast(target.name)} = 1`;
    const isZero = target.kind === "boolean" ? `(NOT ${quoteIdent(target.name)} OR ${quoteIdent(target.name)} IS NULL)` : `(${cast(target.name)} = 0 OR ${quoteIdent(target.name)} IS NULL)`;
    if (target.kind === "number" && !(await allFinite(engine, fromSql, d, [target.name]))) return null;
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null || (await holdsNullWord(engine, fromSql, targets))) return null;
    learnedNote = await trainNote(engine, fromSql, condition);
    const totals = await one(engine, `SELECT count(*) FILTER (WHERE ${isOne}) AS _e, count(*) FILTER (WHERE ${isZero}) AS _n FROM (${fromSql})${where(condition)}`);
    const [events, nonEvents] = [Number(totals[0] ?? 0), Number(totals[1] ?? 0)];
    globalWoe = Math.log((events / (events + nonEvents) + eps) / (nonEvents / (events + nonEvents) + eps));
    woeMap = {};
    for (const column of targets) {
      const rows = await categoryTallies(engine, fromSql, condition, column, `count(*) FILTER (WHERE ${isOne}) AS _e, count(*) FILTER (WHERE ${isZero}) AS _n`);
      if (!rows) return null;
      const enc: Record<string, number> = {};
      for (const row of rows) enc[String(row[0])] = Math.log(((Number(row[1]) / events + eps) / (1 + eps)) / ((Number(row[2]) / nonEvents + eps) / (1 + eps)));
      woeMap[column] = enc;
    }
  }
  if (typeof globalWoe !== "number") return null;
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const enc = own<Record<string, number>>(woeMap, column);
    const entries = recordOf(enc);
    if (!entries || Object.keys(entries).length > MAX_CATEGORIES || Object.entries(entries).some(([c, v]) => INHERITED.has(c) || typeof v !== "number")) return null;
    expressions.set(column, categoryCase(column, enc!, Object.hasOwn(enc!, NULL_KEY) ? enc![NULL_KEY] : globalWoe, globalWoe));
  }
  return { sql: replacing(d, fromSql, expressions), state: { woeMap, globalWoe }, notes: [...learnedNote, `WoE encoded ${Object.keys(woeMap).length} columns`] };
};

const foldTargetEncode: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const k = p.smoothingK ?? 10;
  if (typeof k !== "number" || Number.isNaN(k)) return null;
  // Each training row encoded from the other folds deals the rows with a seeded random shuffle: left to the step in memory.
  if (Math.trunc(Number(p.folds) || 0) >= 2) return null;
  const d = await describe(engine, fromSql);
  if (reservedIn(d)) return null;
  const mapGiven = givenRecord(given, "encodings");
  if (mapGiven === null) return null;
  let encodings: Record<string, unknown>;
  let globalMean: unknown;
  let targets: string[];
  let learnedNote: string[] = [];
  if (mapGiven !== undefined) {
    encodings = mapGiven;
    globalMean = given!.globalMean;
    const held = encodedColumns(d, columns, mapGiven, null);
    if (held === null) return null;
    targets = held;
  } else {
    const target = targetOf(d, p);
    // The step takes the numbers of its target as they are (`typeof v === "number"`): a true / false target is left to it.
    if (target === null || (target !== "none" && target.kind !== "number")) return null;
    if (target === "none") {
      const condition = await learnFrom(engine, fromSql, d);
      return condition === null ? null : { sql: `SELECT * FROM (${fromSql})`, state: { globalMean: 0, encodings: {} }, notes: [...(await trainNote(engine, fromSql, condition)), `Target encoded 0 columns (global mean: ${(0).toFixed(4)})`] };
    }
    const learned = encodedColumns(d, columns, undefined, target.name);
    if (learned === null) return null;
    targets = learned;
    if (!(await allFinite(engine, fromSql, d, [target.name]))) return null;
    const condition = await learnFrom(engine, fromSql, d);
    if (condition === null || (await holdsNullWord(engine, fromSql, targets))) return null;
    learnedNote = await trainNote(engine, fromSql, condition);
    const t = cast(target.name);
    const mean = await one(engine, `SELECT sum(${t}), count(${t}) FROM (${fromSql})${where(condition)}`);
    const present = Number(mean[1] ?? 0);
    globalMean = present > 0 ? Number(mean[0]) / present : 0;
    encodings = {};
    for (const column of targets) {
      const rows = await categoryTallies(engine, fromSql, condition, column, `sum(COALESCE(${t}, 0)) AS _s, count(*) AS _n`);
      if (!rows) return null;
      const enc: Record<string, number> = {};
      for (const row of rows) {
        const [sum, count] = [Number(row[1]), Number(row[2])];
        enc[String(row[0])] = (count * (sum / count) + k * (globalMean as number)) / (count + k);
      }
      encodings[column] = enc;
    }
  }
  if (typeof globalMean !== "number") return null;
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const enc = own<Record<string, number>>(encodings, column);
    const entries = recordOf(enc);
    if (!entries || Object.keys(entries).length > MAX_CATEGORIES || Object.entries(entries).some(([c, v]) => INHERITED.has(c) || typeof v !== "number")) return null;
    expressions.set(column, categoryCase(column, enc!, Object.hasOwn(enc!, NULL_KEY) ? enc![NULL_KEY] : globalMean, globalMean));
  }
  return { sql: replacing(d, fromSql, expressions), state: { globalMean, encodings, k }, notes: [...learnedNote, `Target encoded ${Object.keys(encodings).length} columns (global mean: ${globalMean.toFixed(4)})`] };
};

export const FIT_FOLDERS: Record<string, Folder> = {
  "one-hot-encode": foldOneHotEncode,
  "rare-label-grouping": foldRareLabelGrouping,
  "z-score-standardization": foldZScore,
  "min-max-scaling": foldMinMax,
  winsorize: foldWinsorize,
  "percentile-flag": foldPercentileFlag,
  "impute-statistic": foldImputeStatistic,
  "ordinal-encode": foldOrdinalEncode,
  "frequency-encode": foldFrequencyEncode,
  "outlier-flag": foldOutlierFlag,
  "outlier-treatment": foldOutlierTreatment,
  "woe-encode": foldWoeEncode,
  "target-encode": foldTargetEncode,
};
