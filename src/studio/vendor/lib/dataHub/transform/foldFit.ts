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

// ---- Z-score standardization --------------------------------------------------------------------------------------------------------------

const foldZScore: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || !(await numbersOk(engine, fromSql, d, targets))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const withMean = (p.withMean ?? true) ? true : false;
  const withStd = (p.withStd ?? true) ? true : false;
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const x = cast(column);
    const stats = await one(engine, `SELECT count(${x}), avg(${x}), stddev_samp(${x}), min(${x}), max(${x}) FROM (${fromSql})${where(condition)}`);
    const n = Number(stats[0] ?? 0);
    if (n === 0) continue;
    const [mean, std, low, high] = [Number(stats[1]), Number(stats[2]), Number(stats[3]), Number(stats[4])];
    // The step's std is exactly 0 for a constant column (and for one number): then it divides by 1.
    const zero = n <= 1 || low === high;
    const [center, spread] = [withMean ? mean : 0, withStd ? (zero ? 1 : std) : 1];
    if (!Number.isFinite(center) || !Number.isFinite(spread) || spread === 0) return null;
    expressions.set(column, `((${x} - ${dbl(center)}) / ${dbl(spread)})`);
  }
  return { sql: replacing(d, fromSql, expressions) };
};

// ---- Min-max scaling ----------------------------------------------------------------------------------------------------------------------

const foldMinMax: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const [low, high] = [p.targetMin ?? 0, p.targetMax ?? 1];
  if (typeof low !== "number" || typeof high !== "number" || !Number.isFinite(low) || !Number.isFinite(high)) return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || !(await numbersOk(engine, fromSql, d, targets))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const x = cast(column);
    const stats = await one(engine, `SELECT count(${x}), min(${x}), max(${x}) FROM (${fromSql})${where(condition)}`);
    if (Number(stats[0] ?? 0) === 0) continue;
    const [min, max] = [Number(stats[1]), Number(stats[2])];
    const range = max - min;
    if (!Number.isFinite(range)) return null;
    // The step's own arithmetic, in the same order, on the same doubles.
    expressions.set(column, range === 0 ? `(CASE WHEN ${x} IS NULL THEN NULL ELSE ${dbl(low)} END)` : `(((${x} - ${dbl(min)}) / ${dbl(range)}) * ${dbl(high - low)} + ${dbl(low)})`);
  }
  return { sql: replacing(d, fromSql, expressions) };
};

// ---- Outlier clipping (winsorize) ---------------------------------------------------------------------------------------------------------

const foldWinsorize: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const [lowerP, upperP] = [p.lowerPercentile, p.upperPercentile];
  if (typeof lowerP !== "number" || typeof upperP !== "number") return null;
  const d = await describe(engine, fromSql);
  const targets = numberTargets(d, columns);
  if (targets === null || !(await numbersOk(engine, fromSql, d, targets))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const n = await numbersIn(engine, fromSql, condition, column, d);
    if (n === 0) continue;
    const bounds = await percentile(engine, fromSql, condition, column, d, n, [lowerP, upperP]);
    if (!bounds) return null;
    const x = cast(column);
    expressions.set(column, `(CASE WHEN ${x} IS NULL THEN NULL WHEN ${x} < ${dbl(bounds[0])} THEN ${dbl(bounds[0])} WHEN ${x} > ${dbl(bounds[1])} THEN ${dbl(bounds[1])} ELSE ${x} END)`);
  }
  return { sql: replacing(d, fromSql, expressions) };
};

// ---- Percentile flag ----------------------------------------------------------------------------------------------------------------------

