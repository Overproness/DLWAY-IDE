// The read-side counterpart to migrate.ts — reconstructs the old flat DataSource shape (still
// what components/studio/StudioShell.tsx's DataRegistry and every downstream consumer — DataHub, PrepFlow,
// Dashboard, ModelBuilder, FineTune — expects) from a Dataset + its current DatasetVersion +
// primary DatasetAsset.
//
// This replaces components/studio/StudioShell.tsx's old dataSourceFromAsset for the async-catch-up path.
// The key improvement over that function isn't performance — it's correctness: every field here
// is read off a properly-typed struct field that migrate.ts populated, not a hand-maintained
// allowlist that could silently drift out of sync with DataSource's own fields as they evolved
// (which is exactly what happened to dataSourceFromAsset's legacy branch — see the plan's
// chunk 2 notes).
//
// Blob resolution goes through chunk 3's getBlobByHash (lib/dataHub/storage/opfs.ts), which
// transparently resolves both a legacy-adopted "legacy-<opfsKey>" hash (pointing at the old flat
// dlway-datasets/ root) and a real, chunk-3-native per-project hash — the two differ in what the
// *content* actually is, not in how it's addressed:
//  - A legacy hash's bytes are the old ingest's own JSON-serialized {headers, rows} payload —
//    read back with a plain JSON.parse, exactly as before.
//  - A real hash's bytes are the actual tabular file — parquet/csv from applyRecipe's
//    executeRecipe(), or (since DataHub.tsx's own ingest was wired to chunk 3/5, see the plan's
//    "ingest path" follow-ons) whatever raw format bytes a user actually uploaded — and need a
//    live DuckDB engine to read back for the inline (non-cursor) case. Until the first of those
//    fixes, a dataset version created via Transform Window's "Apply & save" was correctly stored
//    and versioned but invisible to every one of this function's callers — see
//    legacyDataRegistry.ts for how the engine is created lazily (only if a real hash is actually
//    encountered) and shared across one batch of datasets. The cursor (rowIndex) branch below
//    never needs DuckDB at all — cursor.ts's own openCursor() reads the raw bytes directly.

import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import type { DataHubCell, DataSource, RowIndex } from "@/lib/dataHub/types";
import { dataRowIndex } from "../lineCursorFormat";
import type { Dataset, DatasetVersion } from "./types";
import { isLegacyBlobHash, legacyBlobKeyFromHash } from "./migrate";
import { useDatasetStore } from "../store/datasetStore";
import { readableTable } from "../engine/readableTable";
import { isPartitionManifestAsset } from "../partitions/manifest";
import { readManifest, registerPartitionsDetailed } from "../partitions/read";
import type { EngineHandle } from "../engine/types";
import { restoreDatabaseBinding } from "./databaseBinding";

/**
 * The most rows the flat registry will hold for ONE dataset. Every row becomes a JS array AND a JS object (rows, records), all at once, so a table of millions of
 * rows takes gigabytes and crashes the tab on load — and a pipeline's SQL steps are allowed to make tables that big (publishQueryAsVersion). Past this a
 * dataset is simply not in the registry: Data Hub's library, the pipeline steps and every DuckDB-based reader still see it (they read it with the engine, not
 * as JS values); only the readers of this flat shape (Model Builder, Fine-Tune, the Code editor, Dashboard) don't. Matches the "table side" ceiling of the SQL twins.
 */
export const LEGACY_INLINE_MAX_ROWS = 1_000_000;

/** What reading an engine-parsed blob back as rows gave, by blob content — so a dataset that hasn't changed isn't read in full again at the next sync. */
export interface LegacyRows {
  headers: string[];
  rows: DataHubCell[][];
  records: Record<string, DataHubCell>[];
}
export interface LegacyRowsCache {
  get(key: string): LegacyRows | undefined;
  set(key: string, value: LegacyRows): unknown;
}

