// Finding the rows of a dataset that are new since the version a step read last time, INSIDE the engine — the same rules as newRows.ts, for a version too big to hold as
// JavaScript rows. Rows are compared on the columns both versions have; with no key a row is new when the newest data holds more copies of it than the older did (a multiset
// difference, so duplicates are counted); with a key, a row is new when its key wasn't there, and with "include changed" a row whose key was there but whose other values aren't
// among that key's earlier ones counts too. Values compare by how they read: the shared columns are brought to one type first (two numeric types become DOUBLE, any other
// disagreement becomes text), and an empty cell compares equal to another empty cell.
//
// This runs the SQL and hands back a SELECT of the new rows, in their original order and with the newest data's own columns and types; publishing it is the step's job.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { mergedColumnType } from "./upsertSql";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface NewRowsSqlInput {
  engine: EngineHandle;
  /** The newest data, as something FROM can read. */
  currentRef: string;
  /** The version read last time. */
  previousRef: string;
  /** Empty: compare whole rows. */
  keyColumns: string[];
  includeChanged: boolean;
}

export type NewRowsSqlResult =
  | { ok: false; message: string }
  | {
      ok: true;
      /** The new rows: the newest data's columns, in its order. */
      selectSql: string;
      newCount: number;
      changedCount: number;
      /** Columns only the newest data has / only the older data had. */
      added: string[];
      removed: string[];
      columns: string[];
      cleanup: () => Promise<void>;
    };

async function describe(engine: EngineHandle, ref: string): Promise<{ name: string; type: string }[]> {
  const result = await engine.query(`DESCRIBE SELECT * FROM ${ref}`);
  return result.rows.map((row) => ({ name: String(row[0]), type: String(row[1]) }));
}

export async function findNewRowsInEngine(input: NewRowsSqlInput): Promise<NewRowsSqlResult> {
  const { engine, currentRef, previousRef, keyColumns, includeChanged } = input;
  const currentCols = await describe(engine, currentRef);
  const previousCols = await describe(engine, previousRef);
  const hasCurrent = (name: string) => currentCols.some((c) => c.name === name);
  const hasPrevious = (name: string) => previousCols.some((c) => c.name === name);
  for (const key of keyColumns) {
    if (!hasCurrent(key)) return { ok: false, message: `The key column "${key}" isn't in the newest data.` };
    if (!hasPrevious(key)) return { ok: false, message: `The key column "${key}" wasn't in the data read last time, so the two can't be matched up.` };
  }
  const shared = currentCols.filter((c) => hasPrevious(c.name)).map((c) => c.name);
  const added = currentCols.filter((c) => !hasPrevious(c.name)).map((c) => c.name);
  const removed = previousCols.filter((c) => !hasCurrent(c.name)).map((c) => c.name);
  const columns = currentCols.map((c) => c.name);
  const colList = columns.map(q).join(", ");

  const tag = Math.random().toString(36).slice(2, 8);
  const vCur = `__nr_${tag}_cur`;
  const vPrev = `__nr_${tag}_prev`;
  const vFound = `__nr_${tag}_found`;
  const views = [vCur, vPrev, vFound];
  const cleanup = async () => {
    for (const name of views) await engine.query(`DROP VIEW IF EXISTS ${q(name)}`).catch(() => {});
  };

  try {
    // Nothing to compare on: every row counts as new.
    if (shared.length === 0) {
      const total = Number((await engine.query(`SELECT count(*) FROM ${currentRef}`)).rows[0][0]);
      return { ok: true, selectSql: `SELECT ${colList} FROM ${currentRef}`, newCount: total, changedCount: 0, added, removed, columns, cleanup };
    }

    /** A shared column as text for comparing, brought to the type both sides will be read as. */
    const typeFor = (name: string) => mergedColumnType(currentCols.find((c) => c.name === name)!.type, previousCols.find((c) => c.name === name)!.type);
    const comparable = (name: string, side: "cur" | "prev") => {
      const own = (side === "cur" ? currentCols : previousCols).find((c) => c.name === name)!.type;
      const target = typeFor(name);
      const value = own.toUpperCase() === target.toUpperCase() ? q(name) : `CAST(${q(name)} AS ${target})`;
      return `coalesce(CAST(${value} AS VARCHAR), chr(0))`;
    };
    const sig = (side: "cur" | "prev") => `concat_ws(chr(1), ${shared.map((n) => comparable(n, side)).join(", ")})`;
    const key = (side: "cur" | "prev") => `concat_ws(chr(1), ${keyColumns.map((n) => comparable(n, side)).join(", ")})`;

    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vCur)} AS SELECT row_number() OVER () AS __n, ${colList}, ${sig("cur")} AS __sig${keyColumns.length > 0 ? `, ${key("cur")} AS __key` : ""} FROM ${currentRef}`);
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vPrev)} AS SELECT ${sig("prev")} AS __sig${keyColumns.length > 0 ? `, ${key("prev")} AS __key` : ""} FROM ${previousRef}`);

    if (keyColumns.length === 0) {
      // A row is new while the newest data holds more copies of it than the older data did.
      await engine.query(
        `CREATE OR REPLACE TEMP VIEW ${q(vFound)} AS SELECT ${colList}, __n, 'new' AS __kind FROM (` +
          `SELECT c.*, row_number() OVER (PARTITION BY c.__sig ORDER BY c.__n) AS __rk, coalesce(p.cnt, 0) AS __had FROM ${q(vCur)} c LEFT JOIN (SELECT __sig, count(*) AS cnt FROM ${q(vPrev)} GROUP BY __sig) p ON p.__sig = c.__sig` +
          `) WHERE __rk > __had`,
      );
    } else {
      // A row is new when its key wasn't there — or, with "include changed", when it was but this version of the row wasn't one of its earlier ones.
      await engine.query(
        `CREATE OR REPLACE TEMP VIEW ${q(vFound)} AS SELECT ${colList}, __n, CASE WHEN NOT EXISTS (SELECT 1 FROM ${q(vPrev)} p WHERE p.__key = c.__key) THEN 'new' ELSE 'changed' END AS __kind ` +
          `FROM ${q(vCur)} c WHERE NOT EXISTS (SELECT 1 FROM ${q(vPrev)} p WHERE p.__key = c.__key)` +
          (includeChanged ? ` OR NOT EXISTS (SELECT 1 FROM ${q(vPrev)} p WHERE p.__key = c.__key AND p.__sig = c.__sig)` : ""),
      );
    }
    const kinds = new Map<string, number>();
    for (const row of (await engine.query(`SELECT __kind, count(*) FROM ${q(vFound)} GROUP BY __kind`)).rows) kinds.set(String(row[0]), Number(row[1]));
    return {
      ok: true,
      selectSql: `SELECT ${colList} FROM ${q(vFound)} ORDER BY __n`,
      newCount: kinds.get("new") ?? 0,
      changedCount: kinds.get("changed") ?? 0,
      added,
      removed,
      columns,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
