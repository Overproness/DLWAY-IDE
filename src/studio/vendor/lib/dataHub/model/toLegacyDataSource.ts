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

import { getBlobByHash, getBlobHandle } from "@/lib/dataHub/storage/opfs";
import type { DataHubCell, DataSource, RowIndex } from "@/lib/dataHub/types";
import { dataRowIndex } from "../lineCursorFormat";
import type { Dataset, DatasetVersion } from "./types";
import { isLegacyBlobHash, legacyBlobKeyFromHash } from "./migrate";
import { useDatasetStore } from "../store/datasetStore";
import { readableTable } from "../engine/readableTable";
import { isPartitionManifestAsset } from "../partitions/manifest";
import { readManifest, registerPartitionsDetailed } from "../partitions/read";
import type { EngineHandle } from "../engine/types";
import { noteColumnTypes } from "../columnTypes";
import { restoreDatabaseBinding } from "./databaseBinding";

/**
 * The most rows the flat registry will hold for ONE dataset. Every row becomes a JS array AND a JS object (rows, records), all at once, so a table of a million
 * rows takes 400 MB in the page, and a pipeline's SQL steps are allowed to make tables far bigger (publishQueryAsVersion). Past this a dataset is a cursor source the
 * data engine reads (`engineRead`): the Dashboard works its charts out in the engine (components/studio/dashboard/engine), PrepFlow runs its folded steps there
 * (lib/ml/preprocessing/graph/engineSteps.ts) and reads the table whole for a step that is not SQL, up to `WHOLE_READ_MAX_ROWS` (lib/dataHub/cursor.ts), Fine-Tune reads it through
 * the engine up to its own cap, the Model Builder trains on every row the engine pages to it (D-50), and the readers that need every row in the page for one run (a script's
 * `hubData`) read them from the engine up to the same bound and stop with a message that says so, by name, above it. 50,000 rows hold about 20 MB of page heap (docs/mvs/spikes.md,
 * "The page's heap for an inline dataset", a fourth of the 80 MB of 200,000), so several datasets can be open at once under the 200 MB target of plan 03. It was 1,000,000 until
 * 10 December 2026 (D-48) and 200,000 until 11 December (D-52).
 */
export const LEGACY_INLINE_MAX_ROWS = 50_000;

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

/** About how many cells are converted between pauses: a few tens of milliseconds of work, so the page keeps drawing while a large
 *  table is read in (48,842 rows × 108 columns after one-hot encoding is over five million cells, which used to freeze the page for
 *  seconds when a project opened). */
const CELLS_PER_SLICE = 100_000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Every row of a query, read from the engine's columns in slices with a pause between them. */
async function readAllRows(engine: EngineHandle, sql: string, knownHeaders: string[] | undefined): Promise<{ headers: string[]; rows: DataHubCell[][] }> {
  if (typeof engine.queryArrow !== "function") {
    const result = await engine.query(sql);
    return { headers: knownHeaders?.length ? knownHeaders : result.columns.map((c) => c.name), rows: result.rows.map((row) => row.map(toDataHubCell)) };
  }
  const page = await engine.queryArrow(sql);
  const columns = page.columns;
  const width = columns.length;
  const rows: DataHubCell[][] = new Array(page.rowCount);
  const step = Math.max(1, Math.floor(CELLS_PER_SLICE / Math.max(1, width)));
  for (let start = 0; start < page.rowCount; start += step) {
    const end = Math.min(page.rowCount, start + step);
    for (let r = start; r < end; r++) {
      const row: DataHubCell[] = new Array(width);
      for (let c = 0; c < width; c++) row[c] = toDataHubCell(columns[c].get(r));
      rows[r] = row;
    }
    if (end < page.rowCount) await pause();
  }
  // The engine knows each column's type: kept with the rows so a reader need not look at every cell to learn it.
  noteColumnTypes(rows, columns.map((c) => c.type));
  return { headers: knownHeaders?.length ? knownHeaders : columns.map((c) => c.name), rows };
}

/** The rows as records (one object per row, by column name), made in slices with a pause between them. */
async function recordsOf(headers: string[], rows: DataHubCell[][]): Promise<Record<string, DataHubCell>[]> {
  const records: Record<string, DataHubCell>[] = new Array(rows.length);
  const step = Math.max(1, Math.floor(CELLS_PER_SLICE / Math.max(1, headers.length)));
  for (let start = 0; start < rows.length; start += step) {
    const end = Math.min(rows.length, start + step);
    for (let r = start; r < end; r++) {
      const row = rows[r];
      const record: Record<string, DataHubCell> = {};
      for (let i = 0; i < headers.length; i++) record[headers[i]] = row[i];
      records[r] = record;
    }
    if (end < rows.length) await pause();
  }
  return records;
}

