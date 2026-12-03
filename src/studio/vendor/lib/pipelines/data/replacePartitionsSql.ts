// Replacing whole partitions of a table INSIDE the engine — the same rules as replacePartitions.ts, for a table or an incoming batch too big to hold as JavaScript rows. The
// incoming rows say which partitions they cover (by the value in one column); every existing row of those partitions is replaced by the incoming rows of the same partition,
// sitting where the partition's first old row was; partitions the incoming rows don't mention stay as they are; new partitions follow in the order they arrived. Columns are the
// table's own plus any the incoming rows add; both sides are brought to one type first (two numeric types become DOUBLE, any other disagreement becomes text).
//
// This runs the SQL and hands back a SELECT of the resulting table, in the order the JS version gives it; publishing it is the step's job.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { mergedColumnType } from "./upsertSql";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface ReplacePartitionsSqlInput {
  engine: EngineHandle;
  existingRef: string | null;
  incomingRef: string;
  partitionColumn: string;
}

export interface ReplacePartitionsSqlCounts {
  /** Partitions that were in the table and now hold the incoming rows. */
  replaced: number;
  /** Partitions the table didn't have. */
  added: number;
  rowsRemoved: number;
  rowsAdded: number;
  /** Rows the resulting table has / the table had before. */
  rows: number;
  existingRows: number;
}

export type ReplacePartitionsSqlResult =
  | { ok: false; message: string }
  | { ok: true; selectSql: string; counts: ReplacePartitionsSqlCounts; addedColumns: string[]; unchanged: boolean; columns: string[]; cleanup: () => Promise<void> };

async function describe(engine: EngineHandle, ref: string): Promise<{ name: string; type: string }[]> {
  const result = await engine.query(`DESCRIBE SELECT * FROM ${ref}`);
  return result.rows.map((row) => ({ name: String(row[0]), type: String(row[1]) }));
}

