// More steps written as SQL (plan 19 P step 4a): Polynomial and interaction features, Datetime forward/backward fill, Added rows. Each gives the same table as the step in memory
// (lib/ml/preprocessing/transforms/featureEngineering/polynomialFeatures.ts, datetime/fillDatetime.ts, structural/addRows.ts); live proof in __tests__/live/columnsFold.live.test.ts.
//
// What makes one refuse (the step then runs in memory): a table with a column called `_rn` (the folders' own); polynomial features on a column that is not a number; a generated column
// named like one that is there, or twice; an added row with a value of a kind its column does not hold (the step in memory keeps whatever it is given), or for a column of a kind
// that cannot be written as a literal here (a decimal with fixed places, a date).

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { describe, numbered, numeric, type Described, type Folder, type Params } from "./foldWrangle";

const reserved = (d: Described): boolean => d.names.includes("_rn");
const columnList = (value: unknown): string[] | null => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((c) => typeof c !== "string")) return null;
  return value as string[];
};

// ---- Polynomial and interaction features --------------------------------------------------------------------------------------------------

function combinations<T>(items: T[], k: number): T[][] {
  if (k === 1) return items.map((x) => [x]);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) for (const rest of combinations(items.slice(i + 1), k - 1)) out.push([items[i], ...rest]);
  return out;
}

const foldPolynomialFeatures: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const chosen = columnList(p.columns);
  if (chosen === null) return null;
  const columns = chosen.length > 0 ? chosen : d.names.filter((n) => numeric(n, d.kinds[n]) !== null);
  const degree = p.degree ?? 2;
  const maxFeatures = p.maxFeatures ?? 200;
  if (typeof degree !== "number" || typeof maxFeatures !== "number" || Number.isNaN(maxFeatures) || (p.interactionOnly !== undefined && p.interactionOnly !== null && typeof p.interactionOnly !== "boolean")) return null;
  // The products are over numbers: a text column would be read by JavaScript's Number().
  if (columns.some((c) => d.names.includes(c) && numeric(c, d.kinds[c]) === null)) return null;
  const pairs: string[][] = combinations(columns, 2);
  if (!p.interactionOnly) for (const c of columns) pairs.push([c, c]);
  if (degree >= 3) {
    pairs.push(...combinations(columns, 3));
    if (!p.interactionOnly) {
      for (const c of columns) {
        for (const c2 of columns) if (c !== c2) pairs.push([c, c, c2]);
        pairs.push([c, c, c]);
      }
    }
  }
  const limited = pairs.slice(0, maxFeatures);
  const state = { featurePairs: limited, columnNames: columns };
  // Columns that are not there are skipped, as in memory.
  const made = limited.filter((pair) => pair.every((c) => d.names.includes(c)));
  const taken = new Set(d.names);
  const select: string[] = [];
  for (const pair of made) {
    const name = pair.join("_x_");
    // Two columns of one name would be two columns of one name: the step in memory does that, SQL cannot.
    if (taken.has(name)) return null;
    taken.add(name);
    // 1 * a * b ..., one product after the other as the step multiplies; a missing value makes the product missing.
    select.push(`(CAST(1 AS DOUBLE) * ${pair.map((c) => `CAST(${quoteIdent(c)} AS DOUBLE)`).join(" * ")}) AS ${quoteIdent(name)}`);
  }
  const notes = [`Generated ${limited.length} polynomial/interaction features`];
  return { sql: select.length === 0 ? `SELECT * FROM (${fromSql})` : `SELECT *, ${select.join(", ")} FROM (${fromSql})`, state, notes };
};

// ---- Datetime forward / backward fill -----------------------------------------------------------------------------------------------------

const DATETIME_TYPE = /^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_NS|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE)$/;

