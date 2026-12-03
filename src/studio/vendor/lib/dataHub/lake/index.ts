// Delta Lake and Iceberg tables: found in a folder, read as a list of Parquet files (at the newest version or an older one), and queried or copied by the engine reading those files in place.
import { dataFrameToParquet } from "../engine/dataFrameToParquet";
import { quoteIdent, quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import { deltaLatestVersion, deltaRoots, readDeltaTable } from "./delta";
import { icebergRoots, readIcebergTable } from "./iceberg";
import { LakeUnsupportedError, type LakeFile, type LakeFolder, type LakeTable, type ReadLakeOptions } from "./types";

export * from "./types";
export { folderFromFiles, folderFromMap } from "./folder";
export { deltaLatestVersion } from "./delta";
export { readParquetObjects } from "./parquetRows";

export interface LakeTableRef {
  format: "delta" | "iceberg";
  /** The folder of the table inside what was given ("" when it is the folder itself). */
  root: string;
  /** A name to show: the last part of the folder's path. */
  name: string;
}

/** The lakehouse tables in a folder's paths. */
export function detectLakeTables(paths: readonly string[]): LakeTableRef[] {
  const nameOf = (root: string): string => root.split("/").filter(Boolean).pop() ?? "table";
  return [...deltaRoots(paths).map((root) => ({ format: "delta" as const, root, name: nameOf(root) })), ...icebergRoots(paths).map((root) => ({ format: "iceberg" as const, root, name: nameOf(root) }))];
}

export function readLakeTable(folder: LakeFolder, ref: Pick<LakeTableRef, "format" | "root">, options: ReadLakeOptions = {}): Promise<LakeTable> {
  return ref.format === "delta" ? readDeltaTable(folder, ref.root, options) : readIcebergTable(folder, ref.root, options);
}

const DUCK_TYPES: Record<string, string> = { string: "VARCHAR", long: "BIGINT", integer: "INTEGER", int: "INTEGER", short: "SMALLINT", byte: "TINYINT", float: "FLOAT", double: "DOUBLE", boolean: "BOOLEAN", date: "DATE", timestamp: "TIMESTAMP", timestamp_ntz: "TIMESTAMP", binary: "BLOB" };
function duckType(type: string): string {
  const decimal = /^decimal\((\d+),\s*(\d+)\)$/.exec(type);
  if (decimal) return `DECIMAL(${decimal[1]}, ${decimal[2]})`;
  return DUCK_TYPES[type] ?? "VARCHAR";
}

/** The SQL that reads the table's files: each file in place, the partition columns added from the log, files of older schemas given nulls for columns they lack. `nameOf` is the name a file is registered with in the engine. */
export function lakeTableSql(table: LakeTable, nameOf: (file: LakeFile) => string): string {
  const mapped = table.columns.some((c) => c.physicalName);
  const partitions = table.columns.filter((c) => c.partition);
  const selects = table.files.map((file) => {
    const extra = partitions.map((c) => {
      const value = file.partition[c.name];
      return `CAST(${value === null || value === undefined ? "NULL" : quoteLiteral(value)} AS ${duckType(c.type)}) AS ${quoteIdent(c.name)}`;
    });
    return `SELECT *${extra.length > 0 ? `, ${extra.join(", ")}` : ""} FROM read_parquet(${quoteLiteral(nameOf(file))})`;
  });
  if (selects.length === 0) return `SELECT ${table.columns.map((c) => `CAST(NULL AS ${duckType(c.type)}) AS ${quoteIdent(c.name)}`).join(", ") || "1 AS empty"} WHERE false`;
  const union = selects.join("\nUNION ALL BY NAME\n");
  if (!mapped) return union;
  // the files use other names for the columns: give them the table's
  return `SELECT ${table.columns.map((c) => (c.physicalName && !c.partition ? `${quoteIdent(c.physicalName)} AS ${quoteIdent(c.name)}` : quoteIdent(c.name))).join(", ")} FROM (\n${union}\n)`;
}

export interface RegisteredLake {
  sql: string;
  /** Takes the files off the engine again. */
  dispose(): Promise<void>;
}

let registrations = 0;

/** Registers the table's files with the engine (read in place, in ranges, never copied) and gives the SQL that reads them. */
export async function openLakeTable(engine: EngineHandle, folder: LakeFolder, table: LakeTable): Promise<RegisteredLake> {
  const id = ++registrations;
  const names = new Map<string, string>();
  for (const [i, file] of table.files.entries()) {
    const name = `lake${id}-${i}-${file.path.split("/").pop()}`;
    await engine.registerFile(name, await folder.file(file.path));
    names.set(file.path, name);
  }
  return {
    sql: lakeTableSql(table, (file) => names.get(file.path) ?? file.path),
    dispose: async () => {
      for (const name of names.values()) await engine.dropFile(name).catch(() => {});
    },
  };
}

/** The table as one Parquet file (what an import keeps), with its number of rows. The files are read in place; only the result is written. */
export async function lakeTableToParquet(engine: EngineHandle, folder: LakeFolder, table: LakeTable): Promise<{ bytes: Uint8Array; rows: number }> {
  if (table.files.length === 0) {
    const empty = await dataFrameToParquet(engine, { rowCount: 0, columns: table.columns.map((c) => ({ name: c.name, type: "string" as const, values: [] })) });
    return { bytes: empty.bytes, rows: 0 };
  }
  const open = await openLakeTable(engine, folder, table);
  const target = `lake-out-${Date.now()}-${Math.random().toString(36).slice(2)}.parquet`;
  try {
    await engine.query(`COPY (${open.sql}) TO ${quoteLiteral(target)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await engine.readFile(target);
    const rows = Number((await engine.query(`SELECT count(*) FROM (${open.sql})`)).rows[0][0]);
    return { bytes, rows };
  } finally {
    await engine.dropFile(target).catch(() => {});
    await open.dispose();
  }
}

export { LakeUnsupportedError };
