// A table kept as PARTITIONS: a version whose rows are not one file but a set of Parquet files, one per partition, listed by a small manifest.
//
// Why: a table that keeps growing by whole partitions (a month, a day, a region, or the chunks of a big batch) should not be written out again in full each time a partition
// changes. Blobs are stored by content hash and a version's tree is a list of (path, blob), so a new version can point at the SAME blobs as the last one for every partition it
// did not change, and add or swap only the ones that did. Nothing is copied and the old version is untouched.
//
// What a version looks like:
//   manifest.json            role "primary", formatId PARTITION_MANIFEST_FORMAT — this file, a JSON blob; what every reader that "opens the primary file" finds
//   partitions/<name>.parquet  role "partition", formatId "parquet" — one per partition; ordinary tree files, so garbage collection, export bundles, storage accounting and
//                              compaction already see and keep them
//
// Readers that talk to the engine register every partition and read them as one table (read_parquet([...], union_by_name = true)); a column a newer partition added reads as
// empty in the older ones. This file is pure: no storage, no engine.

import type { ContentHash, DatasetAsset } from "../model/types";

export const PARTITION_MANIFEST_FORMAT = "partitioned-parquet";
export const MANIFEST_PATH = "manifest.json";
export const PARTITION_FOLDER = "partitions";
export const MANIFEST_KIND = "dlway-partitions";

export interface PartitionEntry {
  /** The partition's value, as text (CAST(column AS VARCHAR)), or its ordinal for a table cut into chunks. */
  key: string;
  /** Where the file sits in the version's tree. */
  path: string;
  rowCount: number;
  bytes: number;
  hash: ContentHash;
}

export interface PartitionManifest {
  kind: typeof MANIFEST_KIND;
  version: 1;
  /** The column whose value names a row's partition; null for a table cut into chunks (a step that wrote rows in turn, with no column that says where they go). */
  partitionColumn: string | null;
  /** Every column the table has, with DuckDB's own type name, as the partitions read together (older partitions read a newer column as empty). */
  columns: { name: string; type: string }[];
  /** In the order the partitions came into the table: a replaced partition keeps its place, a new one goes last. */
  partitions: PartitionEntry[];
}

export function isPartitionManifestAsset(asset: Pick<DatasetAsset, "formatId"> | null | undefined): boolean {
  return !!asset && asset.formatId === PARTITION_MANIFEST_FORMAT;
}

export function manifestRowCount(manifest: PartitionManifest): number {
  return manifest.partitions.reduce((sum, p) => sum + p.rowCount, 0);
}

export function manifestBytes(manifest: PartitionManifest): number {
  return manifest.partitions.reduce((sum, p) => sum + p.bytes, 0);
}

/** A short, filename-safe label for a partition key, so a listing of the tree is readable ("2026-01", "east"). */
function slug(key: string): string {
  const cleaned = key.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return cleaned || "part";
}

/** 32-bit FNV-1a, as hex: tells two keys that slug alike apart. */
function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The tree path of a partition's file: stable for a key (so the same partition has the same path in every version), unique among keys. */
export function partitionFilePath(key: string): string {
  return `${PARTITION_FOLDER}/${slug(key)}-${fnv(key)}.parquet`;
}

/** The manifest as stored. Stable key order, so the same table always gives the same bytes (and the same content hash). */
export function serializeManifest(manifest: PartitionManifest): string {
  const ordered = {
    kind: manifest.kind,
    version: manifest.version,
    partitionColumn: manifest.partitionColumn,
    columns: manifest.columns.map((c) => ({ name: c.name, type: c.type })),
    partitions: manifest.partitions.map((p) => ({ key: p.key, path: p.path, rowCount: p.rowCount, bytes: p.bytes, hash: p.hash })),
  };
  return JSON.stringify(ordered, null, 1);
}

export function parseManifest(text: string): PartitionManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const m = value as Partial<PartitionManifest> | null;
  if (!m || m.kind !== MANIFEST_KIND || m.version !== 1 || !Array.isArray(m.partitions) || !Array.isArray(m.columns)) return null;
  const partitions: PartitionEntry[] = [];
  for (const p of m.partitions) {
    const entry = p as Partial<PartitionEntry>;
    if (typeof entry.key !== "string" || typeof entry.path !== "string" || typeof entry.hash !== "string" || typeof entry.rowCount !== "number" || typeof entry.bytes !== "number") return null;
    partitions.push({ key: entry.key, path: entry.path, hash: entry.hash, rowCount: entry.rowCount, bytes: entry.bytes });
  }
  const columns: PartitionManifest["columns"] = [];
  for (const c of m.columns) {
    const column = c as { name?: unknown; type?: unknown };
    if (typeof column.name !== "string" || typeof column.type !== "string") return null;
    columns.push({ name: column.name, type: column.type });
  }
  if (m.partitionColumn !== null && typeof m.partitionColumn !== "string") return null;
  return { kind: MANIFEST_KIND, version: 1, partitionColumn: m.partitionColumn ?? null, columns, partitions };
}

/** DuckDB's reader over several registered Parquet files at once: columns are matched by name, and one a file doesn't have reads as empty. */
export function partitionReaderSql(registeredNames: readonly string[]): string {
  const list = registeredNames.map((name) => `'${name.replaceAll("'", "''")}'`).join(", ");
  return `read_parquet([${list}], union_by_name = true)`;
}

/** The name each partition's file is registered under in the engine: stable for a table name, so a caller can drop them all afterwards. */
export function registeredPartitionName(tableName: string, index: number): string {
  return `${tableName}.p${index}.parquet`;
}

/** The tree assets of a partitioned version: the manifest first (the primary file), then one file per partition. `manifestBlob` is the stored manifest. */
export function partitionedAssets(manifest: PartitionManifest, manifestBlob: { hash: ContentHash; size: number }, now = Date.now()): DatasetAsset[] {
  const headers = manifest.columns.map((c) => c.name);
  const rows = manifestRowCount(manifest);
  const file = (path: string, name: string, role: DatasetAsset["role"], formatId: string, blob: { hash: ContentHash; size: number; contentType: string }, extra: Partial<DatasetAsset> = {}): DatasetAsset => ({
    treeId: "", // datasetStore.addVersion computes and writes the tree id for every asset
    path,
    parentPath: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
    name,
    nameLower: name.toLowerCase(),
    kind: "file",
    role,
    formatId,
    blob,
    addedAt: now,
    ...extra,
  });
  return [
    file(MANIFEST_PATH, MANIFEST_PATH, "primary", PARTITION_MANIFEST_FORMAT, { hash: manifestBlob.hash, size: manifestBlob.size, contentType: "application/json" }, { headers, rowCount: rows }),
    ...manifest.partitions.map((p) =>
      file(p.path, p.path.slice(p.path.lastIndexOf("/") + 1), "partition", "parquet", { hash: p.hash, size: p.bytes, contentType: "application/vnd.apache.parquet" }, { headers, rowCount: p.rowCount }),
    ),
  ];
}
