// The Split rows step as SQL, so a table of any size can be split in DuckDB instead of in memory (the in-memory step stops at 2 million rows). It gives the SAME part to every row
// as lib/dataHub/transform/rowSplit.ts does, for all four ways of splitting, because it is the same arithmetic: the hash of the seed and the row's key (FNV-1a over the text,
// then the murmur finalizer, all in 32 bits), the sizes of the parts to the row, and the order the rows are dealt in. __tests__/live/rowSplitFold.live.test.ts proves it on a real
// DuckDB, row by row, over many tables.
//
// Where the two could differ, it stays in memory instead: a key or group column that is not text or a whole number (a decimal's text is written differently in the two), text with
// characters outside the first 65,536 (the hash reads UTF-16 units), a time column that is text (a browser reads its dates, DuckDB does not), and a table with no way to tell
// the rows' order (the position of a row is its place in the table, which a single-threaded DuckDB reads in order).

import { quoteIdent } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import type { PipelineStep } from "../../ml/preprocessing/types";
import type { FoldResult } from "./compileSql";

interface Params {
  mode?: "random" | "stratified" | "grouped" | "time";
  trainPercent?: number;
  valPercent?: number;
  testPercent?: number;
  seed?: number;
  column?: string;
  keyColumn?: string;
  lockTest?: boolean;
}

const WHOLE = /^(TINYINT|SMALLINT|INTEGER|BIGINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT)$/;
const NUMBER = /^(DOUBLE|FLOAT|REAL|DECIMAL|TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT)/;
const NAIVE_TIME = /^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_NS)$/;

const double = (n: number): string => `CAST('${String(n)}' AS DOUBLE)`;

const FNV_START = 0x811c9dc5;
const FNV_PRIME = 16777619;

/** The hash of the seed and a text, in SQL: lib/dataHub/transform/rowSplit.ts hash32. `text` is a SQL text expression; the result is an unsigned 32-bit number. With
 *  `leadingNul` the text is read as if it began with the character U+0000 (the in-memory step names a row with no group that way). */
export function hash32Sql(seed: number, text: string, leadingNul = false): string {
  let start = (FNV_START ^ (Math.trunc(seed) >>> 0)) >>> 0;
  if (leadingNul) start = Math.imul(start, FNV_PRIME) >>> 0; // xor with the character 0 changes nothing; the multiply by the prime is all that is left
  // FNV-1a over the characters (checked to be inside the first 65,536, so a character is one UTF-16 unit): xor with the character, times the prime, keeping 32 bits.
  const fnv = `list_reduce(list_transform(range(length(${text})), i -> ord(substr(${text}, i + 1, 1))), (h, c) -> (xor(h, c) * ${FNV_PRIME}) & 4294967295, CAST(${start} AS BIGINT))`;
  // The finalizer: xor with itself shifted, times a constant (in 128 bits so the product cannot overflow), keeping 32 bits, as written in hash32.
  const mix = (h: string, multiplier: number) => `CAST((CAST(${h} AS HUGEINT) * ${multiplier}) % 4294967296 AS BIGINT)`;
  const finalize = (x: string): string => {
    const one = `xor(${x}, ${x} >> 16)`;
    const two = mix(one, 0x85ebca6b);
    const three = `xor(${two}, ${two} >> 13)`;
    const four = mix(three, 0xc2b2ae35);
    return `xor(${four}, ${four} >> 16)`;
  };
  return `list_extract(list_transform([${fnv}], x -> ${finalize("x")}), 1)`;
}

function sizesSql(n: string, shares: { train: number; val: number; test: number }): { train: string; val: string } {
  const total = Math.max(0, shares.train) + Math.max(0, shares.val) + Math.max(0, shares.test);
  if (total <= 0) return { train: n, val: "0" };
  // partSizes in rowSplit.ts: train = min(n, round(n * train / total)), val = min(n - train, round(n * val / total)), the rest test. Math.round is floor(x + 0.5).
  const totalSql = `(${double(Math.max(0, shares.train))} + ${double(Math.max(0, shares.val))} + ${double(Math.max(0, shares.test))})`;
  const train = `LEAST(${n}, CAST(floor((${n} * ${double(Math.max(0, shares.train))}) / ${totalSql} + 0.5) AS BIGINT))`;
  const val = `LEAST(${n} - ${train}, CAST(floor((${n} * ${double(Math.max(0, shares.val))}) / ${totalSql} + 0.5) AS BIGINT))`;
  return { train, val };
}