const foldPercentileFlag: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const column = typeof p.column === "string" ? p.column : "";
  if (column === "") return null;
  const asked = p.cutoffs;
  if (asked !== undefined && asked !== null && (!Array.isArray(asked) || asked.some((c) => typeof c !== "number"))) return null;
  const cutoffs = Array.isArray(asked) && asked.length > 0 ? [...(asked as number[])].sort((a, b) => a - b) : [0.25, 0.75];
  const given = p.labels;
  if (given !== undefined && given !== null && (!Array.isArray(given) || given.some((l) => typeof l !== "string"))) return null;
  const labelList = (Array.isArray(given) ? given : []) as string[];
  // The step's own check, which counts the cut points as they were given: some labels, and not as many as they ask for.
  if (labelList.length > 0 && labelList.length !== (Array.isArray(asked) ? asked.length : 2) + 1) return null;
  const labels = labelList.length === cutoffs.length + 1 ? labelList : Array.from({ length: cutoffs.length + 1 }, (_, i) => `bucket_${i}`);
  const outputRaw = p.outputColumn;
  if (outputRaw !== undefined && outputRaw !== null && typeof outputRaw !== "string") return null;
  const outputName = (typeof outputRaw === "string" ? outputRaw.trim() : "") || `${column}_percentile_flag`;

  const d = await describe(engine, fromSql);
  if (!d.names.includes(column) || numeric(column, d.kinds[column]) === null || !(await numbersOk(engine, fromSql, d, [column]))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const n = await numbersIn(engine, fromSql, condition, column, d);
  // No numbers to learn from: the step leaves the table as it is.
  if (n === 0) return { sql: `SELECT * FROM (${fromSql})` };
  const bounds = await percentile(engine, fromSql, condition, column, d, n, cutoffs);
  if (!bounds) return null;
  const x = cast(column);
  // The bucket is how many bounds the number reaches; the bounds never go down, so the last one reached names it.
  const reached = bounds.map((b, i) => `WHEN ${x} >= ${dbl(b)} THEN ${quoteLiteral(labels[i + 1])}`).reverse();
  const flag = `(CASE WHEN ${x} IS NULL THEN NULL ${reached.join(" ")} ELSE ${quoteLiteral(labels[0])} END) AS ${quoteIdent(outputName)}`;
  return { sql: d.names.includes(outputName) ? `SELECT ${d.names.map((nm) => (nm === outputName ? flag : quoteIdent(nm))).join(", ")} FROM (${fromSql})` : `SELECT *, ${flag} FROM (${fromSql})` };
};

// ---- Missing value imputation (statistic) -------------------------------------------------------------------------------------------------

type Strategy = "mean" | "median" | "mode";
const STRATEGIES = new Set(["mean", "median", "mode"]);

const foldImputeStatistic: Folder = async (step, fromSql, engine) => {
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
  if (plan.length === 0) return { sql: `SELECT * FROM (${fromSql})` };

  const numberColumns = plan.map((t) => t.column).filter((c) => kindOf(c) === "number");
  if (!(await allFinite(engine, fromSql, d, numberColumns))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;

  const expressions = new Map<string, string>();
  for (const { column, strategy } of plan) {
    const ident = quoteIdent(column);
    let fill: string;
    if (strategy === "mode") {
      // The value most often seen among the rows it learns from; of equal counts, the one seen first.
      const found = await engine.query(
        `SELECT v FROM (SELECT ${ident} AS v, count(*) AS c, min(_rn) AS f FROM (${numbered(fromSql)})${where(condition)}${condition === "" ? " WHERE" : " AND"} ${ident} IS NOT NULL GROUP BY ${ident}) ORDER BY c DESC, f ASC LIMIT 1`,
      );
      if (found.rows.length === 0) continue;
      const v = found.rows[0][0];
      const type = d.types[column];
      if (kindOf(column) === "text") fill = quoteLiteral(String(v));
      else if (kindOf(column) === "boolean") fill = v === true || v === "true" ? "TRUE" : "FALSE";
      else fill = `CAST(${quoteLiteral(String(v))} AS ${type})`;
    } else {
      const n = await numbersIn(engine, fromSql, condition, column, d);
      if (n === 0) continue;
      if (strategy === "mean") {
        const mean = Number((await one(engine, `SELECT avg(${cast(column)}) FROM (${fromSql})${where(condition)}`))[0]);
        if (!Number.isFinite(mean)) return null;
        fill = dbl(mean);
      } else {
        const mid = n >> 1;
        const sorted = await sortedAt(engine, fromSql, condition, column, d, n % 2 === 0 ? [mid - 1, mid] : [mid]);
        if (!sorted) return null;
        fill = dbl(n % 2 === 0 ? (sorted.get(mid - 1)! + sorted.get(mid)!) / 2 : sorted.get(mid)!);
      }
    }
    // A number column that is filled becomes a decimal column (the fill is a decimal in general); the other kinds keep their own.
    expressions.set(column, `COALESCE(${kindOf(column) === "number" && strategy !== "mode" ? cast(column) : ident}, ${fill})`);
  }
  return { sql: replacing(d, fromSql, expressions) };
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

const foldOrdinalEncode: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const unknown = p.unknownValue ?? -1;
  if (typeof unknown !== "number" || !Number.isFinite(unknown)) return null;
  const ordered = p.ordered;
  if (ordered !== undefined && ordered !== null && (typeof ordered !== "object" || Array.isArray(ordered) || Object.values(ordered as object).some((l) => !Array.isArray(l) || l.some((c) => typeof c !== "string")))) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d)) return null;
  // A column named like a property of every object would be looked up in the step's list of orders as that property.
  if (ordered && targets.some((n) => INHERITED.has(n))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const whole = Number.isInteger(unknown) && Math.abs(unknown) < 1e15;
  const number = (n: number): string => (whole ? `CAST(${n} AS BIGINT)` : dbl(n));
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const found = await categoriesOf(engine, fromSql, condition, column);
    if (!found) return null;
    const own = (ordered as Record<string, string[]> | undefined | null) && Object.hasOwn(ordered as object, column) ? (ordered as Record<string, string[]>)[column] : undefined;
    // The step's own mapping: the categories in the order of JavaScript's sort (or the order given), each its place; a name given twice keeps the later place.
    const categories = own ?? [...new Set(found.learned.map((c) => c.value))].sort();
    if (categories.length > MAX_CATEGORIES || categories.some((c) => INHERITED.has(c))) return null;
    const mapping = Object.fromEntries(categories.map((c, i) => [c, i]));
    const t = asText(column);
    const arms = Object.entries(mapping).map(([category, place]) => `WHEN ${t} = ${quoteLiteral(category)} THEN ${number(place)}`);
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL ${arms.join(" ")} ELSE ${number(unknown)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions) };
};