async function readJsonBlob<T>(file: File | null): Promise<T | null> {
  if (!file) return null;
  try {
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

function toLegacyOrigin(origin: Dataset["origin"]): DataSource["origin"] {
  if (origin === "kaggle_import") return "kaggle_import";
  if (origin === "transform" || origin === "preprocessing_output") return "preprocessing_output";
  return undefined; // "data_hub" | "database" — both default to the back-compat-undefined case
}

// DuckDB gives back `null` for a missing value and real booleans for BOOLEAN-typed columns —
// DataHubCell now represents both natively (the chunk-2 "DataHubCell -> CellValue" widening
// this file's own comment used to flag as deferred), so both pass through as-is. Only a value
// engine/duckdb.ts's own coerceCell wouldn't already have handed back as a plain JS primitive
// falls through to String(value) as a last resort.
function toDataHubCell(value: unknown): DataHubCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
  return String(value);
}

/**
 * Resolves a Dataset's current version into the old flat DataSource shape. Returns null when the
 * version has no primary asset yet (still building), the primary asset row is missing, its blob
 * can't be resolved, or — for a real, non-legacy blob — no live engine was supplied to parse it.
 *
 * `getEngine` is optional and lazy: omit it and a real (non-legacy) asset simply can't be read
 * back here, matching the exact pre-fix behavior for that case; legacyDataRegistry.ts always
 * supplies one. It's a provider rather than a handle so a caller resolving many datasets in one
 * batch can share a single engine/connection and only pay for it if one is actually needed.
 *
 * `rowsCache`, when given, holds the rows read back from engine-parsed blobs (see LegacyRowsCache): a hit needs no engine at all. A table over LEGACY_INLINE_MAX_ROWS
 * is not read — it returns null, exactly as for a blob that can't be resolved.
 */
let reads = 0;
export async function datasetToDataSource(
  dataset: Dataset,
  version: DatasetVersion,
  getEngine?: () => Promise<EngineHandle | null>,
  rowsCache?: LegacyRowsCache,
): Promise<DataSource | null> {
  if (dataset.deletedAt || dataset.archive || !version.primaryAssetPath) return null;
  const asset = await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath);
  if (!asset || !asset.blob) return null;

  const base = {
    id: dataset.id,
    versionId: version.id,
    name: dataset.name,
    folderPath: dataset.folderPath,
    format: asset.formatId,
    formatId: asset.formatId,
    kind: dataset.kind,
    size: asset.blob.size,
    addedAt: dataset.createdAt,
    inferredSchema: asset.schema ?? version.schema,
    origin: toLegacyOrigin(dataset.origin),
    kaggleRef: version.kaggleRef,
    diskPath: version.diskPath,
    modelMeta: version.modelMeta,
    mlSchema: dataset.mlSchema,
  };

  if (asset.rowIndex) {
    // cursor.ts's openCursor() tries a per-project hash lookup first (chunk 3/5's ingest Stage 2)
    // and falls back to a literal flat-namespace OPFS key — so blobKey/rowIndexKey here can be
    // either a real content hash or a legacy opfsKey; both resolve correctly on that read path,
    // matching the inline branch below's identical `legacyBlobKeyFromHash(...) ?? hash` fallback.
    if (!await getBlobByHash(dataset.projectId, asset.blob.hash)) return null;
    const storedIndex = await readJsonBlob<RowIndex>(
      await getBlobByHash(dataset.projectId, asset.rowIndex.hash),
    );
    if (!storedIndex) return null;
    const rowIndex = dataRowIndex(storedIndex, asset.formatId ?? "csv");
    return {
      ...base,
      access: "cursor",
      headers: asset.headers ?? asset.schema?.columns.map((c) => c.name) ?? [],
      blobKey: legacyBlobKeyFromHash(asset.blob.hash) ?? asset.blob.hash,
      rowIndexKey: legacyBlobKeyFromHash(asset.rowIndex.hash) ?? asset.rowIndex.hash,
      rowIndex,
      totalRows: rowIndex.totalRows,
    };
  }

  const file = await getBlobByHash(dataset.projectId, (asset.parsedTable ?? asset.blob).hash);
  if (!file) return null;

  let headers: string[];
  let rows: DataHubCell[][];
  let records: Record<string, DataHubCell>[] | undefined;
  let cacheKey: string | undefined;

  if (asset.parsedTable || isLegacyBlobHash(asset.blob.hash)) {
    const payload = await readJsonBlob<{ headers?: unknown; rows?: unknown }>(file);
    if (!payload) return null;
    headers = Array.isArray(payload.headers)
      ? payload.headers.filter((h): h is string => typeof h === "string")
      : (asset.headers ?? []);
    rows = Array.isArray(payload.rows) ? (payload.rows as DataHubCell[][]) : [];
    if (!headers.length) return null;
  } else {
    cacheKey = `${asset.blob.hash}:${asset.formatId}:${(asset.headers ?? []).join("\u0001")}`;
    const cached = rowsCache?.get(cacheKey);
    if (cached) {
      ({ headers, rows, records } = cached);
    } else {
      const knownRows = version.stats.rowCount ?? asset.rowCount ?? null;
      if (knownRows !== null && knownRows > LEGACY_INLINE_MAX_ROWS) return null;
      const engine = (await getEngine?.()) ?? null;
      if (!engine) return null;
      // A name of its own for each read: the engine's files are shared, and two reads of one version at once would otherwise drop each other's file mid-query.
      const registeredName = `legacy-src-${dataset.id}-${version.id}-${++reads}`;
      let partitionFiles: string[] = [];
      try {
        // A table kept as partitions is registered file by file; every other table is one file.
        let reader: string;
        if (isPartitionManifestAsset(asset)) {
          const registered = await registerPartitionsDetailed(dataset.projectId, await readManifest(dataset.projectId, asset), engine, registeredName);
          partitionFiles = registered.names;
          reader = registered.sql;
        } else {
          const resolved = await readableTable(file, asset.formatId);
          if (!resolved) return null;
          await engine.registerFile(registeredName, resolved.file);
          reader = resolved.reader(registeredName);
        }
        if (knownRows === null) {
          // A version that doesn't record its row count is counted by the engine (no rows come back) before it is read in full.
          const counted = await engine.query(`SELECT count(*) AS n FROM ${reader}`);
          if (Number(counted.rows[0]?.[0] ?? 0) > LEGACY_INLINE_MAX_ROWS) return null;
        }
        const result = await engine.query(`SELECT * FROM ${reader}`);
        headers = asset.headers?.length ? asset.headers : result.columns.map((c) => c.name);
        rows = result.rows.map((row) => row.map(toDataHubCell));
      } catch {
        return null;
      } finally {
        await engine.dropFile(registeredName).catch(() => {});
        for (const partitionFile of partitionFiles) await engine.dropFile(partitionFile).catch(() => {});
      }
      if (!headers.length) return null;
    }
  }

  if (!records) {
    const columns = headers;
    records = rows.map((row) => {
      const record: Record<string, DataHubCell> = {};
      columns.forEach((h, i) => {
        record[h] = row[i];
      });
      return record;
    });
    if (cacheKey) rowsCache?.set(cacheKey, { headers, rows, records });
  }

  return {
    ...base,
    ...await restoreDatabaseBinding(version.databaseRef, dataset.id),
    access: "inline",
    headers,
    rows,
    records,
    parsed: { headers, rows },
    blobKey: legacyBlobKeyFromHash(asset.blob.hash) ?? asset.blob.hash,
  };
}
