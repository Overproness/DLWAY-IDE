// Reading a table kept as partitions (manifest.ts) through the engine: every partition's file is registered and the engine reads them as one table. Nothing becomes JavaScript
// rows here and no combined file is made — the engine opens only the byte ranges a query needs, of the partitions it needs.
//
// A reader that can only be handed ONE file (an export that wants one Parquet, a place that writes a single file) uses combinePartitions, which has the engine write the
// partitions out as one Parquet file: the compressed bytes pass through memory, never the rows.

import { getBlobByHash } from "../storage/opfs";
import { quoteLiteral } from "../engine/sql";
import type { EngineHandle } from "../engine/types";
import type { DatasetAsset } from "../model/types";
import { isPartitionManifestAsset, parseManifest, partitionReaderSql, registeredPartitionName, type PartitionManifest } from "./manifest";

export class PartitionedTableError extends Error {}

/** The manifest a partitioned version's primary asset holds. Throws, saying what is wrong, when it is missing or damaged. */
export async function readManifest(projectId: string, asset: Pick<DatasetAsset, "formatId" | "blob" | "path">): Promise<PartitionManifest> {
  if (!isPartitionManifestAsset(asset)) throw new PartitionedTableError(`"${asset.path}" is not a partitioned table's manifest.`);
  if (!asset.blob) throw new PartitionedTableError("The partitioned table's manifest has no stored file.");
  const file = await getBlobByHash(projectId, asset.blob.hash);
  if (!file) throw new PartitionedTableError("The partitioned table's manifest is not in this browser's storage.");
  const manifest = parseManifest(await file.text());
  if (!manifest) throw new PartitionedTableError("The partitioned table's manifest is damaged and cannot be read.");
  return manifest;
}

/**
 * Registers every partition under `name` (`<name>.p0.parquet`, `<name>.p1.parquet`, …) and returns the SQL that reads them all as one table. A partition whose file is not in
 * storage is named in the error rather than left out: a table with a missing month is wrong, not smaller.
 */
export async function registerPartitions(projectId: string, manifest: PartitionManifest, engine: EngineHandle, name: string): Promise<string> {
  return (await registerPartitionsDetailed(projectId, manifest, engine, name)).sql;
}

/** The same, also naming the registered files (so a caller that registers into a long-lived engine can drop them). */
export async function registerPartitionsDetailed(projectId: string, manifest: PartitionManifest, engine: EngineHandle, name: string): Promise<{ sql: string; names: string[] }> {
  if (manifest.partitions.length === 0) throw new PartitionedTableError("The partitioned table has no partitions.");
  const registered: string[] = [];
  for (let i = 0; i < manifest.partitions.length; i++) {
    const entry = manifest.partitions[i];
    const file = await getBlobByHash(projectId, entry.hash);
    if (!file) throw new PartitionedTableError(`The partition "${entry.key}" (${entry.path}) is not in this browser's storage, so the table cannot be read whole.`);
    const registeredName = registeredPartitionName(name, i);
    await engine.registerFile(registeredName, file);
    registered.push(registeredName);
  }
  return { sql: partitionReaderSql(registered), names: registered };
}

/** Registers the table a partitioned primary asset describes. */
export async function registerPartitionedAsset(projectId: string, asset: Pick<DatasetAsset, "formatId" | "blob" | "path">, engine: EngineHandle, name: string): Promise<string> {
  return registerPartitions(projectId, await readManifest(projectId, asset), engine, name);
}

/** Lets go of the files `registerPartitions` registered under `name`. */
export async function dropPartitions(engine: EngineHandle, name: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await engine.dropFile(registeredPartitionName(name, i)).catch(() => {});
}

/** The partitions written out as one Parquet file (compressed bytes through memory, not rows). For the places that can only take a single file. */
export async function combinePartitions(projectId: string, asset: Pick<DatasetAsset, "formatId" | "blob" | "path">, engine: EngineHandle): Promise<File> {
  const manifest = await readManifest(projectId, asset);
  const name = `combine-${crypto.randomUUID()}`;
  const out = `${name}.out.parquet`;
  try {
    const reader = await registerPartitions(projectId, manifest, engine, name);
    await engine.query(`COPY (SELECT * FROM ${reader}) TO ${quoteLiteral(out)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await engine.readFile(out);
    return new File([new Uint8Array(bytes)], "data.parquet", { type: "application/vnd.apache.parquet" });
  } finally {
    await dropPartitions(engine, name, manifest.partitions.length);
    await engine.dropFile(out).catch(() => {});
  }
}
