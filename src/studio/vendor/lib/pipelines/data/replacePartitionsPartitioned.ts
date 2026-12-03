// Replacing whole partitions of a table that is KEPT as partitions (lib/dataHub/partitions/manifest.ts): the incoming rows say which partitions they cover (by the value in one
// column); each of those partitions is written as a new Parquet file and swapped into the manifest; every other partition is the very same blob as before. So a run that changes
// one month of a ten-year table writes one month of data, and the engine only ever reads the incoming rows — never the rest of the table.
//
// The rules are the other versions' (replacePartitions.ts, replacePartitionsSql.ts) at the grain of a partition: a partition that arrives again is replaced by the rows that
// arrived for it (in the order they arrived); partitions that don't arrive stay; new partitions follow in the order they arrived; the columns are the table's own plus any the
// incoming rows add (older partitions read the new ones as empty); a row with no partition value is refused. What is different, and said so: rows are grouped by partition (a
// table that was one file is cut into partitions the first time, by the order each partition first appears), and a column that changes KIND between the table and the incoming rows
// (a number that arrives as text) is refused, not turned into text — each partition keeps its own types, so the fix is to cast it first.

import { quoteLiteral } from "@/lib/dataHub/engine/sql";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { MANIFEST_KIND, partitionFilePath, type PartitionEntry, type PartitionManifest } from "@/lib/dataHub/partitions/manifest";
import { putBlob } from "@/lib/dataHub/storage/opfs";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

export type ExistingTable = { kind: "none" } | { kind: "partitioned"; manifest: PartitionManifest } | { kind: "single"; ref: string };

export interface PartitionedMergeInput {
  projectId: string;
  engine: EngineHandle;
  incomingRef: string;
  existing: ExistingTable;
  partitionColumn: string;
}

export type PartitionedMergeResult =
  | { ok: false; message: string }
  | {
      ok: true;
      manifest: PartitionManifest;
      /** Partitions that were in the table and now hold the incoming rows. */
      replaced: number;
      /** Partitions the table didn't have. */
      added: number;
      /** Partitions that arrived and already held exactly these rows. */
      unchangedPartitions: number;
      rowsRemoved: number;
      rowsAdded: number;
      rows: number;
      existingRows: number;
      addedColumns: string[];
      /** The table was one file and is now cut into partitions. */
      converted: boolean;
      /** The result is the table as it already was (same partitions, same bytes, no new column). */
      unchanged: boolean;
      /** Partition files written by this merge (the rest are the same files as before). */
      filesWritten: number;
      cleanup: () => Promise<void>;
    };

const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL.*)$/i;

/** DuckDB's own name for the type two columns of one table read as: equal, or DOUBLE for two numbers of different widths. null: they do not agree. */
export function unifiedType(a: string, b: string): string | null {
  if (a.toUpperCase() === b.toUpperCase()) return a;
  if (NUMERIC.test(a) && NUMERIC.test(b)) return "DOUBLE";
  return null;
}

async function describe(engine: EngineHandle, ref: string): Promise<{ name: string; type: string }[]> {
  const result = await engine.query(`DESCRIBE SELECT * FROM ${ref}`);
  return result.rows.map((row) => ({ name: String(row[0]), type: String(row[1]) }));
}