/** A dataset too large to hold in the page, as a cursor the data engine reads a window of rows at a time (lib/dataHub/cursor.ts openEngineCursor). */
function engineReadSource<B extends object>(base: B, blobHash: string, headers: string[], totalRows: number): DataSource {
  return {
    ...base,
    access: "cursor",
    engineRead: true,
    headers,
    blobKey: legacyBlobKeyFromHash(blobHash) ?? blobHash,
    rowIndex: { offsets: [], totalRows, headerRows: 0 },
    totalRows,
  } as unknown as DataSource;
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
    // Only whether the file is there: getBlobByHash reads it, and on the desktop that is the whole file, through the app.
    if (!await getBlobHandle(dataset.projectId, asset.blob.hash)) return null;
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

  const knownRows = version.stats.rowCount ?? asset.rowCount ?? null;
  // A table too large to hold here is a cursor the data engine reads (its columns as the version records them), not rows. It is only
  // checked to be there, not read: on the desktop reading it is the whole file, through the app, each time a dataset is resolved.
  const knownHeaders = asset.headers?.length ? asset.headers : (asset.schema ?? version.schema)?.columns.map((c) => c.name) ?? [];
  // A table the page saved parsed (up to 100,000 rows of it) is a cursor over the limit too: the engine reads the file (or, for a format it cannot read, the saved rows) by the version, as for any other.
  if (!isLegacyBlobHash(asset.blob.hash) && knownRows !== null && knownRows > LEGACY_INLINE_MAX_ROWS && knownHeaders.length > 0) {
    return (await getBlobHandle(dataset.projectId, asset.blob.hash)) ? engineReadSource(base, asset.blob.hash, knownHeaders, knownRows) : null;
  }

  // A table the page keeps as parsed JSON is addressed by its content, so a sync that finds the same bytes hands back the arrays the last sync made: a sync runs at every change to the project
  // (an import of a three-row file included), and without this each one parsed every such table again and the page's heap grew by all of them each time (docs/mvs/spikes.md, "Fifth part").
  const parsedKey = asset.parsedTable ? `parsed:${asset.parsedTable.hash}:${(asset.headers ?? []).join("\u0001")}` : undefined;
  const parsedHit = parsedKey ? rowsCache?.get(parsedKey) : undefined;
  const file = parsedHit ? null : await getBlobByHash(dataset.projectId, (asset.parsedTable ?? asset.blob).hash);
  if (!file && !parsedHit) return null;

  let headers: string[];
  let rows: DataHubCell[][];
  let records: Record<string, DataHubCell>[] | undefined;
  let cacheKey: string | undefined;

  if (parsedHit) {
    ({ headers, rows, records } = parsedHit);
    cacheKey = parsedKey;
  } else if (asset.parsedTable || isLegacyBlobHash(asset.blob.hash)) {
    const payload = await readJsonBlob<{ headers?: unknown; rows?: unknown }>(file);
    if (!payload) return null;
    headers = Array.isArray(payload.headers)
      ? payload.headers.filter((h): h is string => typeof h === "string")
      : (asset.headers ?? []);
    rows = Array.isArray(payload.rows) ? (payload.rows as DataHubCell[][]) : [];
    if (!headers.length) return null;
    cacheKey = parsedKey;
  } else {
    cacheKey = `${asset.blob.hash}:${asset.formatId}:${(asset.headers ?? []).join("\u0001")}`;
    const cached = rowsCache?.get(cacheKey);
    if (cached) {
      ({ headers, rows, records } = cached);
    } else {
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
          const resolved = file ? await readableTable(file, asset.formatId) : null;
          if (!resolved) return null;
          await engine.registerFile(registeredName, resolved.file);
          reader = resolved.reader(registeredName);
        }
        if (knownRows === null || knownRows > LEGACY_INLINE_MAX_ROWS) {
          // A version that doesn't record its row count is counted by the engine (no rows come back) before it is read in full; one too large is a cursor the engine reads.
          const counted = knownRows ?? Number((await engine.query(`SELECT count(*) AS n FROM ${reader}`)).rows[0]?.[0] ?? 0);
          if (counted > LEGACY_INLINE_MAX_ROWS) {
            const described = await engine.query(`SELECT * FROM ${reader} LIMIT 0`);
            return engineReadSource(base, asset.blob.hash, asset.headers?.length ? asset.headers : described.columns.map((c) => c.name), counted);
          }
        }
        ({ headers: headers, rows } = await readAllRows(engine, `SELECT * FROM ${reader}`, asset.headers));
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
    records = await recordsOf(headers, rows);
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
