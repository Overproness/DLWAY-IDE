// Heavy-import-free — takes an already-instantiated EngineHandle. Produces exactly
// lib/dataHub/eda.ts's ColumnProfile[] shape (deliberately unchanged, per the plan: that's what
// makes this a swap and lets EDAPanel.tsx stay untouched), computed via SQL instead of scanning
// an in-memory JS array. One aggregate query covers counts and numeric summaries for all columns
// at once; a per-column query fills in the numeric histogram or categorical top-K, since
// those don't fit in one flat aggregate row.

import type { ColumnProfile, NumericSummary } from "../eda";
import { quoteIdent } from "./sql";
import type { EngineColumn, EngineHandle } from "./types";

const NUMERIC_TYPE_PREFIXES = ["Int", "Uint", "Float", "Decimal"];

function isNumericType(type: string): boolean {
  return NUMERIC_TYPE_PREFIXES.some((p) => type.startsWith(p));
}

const BOOLEAN_TOKENS = new Set(["true", "false", "yes", "no", "0", "1"]);

// Mirrors eda.ts's own formatNum exactly — the two paths' histogram bucket labels must match
// for a caller diffing JS vs SQL output to agree on more than just the counts.
function formatNum(n: number): string {
  if (Math.abs(n) >= 1000) return n.toFixed(0);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

function toNumberOrZero(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function profileNumericColumn(
  engine: EngineHandle,
  tableSql: string,
  column: EngineColumn,
  total: number,
  nonNull: number,
  distinct: number,
  stats: unknown[],
): Promise<ColumnProfile> {
  const ident = quoteIdent(column.name);
  const [lo, hi, mean, std, median] = stats.slice(0, 5).map(toNumberOrZero);
  // Skewness and kurtosis are empty (not 0) when there are too few values or no spread.
  const shape = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const skewness = shape(stats[5]);
  const kurtosis = shape(stats[6]);

  // Bucketing formula is deliberately identical to eda.ts's buildHistogram (not DuckDB's
  // width_bucket, whose boundary-inclusion semantics differ) so JS and SQL profiles of the same
  // data land in the same buckets.
  let histogram: NumericSummary["histogram"] = [];
  if (lo === hi) {
    histogram = [{ bucket: formatNum(lo), count: nonNull }];
  } else {
    const width = (hi - lo) / 8;
    const bucketResult = await engine.query(
      `SELECT LEAST(7, CAST(FLOOR((${ident} - ${lo}) / ${width}) AS INTEGER)) AS bucket, count(*) AS n ` +
        `FROM ${tableSql} WHERE ${ident} IS NOT NULL GROUP BY bucket ORDER BY bucket`,
    );
    const counts = new Array(8).fill(0);
    for (const row of bucketResult.rows) {
      const idx = Math.max(0, Math.min(7, toNumberOrZero(row[0])));
      counts[idx] += toNumberOrZero(row[1]);
    }
    histogram = counts.map((count, i) => {
      const bucketLo = lo + i * width;
      const bucketHi = lo + (i + 1) * width;
      return { bucket: `${formatNum(bucketLo)}-${formatNum(bucketHi)}`, count };
    });
  }

  return {
    header: column.name,
    kind: "numeric",
    count: total,
    missing: total - nonNull,
    distinct,
    numeric: { min: lo, max: hi, mean, median, std, n: nonNull, skewness, kurtosis, histogram },
  };
}

async function profileCategoricalColumn(
  engine: EngineHandle,
  tableSql: string,
  column: EngineColumn,
  total: number,
  nonNull: number,
  distinct: number,
): Promise<ColumnProfile> {
  const ident = quoteIdent(column.name);
  const topResult = await engine.query(
    `SELECT CAST(${ident} AS VARCHAR) AS v, count(*) AS n FROM ${tableSql} ` +
      `WHERE ${ident} IS NOT NULL GROUP BY v ORDER BY n DESC LIMIT 6`,
  );
  const topValues = topResult.rows.map((row) => ({ value: String(row[0]), count: toNumberOrZero(row[1]) }));
  const topSum = topValues.reduce((sum, v) => sum + v.count, 0);
  const otherCount = nonNull - topSum;

  const isBoolean =
    distinct > 0 &&
    distinct <= 2 &&
    topValues.every((v) => BOOLEAN_TOKENS.has(v.value.trim().toLowerCase()));

  return {
    header: column.name,
    kind: isBoolean ? "boolean" : "categorical",
    count: total,
    missing: total - nonNull,
    distinct,
    categorical: { topValues, otherCount },
  };
}

/** Profiles every column of a DuckDB-queryable source (a registered file via a duckdbReader
 *  table-function expression, or a real table name) into eda.ts's ColumnProfile[] shape.
 *  `columns` is normally the .columns from a prior engine.query()/queryArrow() call against the
 *  same `tableSql`, so column order/types are already known without an extra round trip. */
export async function profileTableSql(
  engine: EngineHandle,
  tableSql: string,
  columns: EngineColumn[],
): Promise<ColumnProfile[]> {
  if (columns.length === 0) return [];

  // Aliases must be unique across the whole SELECT list, not just human-readable: DuckDB/Arrow's
  // row proxy keys its struct fields by name, so repeating "n"/"d" for every column silently
  // collapses all but the last occurrence when read back (found live — every column read back as
  // 0 non-null except the effect of the last one). Index-qualified aliases sidestep that; the
  // text itself is never parsed back, only positionally indexed below.
  let nextOffset = 1;
  const offsets: number[] = [];
  const perColumnExprs = columns.map((c, i) => {
    const ident = quoteIdent(c.name);
    offsets.push(nextOffset);
    const numeric = isNumericType(c.type);
    nextOffset += numeric ? 9 : 2;
    const stats = numeric ? `, min(${ident}) AS "lo${i}", max(${ident}) AS "hi${i}", avg(${ident}) AS "mean${i}", stddev_pop(${ident}) AS "std${i}", quantile_cont(${ident}, 0.5) AS "median${i}", skewness(${ident}) AS "skew${i}", kurtosis(${ident}) AS "kurt${i}"` : "";
    // The UI presents this as an exact count. HyperLogLog can overestimate even a
    // 150-row Iris ID column (156), hiding uniqueness and inventing extra values.
    return `count(${ident}) AS "n${i}", count(DISTINCT ${ident}) AS "d${i}"${stats}`;
  });
  const aggResult = await engine.query(`SELECT count(*) AS "total", ${perColumnExprs.join(", ")} FROM ${tableSql}`);
  const row = aggResult.rows[0] ?? [];
  const total = toNumberOrZero(row[0]);

  const profiles: ColumnProfile[] = [];
  for (let i = 0; i < columns.length; i++) {
    const column = columns[i];
    const offset = offsets[i];
    const nonNull = toNumberOrZero(row[offset]);
    const distinct = toNumberOrZero(row[offset + 1]);

    if (nonNull === 0) {
      profiles.push({ header: column.name, kind: "empty", count: total, missing: total, distinct: 0 });
    } else if (isNumericType(column.type)) {
      profiles.push(await profileNumericColumn(engine, tableSql, column, total, nonNull, distinct, row.slice(offset + 2, offset + 9)));
    } else {
      profiles.push(await profileCategoricalColumn(engine, tableSql, column, total, nonNull, distinct));
    }
  }
  return profiles;
}