/** Writes the rows of a SELECT as one Parquet file kept by content hash. */
async function writePartition(projectId: string, engine: EngineHandle, selectSql: string): Promise<{ hash: string; bytes: number }> {
  const out = `part-${crypto.randomUUID()}.parquet`;
  try {
    await engine.query(`COPY (${selectSql}) TO ${quoteLiteral(out)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await engine.readFile(out);
    const stored = await putBlob(projectId, new File([new Uint8Array(bytes)], "part.parquet", { type: "application/vnd.apache.parquet" }));
    return { hash: stored.hash, bytes: stored.size };
  } finally {
    await engine.dropFile(out).catch(() => {});
  }
}

interface SliceTable {
  /** Temp view over the rows, numbered in the order they were read, with their partition key in `__p`. */
  view: string;
  keys: { key: string; first: number; rows: number }[];
}

/** A view of `ref` numbered in reading order with each row's partition key; refuses rows with no partition value. Returns the partitions in the order they first appear. */
async function sliceByPartition(engine: EngineHandle, ref: string, columns: { name: string }[], partitionColumn: string, view: string, what: string): Promise<{ ok: false; message: string } | ({ ok: true } & SliceTable)> {
  const list = columns.map((c) => q(c.name)).join(", ");
  await engine.query(`CREATE OR REPLACE TEMP VIEW ${q(view)} AS SELECT row_number() OVER () AS __n, ${list}, CAST(${q(partitionColumn)} AS VARCHAR) AS __p FROM ${ref}`);
  const unassigned = Number((await engine.query(`SELECT count(*) FROM ${q(view)} WHERE __p IS NULL`)).rows[0][0]);
  if (unassigned > 0) {
    return {
      ok: false,
      message:
        what === "incoming"
          ? `${unassigned.toLocaleString()} of the incoming rows ${unassigned === 1 ? "has" : "have"} no value in "${partitionColumn}", so ${unassigned === 1 ? "it" : "they"} can't say which partition to replace.`
          : `${unassigned.toLocaleString()} row${unassigned === 1 ? "" : "s"} of the table ${unassigned === 1 ? "has" : "have"} no value in "${partitionColumn}". A table kept in partitions needs every row to belong to one, so it can't be cut up until they have a value.`,
    };
  }
  const grouped = await engine.query(`SELECT __p, min(__n) AS first, count(*) AS rows FROM ${q(view)} GROUP BY __p ORDER BY first`);
  return { ok: true, view, keys: grouped.rows.map((r) => ({ key: String(r[0]), first: Number(r[1]), rows: Number(r[2]) })) };
}