const foldFrequencyEncode: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d)) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const total = Number((await one(engine, `SELECT count(*) FROM (${fromSql})${where(condition)}`))[0] ?? 0);
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const found = await categoriesOf(engine, fromSql, condition, column);
    if (!found) return null;
    const t = asText(column);
    // The share (or the count) of each category, worked out as the step does, written in as the number it is.
    const arms = found.learned.map((c) => `WHEN ${t} = ${quoteLiteral(c.value)} THEN ${dbl(p.normalize ? c.count / total : c.count)}`);
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL ${arms.join(" ")} ELSE ${dbl(0)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions) };
};

// ---- One-hot encoding ---------------------------------------------------------------------------------------------------------------------

const MAX_INDICATORS = 500;

const foldOneHotEncode: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  // A column named like a property of every object would be looked up in the step's list of what it learned as that property.
  if (targets === null || reservedIn(d) || targets.some((n) => INHERITED.has(n))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const start = p.dropFirst ? 1 : 0;
  const made = new Map<string, { name: string; sql: string }[]>();
  const taken = new Set(d.names.filter((n) => !targets.includes(n)));
  let indicators = 0;
  for (const column of targets) {
    const found = await categoriesOf(engine, fromSql, condition, column);
    if (!found) return null;
    const categories = [...new Set(found.learned.map((c) => c.value))].sort();
    const t = asText(column);
    // The step in memory stops on a category the train rows do not have when it is told to.
    if (p.handleUnknown === "error") {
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
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})` };
};

// ---- Rare label grouping ------------------------------------------------------------------------------------------------------------------

const foldRareLabelGrouping: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const columns = chosen(p.columns);
  if (columns === null) return null;
  if (typeof p.threshold !== "number" || !Number.isFinite(p.threshold)) return null;
  const label = p.replacementLabel ?? "Other";
  if (typeof label !== "string") return null;
  const d = await describe(engine, fromSql);
  const targets = categoryTargets(d, columns);
  if (targets === null || reservedIn(d) || targets.some((n) => INHERITED.has(n))) return null;
  const condition = await learnFrom(engine, fromSql, d);
  if (condition === null) return null;
  const total = Number((await one(engine, `SELECT count(*) FROM (${fromSql})${where(condition)}`))[0] ?? 0);
  const expressions = new Map<string, string>();
  for (const column of targets) {
    const found = await categoriesOf(engine, fromSql, condition, column);
    if (!found) return null;
    const rare = found.learned.filter((c) => (p.thresholdType === "fraction" ? c.count / total < (p.threshold as number) : c.count < (p.threshold as number))).map((c) => c.value);
    if (rare.length === 0) continue;
    // A true/false column given a word would hold both, which SQL cannot.
    if (d.kinds[column]?.kind !== "text") return null;
    expressions.set(column, `(CASE WHEN ${quoteIdent(column)} IS NULL THEN NULL WHEN ${quoteIdent(column)} IN (${rare.map(quoteLiteral).join(", ")}) THEN ${quoteLiteral(label)} ELSE ${quoteIdent(column)} END)`);
  }
  return { sql: replacing(d, fromSql, expressions) };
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
};