const foldFillDatetime: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const chosen = columnList(p.columns);
  if (chosen === null) return null;
  const direction = p.direction ?? "forward";
  if (direction !== "forward" && direction !== "backward") return null;
  const targets = d.names.filter((n) => (chosen.length > 0 ? chosen.includes(n) : DATETIME_TYPE.test(d.types[n] ?? "")));
  const state = { direction };
  if (targets.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state, notes: [`Filled 0 null datetime cells (${direction})`] };
  // The value of the nearest cell that is not empty, above (forward) or below (backward), in the table's own order.
  const frame = direction === "forward" ? "ORDER BY _rn ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW" : "ORDER BY _rn DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW";
  const filled = (c: string): string => `last_value(${quoteIdent(c)} IGNORE NULLS) OVER (${frame})`;
  const counts = await engine.query(`SELECT ${targets.map((c, i) => `count(*) FILTER (WHERE ${quoteIdent(c)} IS NULL AND _filled${i} IS NOT NULL) AS _n${i}`).join(", ")} FROM (SELECT *, ${targets.map((c, i) => `${filled(c)} AS _filled${i}`).join(", ")} FROM (${numbered(fromSql)}))`);
  const total = (counts.rows[0] ?? []).reduce<number>((a, b) => a + Number(b ?? 0), 0);
  const select = d.names.map((n) => (targets.includes(n) ? `${filled(n)} AS ${quoteIdent(n)}` : quoteIdent(n)));
  return { sql: `SELECT * EXCLUDE (_rn) FROM (SELECT ${select.join(", ")}, _rn FROM (${numbered(fromSql)})) ORDER BY _rn`, state, notes: [`Filled ${total} null datetime cells (${direction})`] };
};

// ---- Added rows -----------------------------------------------------------------------------------------------------------------------------

/** One cell of an added row as SQL for a column of this kind, or null when the value is not one the column holds. */
function cellSql(value: unknown, type: string, kind: Described["kinds"][string]): string | null {
  if (value === null || value === undefined) return `CAST(NULL AS ${type})`;
  if (kind?.kind === "text" && typeof value === "string") return `CAST(${quoteLiteral(value)} AS VARCHAR)`;
  if (kind?.kind === "boolean" && typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value !== "number") return null;
  if (kind?.floating) return Number.isNaN(value) ? `CAST('nan' AS ${type})` : value === Infinity ? `CAST('inf' AS ${type})` : value === -Infinity ? `CAST('-inf' AS ${type})` : `CAST(${quoteLiteral(String(value))} AS ${type})`;
  // A whole-number column holds whole numbers, and a column of fixed places (DECIMAL) only what its places say: left to the step in memory.
  if (kind?.kind === "integer" || (kind?.kind === "number" && !/^DECIMAL/.test(type))) return Number.isSafeInteger(value) ? `CAST(${value} AS ${type})` : null;
  return null;
}

const foldAddRows: Folder = async (step, fromSql, engine) => {
  const raw = (step.params as Params).rows;
  const rows = (Array.isArray(raw) ? raw : []).filter((r): r is { values: Record<string, unknown> } => !!r && typeof r === "object" && !!(r as { values?: unknown }).values && typeof (r as { values: unknown }).values === "object");
  const d = await describe(engine, fromSql);
  if (rows.length === 0) return { sql: `SELECT * FROM (${fromSql})`, state: {}, notes: ["No rows added"] };
  if (reserved(d) || d.names.some((n) => d.kinds[n] === null && !/^(DATE|TIMESTAMP|TIME)/.test(d.types[n] ?? ""))) return null;
  const lines: string[] = [];
  for (const [i, row] of rows.entries()) {
    const cells: string[] = [];
    for (const name of d.names) {
      const present = Object.hasOwn(row.values, name);
      const value = present ? (row.values[name] ?? null) : null;
      const sql = cellSql(value, d.types[name], d.kinds[name]);
      if (sql === null) return null;
      cells.push(`${sql} AS ${quoteIdent(name)}`);
    }
    // numbered after every row of the table, in the order they were added
    lines.push(`SELECT ${cells.join(", ")}, CAST(${9_000_000_000_000_000 + i} AS BIGINT) AS _rn`);
  }
  const ignored = new Set(rows.flatMap((r) => Object.keys(r.values)).filter((name) => !d.names.includes(name)));
  const notes = [`Added ${rows.length} row${rows.length === 1 ? "" : "s"}`, ...(ignored.size > 0 ? [`Skipped values for columns that are no longer there: ${[...ignored].join(", ")}`] : [])];
  return { sql: `SELECT * EXCLUDE (_rn) FROM (${numbered(fromSql)} UNION ALL ${lines.join(" UNION ALL ")}) ORDER BY _rn`, state: {}, notes };
};

export const COLUMN_FOLDERS: Record<string, Folder> = {
  "polynomial-features": foldPolynomialFeatures,
  "fill-datetime": foldFillDatetime,
  "add-rows": foldAddRows,
};