/** A single-file table cut into partitions, in the order each partition first appears. */
async function convertToPartitions(input: PartitionedMergeInput, ref: string, cleanupViews: string[]): Promise<{ ok: false; message: string } | { ok: true; manifest: PartitionManifest; rows: number }> {
  const { engine, projectId, partitionColumn } = input;
  const columns = await describe(engine, ref);
  if (!columns.some((c) => c.name === partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the table being updated.` };
  const view = `__pp_${Math.random().toString(36).slice(2, 8)}_table`;
  cleanupViews.push(view);
  const sliced = await sliceByPartition(engine, ref, columns, partitionColumn, view, "table");
  if (!sliced.ok) return sliced;
  const list = columns.map((c) => q(c.name)).join(", ");
  const partitions: PartitionEntry[] = [];
  for (const slice of sliced.keys) {
    const written = await writePartition(projectId, engine, `SELECT ${list} FROM ${q(view)} WHERE __p = ${quoteLiteral(slice.key)} ORDER BY __n`);
    partitions.push({ key: slice.key, path: partitionFilePath(slice.key), rowCount: slice.rows, bytes: written.bytes, hash: written.hash });
  }
  return { ok: true, manifest: { kind: MANIFEST_KIND, version: 1, partitionColumn, columns: columns.map((c) => ({ name: c.name, type: c.type })), partitions }, rows: partitions.reduce((n, p) => n + p.rowCount, 0) };
}

export async function replacePartitionsPartitioned(input: PartitionedMergeInput): Promise<PartitionedMergeResult> {
  const { engine, projectId, incomingRef, partitionColumn } = input;
  if (!partitionColumn.trim()) return { ok: false, message: "Pick the column that says which partition a row belongs to." };

  const views: string[] = [];
  const cleanup = async () => {
    for (const view of views) await engine.query(`DROP VIEW IF EXISTS ${q(view)}`).catch(() => {});
  };
  try {
    const incomingCols = await describe(engine, incomingRef);
    if (!incomingCols.some((c) => c.name === partitionColumn)) return { ok: false, message: `The partition column "${partitionColumn}" isn't in the rows coming in.` };

    // The table as partitions: as it is, cut up now, or nothing yet.
    let base: PartitionManifest | null = null;
    let converted = false;
    if (input.existing.kind === "partitioned") {
      base = input.existing.manifest;
      if (base.partitionColumn !== partitionColumn) {
        return {
          ok: false,
          message: base.partitionColumn
            ? `This table is kept in partitions of "${base.partitionColumn}", not "${partitionColumn}". Keep to the same column, or write to another table.`
            : `This table is kept in chunks, not in partitions of "${partitionColumn}". Write to another table.`,
        };
      }
    } else if (input.existing.kind === "single") {
      const cut = await convertToPartitions(input, input.existing.ref, views);
      if (!cut.ok) return cut;
      base = cut.manifest;
      converted = true;
    }
    const existingRows = base ? base.partitions.reduce((n, p) => n + p.rowCount, 0) : 0;

    // Columns: the table's own, then any the incoming rows add. A column both have must be the same kind.
    const baseColumns = base?.columns ?? [];
    const columns = baseColumns.map((c) => ({ ...c }));
    const addedColumns: string[] = [];
    for (const col of incomingCols) {
      const own = columns.find((c) => c.name === col.name);
      if (!own) {
        columns.push({ name: col.name, type: col.type });
        if (base) addedColumns.push(col.name);
        continue;
      }
      const unified = unifiedType(own.type, col.type);
      if (!unified) {
        return {
          ok: false,
          message: `The column "${col.name}" is ${own.type} in the table and ${col.type} in the rows coming in. A table kept in partitions keeps each partition's own types, so cast it to one kind first (a Run SQL step can).`,
        };
      }
      own.type = unified;
    }

    const inView = `__pp_${Math.random().toString(36).slice(2, 8)}_in`;
    views.push(inView);
    const sliced = await sliceByPartition(engine, incomingRef, incomingCols, partitionColumn, inView, "incoming");
    if (!sliced.ok) return sliced;
    if (sliced.keys.length === 0) return { ok: false, message: "There are no incoming rows, so no partition to replace." };
    const rowsAdded = sliced.keys.reduce((n, k) => n + k.rows, 0);

    // Each arriving partition as one file, with every column of the table (the ones the rows don't have, empty).
    // (a column both have is written as the kind the table reads it as, so the same rows always give the same bytes)
    const select = columns
      .map((c) => {
        const own = incomingCols.find((i) => i.name === c.name);
        if (!own) return `CAST(NULL AS ${c.type}) AS ${q(c.name)}`;
        return own.type.toUpperCase() === c.type.toUpperCase() ? q(c.name) : `CAST(${q(c.name)} AS ${c.type}) AS ${q(c.name)}`;
      })
      .join(", ");
    const written = new Map<string, PartitionEntry>();
    for (const slice of sliced.keys) {
      const file = await writePartition(projectId, engine, `SELECT ${select} FROM ${q(inView)} WHERE __p = ${quoteLiteral(slice.key)} ORDER BY __n`);
      written.set(slice.key, { key: slice.key, path: partitionFilePath(slice.key), rowCount: slice.rows, bytes: file.bytes, hash: file.hash });
    }

    // The new partition list: replaced partitions keep their place, new ones follow in arrival order.
    const partitions: PartitionEntry[] = [];
    let replaced = 0;
    let unchangedPartitions = 0;
    let rowsRemoved = 0;
    let filesWritten = 0;
    const seen = new Set<string>();
    for (const old of base?.partitions ?? []) {
      const fresh = written.get(old.key);
      if (!fresh) {
        partitions.push(old);
        continue;
      }
      seen.add(old.key);
      replaced++;
      rowsRemoved += old.rowCount;
      // The same bytes: the partition already held exactly these rows (and no column was added to it).
      if (fresh.hash === old.hash) unchangedPartitions++;
      else filesWritten++;
      partitions.push(fresh);
    }
    let added = 0;
    for (const slice of sliced.keys) {
      if (seen.has(slice.key)) continue;
      partitions.push(written.get(slice.key)!);
      added++;
      filesWritten++;
    }

    const unchanged = !!base && !converted && addedColumns.length === 0 && added === 0 && unchangedPartitions === replaced;
    const manifest: PartitionManifest = { kind: MANIFEST_KIND, version: 1, partitionColumn, columns, partitions };
    return {
      ok: true,
      manifest,
      replaced,
      added,
      unchangedPartitions,
      rowsRemoved,
      rowsAdded,
      rows: partitions.reduce((n, p) => n + p.rowCount, 0),
      existingRows,
      addedColumns,
      converted,
      unchanged,
      filesWritten,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