/** The Split rows step, or null when it has no SQL that gives the in-memory step's parts. */
export async function foldRowSplit(step: PipelineStep, fromSql: string, engine: EngineHandle): Promise<FoldResult | null> {
  const p = step.params as Params;
  const mode = p.mode ?? "random";
  if (!["random", "stratified", "grouped", "time"].includes(mode)) return null;
  const described = await engine.query(`DESCRIBE ${fromSql}`);
  const types = new Map<string, string>(described.rows.map((r) => [String(r[0]), String(r[1]).toUpperCase()]));
  const column = p.column && p.column !== "" ? p.column : undefined;
  const key = p.keyColumn && p.keyColumn !== "" ? p.keyColumn : undefined;
  // The in-memory step reads a missing key column as "no key" and a missing mode column as an error it reports; the SQL declines both.
  if (key !== undefined && !types.has(key)) return null;
  if (mode !== "random" && (column === undefined || !types.has(column))) return null;
  if (key !== undefined && !(types.get(key) === "VARCHAR" || WHOLE.test(types.get(key)!))) return null;
  if (mode === "grouped" && !(types.get(column!) === "VARCHAR" || WHOLE.test(types.get(column!)!))) return null;
  if (mode === "time" && !(NAIVE_TIME.test(types.get(column!)!) || NUMBER.test(types.get(column!)!))) return null;
  if (mode === "stratified" && !(types.get(column!) === "VARCHAR" || NUMBER.test(types.get(column!)!) || types.get(column!) === "BOOLEAN")) return null;

  const seed = typeof p.seed === "number" && Number.isFinite(p.seed) ? p.seed : 42;
  const shares = { train: (p.trainPercent ?? 70) / 100, val: (p.valPercent ?? 15) / 100, test: (p.testPercent ?? 15) / 100 };
  const existing = types.has("split") ? "split" : undefined;
  const locking = !!p.lockTest && existing !== undefined;
  const id = (n: string) => quoteIdent(n);
  const keyText = key ? `COALESCE(CAST(${id(key)} AS VARCHAR), CAST("__rs_pos" AS VARCHAR))` : `CAST("__rs_pos" AS VARCHAR)`;

  // Text outside the first 65,536 characters is two UTF-16 units to the in-memory hash and one character here: leave those to memory.
  const texts: string[] = [];
  if (key && types.get(key) === "VARCHAR") texts.push(id(key));
  if (mode === "grouped" && types.get(column!) === "VARCHAR") texts.push(id(column!));
  if (texts.length > 0) {
    const outside = String.raw`[^\x{0}-\x{FFFF}]`;
    const probe = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE ${texts.map((t) => `regexp_matches(${t}, '${outside}')`).join(" OR ")}`);
    if (Number(probe.rows[0]?.[0] ?? 0) > 0) return null;
  }

  const locked = locking ? `COALESCE(lower(trim(CAST(${id(existing!)} AS VARCHAR))), '') = 'test'` : "FALSE";
  const sizes = sizesSql(`"__rs_n"`, locking ? { ...shares, test: 0 } : shares);
  const part = (rank: string) => `CASE WHEN "__rs_locked" THEN 'test' WHEN ${rank} < ${sizes.train} THEN 'train' WHEN ${rank} < ${sizes.train} + ${sizes.val} THEN 'val' ELSE 'test' END`;

  // Every stage keeps the rows' columns and adds internal ones named __rs_*; the last select drops them.
  const stages: string[] = [
    `"__rs_src" AS (SELECT *, row_number() OVER () - 1 AS "__rs_pos" FROM (${fromSql}))`,
    `"__rs_a" AS (SELECT *, ${locked} AS "__rs_locked", ${hash32Sql(seed, keyText)} AS "__rs_h" FROM "__rs_src")`,
  ];
  let last: string;
  let internal: string[];

  if (mode === "random") {
    stages.push(`"__rs_b" AS (SELECT *, row_number() OVER (PARTITION BY "__rs_locked" ORDER BY "__rs_h", "__rs_pos") - 1 AS "__rs_rank", count(*) OVER (PARTITION BY "__rs_locked") AS "__rs_n" FROM "__rs_a")`);
    last = "__rs_b";
    internal = ["__rs_pos", "__rs_locked", "__rs_h", "__rs_rank", "__rs_n"];
  } else if (mode === "time") {
    const type = types.get(column!)!;
    // The moment of a row in milliseconds; an empty or unreadable one is before every other (the in-memory step puts it first), and ties keep the table's order.
    const moment = NAIVE_TIME.test(type) ? `epoch_ms(CAST(${id(column!)} AS TIMESTAMP))` : `CASE WHEN isfinite(CAST(${id(column!)} AS DOUBLE)) THEN CAST(${id(column!)} AS DOUBLE) END`;
    stages.push(`"__rs_b" AS (SELECT *, ${moment} AS "__rs_t" FROM "__rs_a")`);
    stages.push(`"__rs_c" AS (SELECT *, row_number() OVER (PARTITION BY "__rs_locked" ORDER BY "__rs_t" NULLS FIRST, "__rs_pos") - 1 AS "__rs_rank", count(*) OVER (PARTITION BY "__rs_locked") AS "__rs_n" FROM "__rs_b")`);
    last = "__rs_c";
    internal = ["__rs_pos", "__rs_locked", "__rs_h", "__rs_t", "__rs_rank", "__rs_n"];
  } else if (mode === "stratified") {
    const type = types.get(column!)!;
    const value = id(column!);
    const emptyTest = type === "VARCHAR" ? `(${value} IS NULL OR trim(${value}) = '')` : /^(DOUBLE|FLOAT|REAL)/.test(type) ? `(${value} IS NULL OR isnan(${value}))` : `(${value} IS NULL)`;
    // A column of numbers (or text that all reads as numbers) with more than ten different values is balanced by quartile; anything else by its own values.
    const number = type === "VARCHAR" ? `TRY_CAST(trim(${value}) AS DOUBLE)` : type === "BOOLEAN" ? "CAST(NULL AS DOUBLE)" : `CAST(${value} AS DOUBLE)`;
    stages.push(`"__rs_b" AS (SELECT *, ${emptyTest} AS "__rs_empty", ${number} AS "__rs_num" FROM "__rs_a")`);
    // Only the rows not held in test count towards what kind of column it is and where its quartiles fall.
    stages.push(`"__rs_stats" AS (
      SELECT count(*) FILTER (WHERE NOT "__rs_empty") AS present,
             count(*) FILTER (WHERE NOT "__rs_empty" AND ("__rs_num" IS NULL OR NOT isfinite("__rs_num"))) AS unreadable,
             count(DISTINCT "__rs_num") FILTER (WHERE NOT "__rs_empty" AND isfinite("__rs_num")) AS distinct_numbers
      FROM "__rs_b" WHERE NOT "__rs_locked")`);
    stages.push(`"__rs_sorted" AS (SELECT "__rs_num" AS v, row_number() OVER (ORDER BY "__rs_num") - 1 AS r FROM "__rs_b" WHERE NOT "__rs_locked" AND NOT "__rs_empty" AND isfinite("__rs_num"))`);
    stages.push(`"__rs_cuts" AS (
      SELECT (SELECT v FROM "__rs_sorted" WHERE r = LEAST(s.present - 1, floor(s.present / 4))) AS c1,
             (SELECT v FROM "__rs_sorted" WHERE r = LEAST(s.present - 1, floor(s.present / 2))) AS c2,
             (SELECT v FROM "__rs_sorted" WHERE r = LEAST(s.present - 1, floor(3 * s.present / 4))) AS c3,
             (s.present > 0 AND s.unreadable = 0 AND s.distinct_numbers > 10) AS quartiles
      FROM "__rs_stats" s)`);
    stages.push(`"__rs_c" AS (
      SELECT b.*, CASE WHEN b."__rs_empty" THEN '(empty)'
                       WHEN k.quartiles THEN 'q' || CAST(1 + CAST(b."__rs_num" >= k.c1 AS INTEGER) + CAST(b."__rs_num" >= k.c2 AS INTEGER) + CAST(b."__rs_num" >= k.c3 AS INTEGER) AS VARCHAR)
                       ELSE CAST(${value} AS VARCHAR) END AS "__rs_stratum"
      FROM "__rs_b" b CROSS JOIN "__rs_cuts" k)`);
    stages.push(`"__rs_d" AS (SELECT *, row_number() OVER (PARTITION BY "__rs_locked", "__rs_stratum" ORDER BY "__rs_h", "__rs_pos") - 1 AS "__rs_rank", count(*) OVER (PARTITION BY "__rs_locked", "__rs_stratum") AS "__rs_n" FROM "__rs_c")`);
    last = "__rs_d";
    internal = ["__rs_pos", "__rs_locked", "__rs_h", "__rs_empty", "__rs_num", "__rs_stratum", "__rs_rank", "__rs_n"];
  } else {
    // Grouped: each group goes whole. Groups come in the order of their hash (then of their first row), and are dealt to train until train has its share of the rows, then to
    // validation, then to test. A row with no group value is a group of its own.
    const type = types.get(column!)!;
    const value = id(column!);
    const empty = type === "VARCHAR" ? `(${value} IS NULL OR trim(${value}) = '')` : `(${value} IS NULL)`;
    stages.push(`"__rs_b" AS (SELECT *, ${empty} AS "__rs_blank", CASE WHEN ${empty} THEN 'row:' || CAST("__rs_pos" AS VARCHAR) ELSE CAST(${value} AS VARCHAR) END AS "__rs_group" FROM "__rs_a")`);
    stages.push(
      `"__rs_groups" AS (SELECT "__rs_blank", "__rs_group", count(*) AS size, min("__rs_pos") AS first_pos, CASE WHEN "__rs_blank" THEN ${hash32Sql(seed, `"__rs_group"`, true)} ELSE ${hash32Sql(seed, `"__rs_group"`)} END AS gh FROM "__rs_b" WHERE NOT "__rs_locked" GROUP BY "__rs_blank", "__rs_group")`,
    );
    stages.push(`"__rs_total" AS (SELECT COALESCE(sum(size), 0) AS total FROM "__rs_groups")`);
    stages.push(
      `"__rs_taken" AS (SELECT g."__rs_blank", g."__rs_group", COALESCE(sum(g.size) OVER (ORDER BY g.gh, g.first_pos ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS taken, t.total AS total FROM "__rs_groups" g CROSS JOIN "__rs_total" t)`,
    );
    stages.push(`"__rs_d" AS (SELECT b.*, tk.taken AS "__rs_rank", tk.total AS "__rs_n" FROM "__rs_b" b LEFT JOIN "__rs_taken" tk ON b."__rs_blank" = tk."__rs_blank" AND b."__rs_group" = tk."__rs_group" AND NOT b."__rs_locked")`);
    last = "__rs_d";
    internal = ["__rs_pos", "__rs_locked", "__rs_h", "__rs_blank", "__rs_group", "__rs_rank", "__rs_n"];
  }
  const drop = [...internal, ...(existing ? ["split"] : [])].map(id);
  return { sql: `WITH ${stages.join(",\n")}\nSELECT * EXCLUDE (${drop.join(", ")}), ${part(`"__rs_rank"`)} AS "split" FROM "${last}" ORDER BY "__rs_pos"` };
}
