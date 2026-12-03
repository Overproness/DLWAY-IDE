// Assigning train / validation / test INSIDE the engine — the Split dataset step for a table too big to hold as JavaScript rows. The same modes as the transform it stands in for
// (lib/ml/preprocessing/transforms/mlprep/splitDataset.ts): random (shuffle, then cut), stratified (shuffle within each class of a column, then cut each class by the same
// fractions) and sequential (no shuffle: the earliest rows train, so no future row leaks into training).
//
// What differs, and is said so in the step: the shuffle is a seeded hash of each row's position, not the transform's random-number generator, so a big table is split the
// same way every time for a seed, but not the way a small one with the same seed would be. And for a shuffled mode the rows are WRITTEN in that shuffled order: the training step
// reads the table a page at a time, and a table that arrives sorted by its label (a common thing) would otherwise give it pages of one class each.
//
// Runs the SQL and hands back a SELECT of the result; publishing it is the step's job.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { SplitMode } from "../ml/splitDefaults";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface SplitSqlInput {
  engine: EngineHandle;
  /** SQL that reads the whole table. */
  tableSql: string;
  trainFraction: number;
  valFraction: number;
  mode: SplitMode;
  seed: number;
  stratifyColumn?: string;
}

export type SplitSqlResult =
  | { ok: false; message: string }
  | { ok: true; selectSql: string; counts: { train: number; val: number; test: number; total: number }; columns: string[]; cleanup: () => Promise<void> };

export async function splitInEngine(input: SplitSqlInput): Promise<SplitSqlResult> {
  const { engine, tableSql } = input;
  const described = await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`);
  const all = described.rows.map((r) => String(r[0]));
  const kept = all.filter((name) => name !== "split");
  if (input.mode === "stratified") {
    if (!input.stratifyColumn || !all.includes(input.stratifyColumn)) return { ok: false, message: `The stratify column "${input.stratifyColumn ?? ""}" isn't in this dataset.` };
  }

  const tag = Math.random().toString(36).slice(2, 8);
  const vNum = `__sp_${tag}_num`;
  const vOut = `__sp_${tag}_out`;
  const cleanup = async () => {
    for (const view of [vNum, vOut]) await engine.query(`DROP VIEW IF EXISTS ${q(view)}`).catch(() => {});
  };
  try {
    const exclude = all.includes("split") ? ` EXCLUDE (${q("split")})` : "";
    await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(vNum)} AS SELECT row_number() OVER () AS __n, *${exclude} FROM ${tableSql}`);
    const total = Number((await engine.query(`SELECT count(*) FROM ${q(vNum)}`)).rows[0][0]);
    if (total < 3) return { ok: false, message: `This dataset has only ${total} row(s), too few to split into train, validation and test.` };
    if (input.mode === "stratified") {
      const column = `CAST(${q(input.stratifyColumn!)} AS VARCHAR)`;
      const unique = Number((await engine.query(`SELECT count(DISTINCT ${column}) FROM ${q(vNum)}`)).rows[0][0]);
      if (unique > 20 && unique / total > 0.5) {
        return { ok: false, message: `"${input.stratifyColumn}" has ${unique} distinct values across ${total} rows, it looks like an ID rather than a class, so stratifying on it would not keep class proportions.` };
      }
    }

    // A seeded hash of the row's position: the same table and seed always give the same shuffle.
    const key = `hash(CAST(__n AS BIGINT) + ${Math.trunc(input.seed) * 1_000_003})`;
    const train = Number(input.trainFraction);
    const val = Number(input.valFraction);
    const classes = input.mode === "stratified" ? `CAST(${q(input.stratifyColumn!)} AS VARCHAR)` : null;
    const rank = input.mode === "sequential" ? "__n" : classes ? `row_number() OVER (PARTITION BY ${classes} ORDER BY __k)` : "row_number() OVER (ORDER BY __k)";
    const size = classes ? `count(*) OVER (PARTITION BY ${classes})` : "count(*) OVER ()";
    await engine.query(
      `CREATE OR REPLACE TEMP VIEW ${q(vOut)} AS SELECT *, CASE WHEN __r <= round(CAST(__c AS DOUBLE) * ${train}) THEN 'train' WHEN __r <= round(CAST(__c AS DOUBLE) * ${train}) + round(CAST(__c AS DOUBLE) * ${val}) THEN 'val' ELSE 'test' END AS split ` +
        `FROM (SELECT *, ${rank} AS __r, ${size} AS __c FROM (SELECT *, ${key} AS __k FROM ${q(vNum)}))`,
    );
    // How many rows each partition gets follows from the group sizes alone, so the shuffle is not run (and sorted) twice just to count it.
    const groupSizes = classes ? (await engine.query(`SELECT count(*) FROM ${q(vNum)} GROUP BY ${classes}`)).rows.map((r) => Number(r[0])) : [total];
    const counts = { train: 0, val: 0, test: 0, total };
    for (const size of groupSizes) {
      const t = Math.round(size * train);
      const v = Math.min(Math.round(size * val), size - t);
      counts.train += t;
      counts.val += v;
      counts.test += size - t - v;
    }
    const order = input.mode === "sequential" ? "__n" : "__k";
    const columns = [...kept, "split"];
    return { ok: true, selectSql: `SELECT ${columns.map(q).join(", ")} FROM ${q(vOut)} ORDER BY ${order}`, counts, columns, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
