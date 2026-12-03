// Merging rows into a table by key INSIDE the engine, for a table or an incoming batch too big to hold as JavaScript rows. It is the same merge as upsertRows.ts, rule for
// rule — an incoming row replaces the row with its key where that row stood, a new key is added after the rest in the order its first row arrived, the last incoming row for
// a key wins, a key the table held twice collapses into one, a row with no key can't be matched, and the two optional ways of deleting — so a table that grows past the
// ceiling of the JS merge doesn't change what the merge means. What is compared is how values read: both sides' columns are first brought to one type (a column that is numeric
// on both sides becomes DOUBLE, any other disagreement becomes text), then keys and rows are compared as typed values.
//
// This builds and runs the SQL; it makes the merged table available as a SELECT (ordered as the JS merge orders it) and reports the same counts. Publishing it is the step's job
// (assets/publishQueryAsVersion.ts), so the merged rows never become JavaScript values.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { UpsertDeletes } from "./upsertRows";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const lit = (text: string) => `'${text.replaceAll("'", "''")}'`;

const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL)/i;
const isNumeric = (type: string) => NUMERIC.test(type);

/** The one type a column has once both sides are brought together: the same type stays; two numeric types become DOUBLE; anything else becomes text. */
export function mergedColumnType(a: string, b: string): string {
  if (a.toUpperCase() === b.toUpperCase()) return a;
  if (isNumeric(a) && isNumeric(b)) return "DOUBLE";
  return "VARCHAR";
}

export interface UpsertSqlInput {
  engine: EngineHandle;
  /** The table being updated as something FROM can read, or null when there is none yet. */
  existingRef: string | null;
  /** The rows being merged in. */
  incomingRef: string;
  keyColumns: string[];
  deletes?: UpsertDeletes;
}

export interface UpsertSqlCounts {
  added: number;
  updated: number;
  unchanged: number;
  deleted: number;
  deletesNotFound: number;
  duplicatesInIncoming: number;
  addedColumns: string[];
  /** Rows the merged table has. */
  rows: number;
  /** Rows the table had before. */
  existingRows: number;
  incomingRows: number;
}

export type UpsertSqlResult =
  | { ok: false; message: string }
  | {
      ok: true;
      /** The merged table, in the order the JS merge gives it. */
      selectSql: string;
      counts: UpsertSqlCounts;
      columns: string[];
      /** Drops the views this made on the engine; call it when the SELECT has been used. */
      cleanup: () => Promise<void>;
    };

async function describe(engine: EngineHandle, ref: string): Promise<{ name: string; type: string }[]> {
  const result = await engine.query(`DESCRIBE SELECT * FROM ${ref}`);
  return result.rows.map((row) => ({ name: String(row[0]), type: String(row[1]) }));
}