export async function replacePartitionsInEngine(input: ReplacePartitionsSqlInput): Promise<ReplacePartitionsSqlResult> {
  const { engine, existingRef, incomingRef, partitionColumn } = input;
  if (!partitionColumn.trim()) return { ok: false, message: "Pick the column that says which partition a row belongs to." };
  const incomingCols = await describe(engine, incomingRef);
  const existingCols = existingRef ? await describe(engine, existingRef) : [];
  const hasIn = (name: string) => incomingCols.some((c) => c.name === name);
  const hasEx = (name: string) => existingCols.some((c) => c.name === name);
  if (!hasIn(partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the rows coming in.` };
  if (existingRef && !hasEx(partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the table being updated.` };

  const names = [...existingCols.map((c) => c.name), ...incomingCols.filter((c) => !hasEx(c.name)).map((c) => c.name)];
  const addedColumns = existingRef ? incomingCols.filter((c) => !hasEx(c.name)).map((c) => c.name) : [];
  const typeOf = new Map<string, string>();
  for (const name of names) {
    const a = existingCols.find((c) => c.name === name)?.type;
    const b = incomingCols.find((c) => c.name === name)?.type;
    typeOf.set(name, a && b ? mergedColumnType(a, b) : (a ?? b)!);
  }
  const aligned = (cols: { name: string; type: string }[]) =>
    names
      .map((name) => {
        const own = cols.find((c) => c.name === name);
        const target = typeOf.get(name)!;
        if (!own) return `CAST(NULL AS ${target}) AS ${q(name)}`;
        return own.type.toUpperCase() === target.toUpperCase() ? q(name) : `CAST(${q(name)} AS ${target}) AS ${q(name)}`;
      })
      .join(", ");
  const colList = names.map(q).join(", ");
  const prefixed = (alias: string) => names.map((n) => `${alias}.${q(n)}`).join(", ");

  const tag = Math.random().toString(36).slice(2, 8);
  const v = (suffix: string) => `__rp_${tag}_${suffix}`;
  const vIn = v("in");
  const vEx = v("ex");
  const vInP = v("inp");
  const vExP = v("exp");
  const vOut = v("out");
  const views = [vIn, vEx, vInP, vExP, vOut];
  const cleanup = async () => {
    for (const name of views) await engine.query(`DROP VIEW IF EXISTS ${q(name)}`).catch(() => {});
  };

  try {
    const part = `CAST(${q(partitionColumn)} AS VARCHAR)`;
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vIn)} AS SELECT row_number() OVER () AS __n, ${aligned(incomingCols)}, ${part} AS __p FROM ${incomingRef}`);
    const incomingRows = Number((await engine.query(`SELECT count(*) FROM ${q(vIn)}`)).rows[0][0]);
    const unassigned = Number((await engine.query(`SELECT count(*) FROM ${q(vIn)} WHERE __p IS NULL`)).rows[0][0]);
    if (unassigned > 0) {
      return { ok: false, message: `${unassigned.toLocaleString()} of the incoming rows ${unassigned === 1 ? "has" : "have"} no value in "${partitionColumn}", so ${unassigned === 1 ? "it" : "they"} can't say which partition to replace.` };
    }
    if (incomingRows === 0) return { ok: false, message: "There are no incoming rows, so no partition to replace." };

    if (existingRef) {
      await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vEx)} AS SELECT row_number() OVER () AS __n, ${aligned(existingCols)}, ${part} AS __p FROM ${existingRef}`);
    } else {
      await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vEx)} AS SELECT CAST(NULL AS BIGINT) AS __n, ${aligned([])}, CAST(NULL AS VARCHAR) AS __p WHERE false`);
    }
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vInP)} AS SELECT __p, min(__n) AS __first FROM ${q(vIn)} GROUP BY __p`);
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vExP)} AS SELECT __p, min(__n) AS __pos FROM ${q(vEx)} WHERE __p IS NOT NULL GROUP BY __p`);
    const existingRows = Number((await engine.query(`SELECT count(*) FROM ${q(vEx)}`)).rows[0][0]);

    const NEW_BASE = 1_000_000_000_000;
    await engine.query(
      `CREATE OR REPLACE TEMP VIEW ${q(vOut)} AS ` +
        // rows of partitions the incoming rows don't cover (or rows with no partition): they stay where they were
        `SELECT 'kept' AS __kind, CAST(e.__n AS DOUBLE) AS __pos, CAST(0 AS DOUBLE) AS __sub, ${prefixed("e")} FROM ${q(vEx)} e WHERE e.__p IS NULL OR NOT EXISTS (SELECT 1 FROM ${q(vInP)} p WHERE p.__p = e.__p) ` +
        `UNION ALL ` +
        // a partition the table has: its new rows sit where its first old row was
        `SELECT 'replaced', CAST(f.__pos AS DOUBLE), CAST(i.__n AS DOUBLE), ${prefixed("i")} FROM ${q(vIn)} i JOIN ${q(vExP)} f ON f.__p = i.__p ` +
        `UNION ALL ` +
        // a partition the table doesn't have: after everything, in the order the partitions arrived
        `SELECT 'added', CAST(${NEW_BASE} + p.__first AS DOUBLE), CAST(i.__n AS DOUBLE), ${prefixed("i")} FROM ${q(vIn)} i JOIN ${q(vInP)} p ON p.__p = i.__p WHERE NOT EXISTS (SELECT 1 FROM ${q(vExP)} f WHERE f.__p = i.__p)`,
    );

    const one = async (sql: string) => Number((await engine.query(sql)).rows[0][0]);
    const replaced = await one(`SELECT count(*) FROM ${q(vInP)} p JOIN ${q(vExP)} f ON f.__p = p.__p`);
    const added = await one(`SELECT count(*) FROM ${q(vInP)} p WHERE NOT EXISTS (SELECT 1 FROM ${q(vExP)} f WHERE f.__p = p.__p)`);
    const rowsRemoved = await one(`SELECT count(*) FROM ${q(vEx)} e WHERE e.__p IS NOT NULL AND EXISTS (SELECT 1 FROM ${q(vInP)} p WHERE p.__p = e.__p)`);
    const rows = await one(`SELECT count(*) FROM ${q(vOut)}`);

    // Unchanged: the result is the table as it already was — same rows, same order, no new column.
    let unchanged = false;
    if (existingRef && addedColumns.length === 0 && rows === existingRows) {
      const sameRow = names.map((n) => `r.${q(n)} IS NOT DISTINCT FROM e.${q(n)}`).join(" AND ");
      const differing = await one(
        `SELECT count(*) FROM (SELECT ${colList}, row_number() OVER (ORDER BY __pos, __sub) AS __rn FROM ${q(vOut)}) r JOIN ${q(vEx)} e ON e.__n = r.__rn WHERE NOT (${sameRow})`,
      );
      unchanged = differing === 0;
    }
    return {
      ok: true,
      selectSql: `SELECT ${colList} FROM ${q(vOut)} ORDER BY __pos, __sub`,
      counts: { replaced, added, rowsRemoved, rowsAdded: incomingRows, rows, existingRows },
      addedColumns,
      unchanged,
      columns: names,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