export async function upsertInEngine(input: UpsertSqlInput): Promise<UpsertSqlResult> {
  const { engine, existingRef, incomingRef, keyColumns, deletes = {} } = input;
  if (keyColumns.length === 0) return { ok: false, message: "Pick at least one key column. It says which rows are the same row." };

  const incomingCols = await describe(engine, incomingRef);
  const existingCols = existingRef ? await describe(engine, existingRef) : [];
  const hasIn = (name: string) => incomingCols.some((c) => c.name === name);
  const hasEx = (name: string) => existingCols.some((c) => c.name === name);
  for (const key of keyColumns) {
    if (!hasIn(key)) return { ok: false, message: `The key column "${key}" isn't in the rows being merged in.` };
    if (existingRef && !hasEx(key)) return { ok: false, message: `The key column "${key}" isn't in the table being updated.` };
  }
  if (deletes.flag && !hasIn(deletes.flag.column)) return { ok: false, message: `The column "${deletes.flag.column}" that marks a delete isn't in the rows being merged in.` };

  // The merged columns: the table's own, then the ones only the incoming rows have.
  const names = [...existingCols.map((c) => c.name), ...incomingCols.filter((c) => !hasEx(c.name)).map((c) => c.name)];
  const addedColumns = existingRef ? incomingCols.filter((c) => !hasEx(c.name)).map((c) => c.name) : [];
  const typeOf = new Map<string, string>();
  for (const name of names) {
    const a = existingCols.find((c) => c.name === name)?.type;
    const b = incomingCols.find((c) => c.name === name)?.type;
    typeOf.set(name, a && b ? mergedColumnType(a, b) : (a ?? b)!);
  }

  /** One side's columns, brought to the merged types, with NULL where it has none. */
  const aligned = (cols: { name: string; type: string }[]) =>
    names
      .map((name) => {
        const own = cols.find((c) => c.name === name);
        const target = typeOf.get(name)!;
        if (!own) return `CAST(NULL AS ${target}) AS ${q(name)}`;
        return own.type.toUpperCase() === target.toUpperCase() ? q(name) : `CAST(${q(name)} AS ${target}) AS ${q(name)}`;
      })
      .join(", ");

  const tag = Math.random().toString(36).slice(2, 8);
  const view = (suffix: string) => `__up_${tag}_${suffix}`;
  const vIn = view("in");
  const vEx = view("ex");
  const vLast = view("last");
  const vExx = view("exx");
  const vTagged = view("tagged");
  const views = [vIn, vEx, vLast, vExx, vTagged];
  const cleanup = async () => {
    for (const name of views) await engine.query(`DROP VIEW IF EXISTS ${q(name)}`).catch(() => {});
  };

  try {
    const keyText = `concat_ws(chr(1), ${keyColumns.map((k) => `CAST(${q(k)} AS VARCHAR)`).join(", ")})`;
    const keyMissing = keyColumns.map((k) => `${q(k)} IS NULL`).join(" OR ");
    const flag = deletes.flag;
    const isDelete = flag ? `coalesce(lower(trim(CAST(${q(flag.column)} AS VARCHAR))) = ${lit(flag.value.trim().toLowerCase())}, false)` : "false";
    const colList = names.map(q).join(", ");
    const prefixed = (alias: string) => names.map((n) => `${alias}.${q(n)}`).join(", ");

    // Incoming rows: numbered in the order they arrived, each with its key text and whether it is marked as a delete.
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vIn)} AS SELECT row_number() OVER () AS __n, ${aligned(incomingCols)} FROM ${incomingRef}`);
    const keyless = Number((await engine.query(`SELECT count(*) FROM ${q(vIn)} WHERE ${keyMissing}`)).rows[0][0]);
    if (keyless > 0) return { ok: false, message: `${keyless.toLocaleString()} of the rows being merged in ${keyless === 1 ? "has" : "have"} no value in a key column, so it can't be matched to a row.` };

    // The last incoming row of each key wins; the position of its FIRST row decides where a new key goes.
    await engine.query(
      `CREATE OR REPLACE TEMP VIEW ${q(vLast)} AS SELECT ${colList}, __k, __first, __del FROM (` +
        `SELECT ${colList}, ${keyText} AS __k, ${isDelete} AS __del, min(__n) OVER (PARTITION BY ${keyText}) AS __first, row_number() OVER (PARTITION BY ${keyText} ORDER BY __n DESC) AS __rk FROM ${q(vIn)}` +
        `) WHERE __rk = 1`,
    );
    const incomingRows = Number((await engine.query(`SELECT count(*) FROM ${q(vIn)}`)).rows[0][0]);
    const distinctKeys = Number((await engine.query(`SELECT count(*) FROM ${q(vLast)}`)).rows[0][0]);

    // The table: numbered as it stands, each row with its key text (NULL when the key is missing) and whether it is the first row of its key.
    if (existingRef) {
      await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vEx)} AS SELECT row_number() OVER () AS __n, ${aligned(existingCols)} FROM ${existingRef}`);
    } else {
      await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vEx)} AS SELECT CAST(NULL AS BIGINT) AS __n, ${aligned([])} WHERE false`);
    }
    await engine.query(
      `CREATE OR REPLACE TEMP VIEW ${q(vExx)} AS SELECT ${colList}, __n, (${keyMissing}) AS __miss, CASE WHEN ${keyMissing} THEN NULL ELSE ${keyText} END AS __k, ` +
        `CASE WHEN ${keyMissing} THEN 1 ELSE row_number() OVER (PARTITION BY ${keyText} ORDER BY __n) END AS __rn FROM ${q(vEx)}`,
    );
    const existingRows = Number((await engine.query(`SELECT count(*) FROM ${q(vExx)}`)).rows[0][0]);

    const sameRow = names.map((n) => `e.${q(n)} IS NOT DISTINCT FROM l.${q(n)}`).join(" AND ");
    const missingMode = deletes.missing === true;
    const inLast = `EXISTS (SELECT 1 FROM ${q(vLast)} l WHERE l.__k = e.__k)`;
    const NEW_BASE = 1_000_000_000_000;
    await engine.query(
      `CREATE OR REPLACE TEMP VIEW ${q(vTagged)} AS ` +
        // table rows the incoming rows don't mention: kept — or, when the incoming rows are the whole table, gone (rows with no key can't be matched and stay)
        `SELECT CASE WHEN ${missingMode ? "e.__miss" : "true"} THEN 'kept' ELSE 'deleted' END AS __kind, CAST(e.__n AS DOUBLE) AS __pos, ${prefixed("e")} FROM ${q(vExx)} e WHERE e.__miss OR NOT ${inLast} ` +
        `UNION ALL ` +
        // the first table row of a key the incoming rows have: replaced where it stood, or removed if the incoming row is a delete
        `SELECT CASE WHEN l.__del THEN 'deleted' WHEN ${sameRow} THEN 'same' ELSE 'updated' END, CAST(e.__n AS DOUBLE), ${prefixed("l")} FROM ${q(vExx)} e JOIN ${q(vLast)} l ON l.__k = e.__k WHERE e.__rn = 1 ` +
        `UNION ALL ` +
        // keys the table doesn't have: added after everything, in the order they arrived — or nothing, for a delete of a row that isn't there
        `SELECT CASE WHEN l.__del THEN 'absent' ELSE 'added' END, CAST(${NEW_BASE} + l.__first AS DOUBLE), ${prefixed("l")} FROM ${q(vLast)} l WHERE NOT EXISTS (SELECT 1 FROM ${q(vExx)} e WHERE e.__k = l.__k)`,
    );

    const kinds = new Map<string, number>();
    for (const row of (await engine.query(`SELECT __kind, count(*) FROM ${q(vTagged)} GROUP BY __kind`)).rows) kinds.set(String(row[0]), Number(row[1]));
    const count = (kind: string) => kinds.get(kind) ?? 0;
    const counts: UpsertSqlCounts = {
      added: count("added"),
      updated: count("updated"),
      unchanged: count("kept") + count("same"),
      deleted: count("deleted"),
      deletesNotFound: count("absent"),
      duplicatesInIncoming: incomingRows - distinctKeys,
      addedColumns,
      rows: count("added") + count("updated") + count("kept") + count("same"),
      existingRows,
      incomingRows,
    };
    return { ok: true, selectSql: `SELECT ${colList} FROM ${q(vTagged)} WHERE __kind IN ('kept', 'same', 'updated', 'added') ORDER BY __pos`, counts, columns: names, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
