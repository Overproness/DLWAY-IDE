// Resolves a Dataset id into a live DuckDB-backed source: a sample DataFrame for preview, a bare
// FROM-clause SQL reference, and a lazy loader for the full DataFrame. Shared by whoever mounts
// TransformWindow (loading the *primary* dataset) and by the secondary-dataset picker built for
// join/union (loading the *secondary* one) — both need the exact same resolution: dataset ->
// current version -> primary asset -> blob (preferring the parquet sidecar when one exists) ->
// register with the engine -> query. Nothing in product code needed this conversion before now,
// since TransformWindow was never mounted; EngineColumn's own doc comment already flags "not yet
// mapped onto ColumnType — callers needing that do it themselves" — this is that caller.

import { useDatasetStore } from "../store/datasetStore";
import { readableTable, resolveAssetFile } from "../engine/readableTable";
import { isPartitionManifestAsset } from "../partitions/manifest";
import { registerPartitionedAsset } from "../partitions/read";
import type { EngineColumn, EngineHandle, EngineQueryResult } from "../engine/types";
import type { DataFrame, ColumnType } from "@/lib/ml/preprocessing/types";
import type { DatasetAsset } from "../model/types";

// Mirrors engine/profile.ts's own NUMERIC_TYPE_PREFIXES convention (Arrow.js class names, e.g.
// "Int64"/"Float64"/"Utf8"/"Bool" — not DuckDB SQL type names) for the numeric/boolean/datetime
// split; anything else (Utf8, etc.) defaults to string, which is safe for every non-numeric type
// this app's dataset formats actually produce.
export function arrowTypeToColumnType(type: string): ColumnType {
  if (type.startsWith("Bool")) return "boolean";
  if (type.startsWith("Date") || type.startsWith("Timestamp")) return "datetime";
  if (type.startsWith("Int") || type.startsWith("Uint")) return "int64";
  if (type.startsWith("Float") || type.startsWith("Decimal")) return "float64";
  return "string";
}

export function engineResultToDataFrame(result: EngineQueryResult): DataFrame {
  const columns = result.columns.map((col, ci) => ({
    name: col.name,
    type: arrowTypeToColumnType(col.type),
    values: result.rows.map((row) => row[ci] as DataFrame["columns"][number]["values"][number]),
  }));
  return { rowCount: result.rowCount, columns };
}

export interface LoadedDatasetSource {
  sampleDf: DataFrame;
  /** Bare FROM-clause reference (a duckdbReader(...) result) — never a full SELECT statement. */
  tableSql: string;
  loadFull: () => Promise<DataFrame>;
  /** The sample query's own .columns — real column names + Arrow-type-name strings (the same
   *  convention engine/profile.ts's own isNumericType check already uses), reused as-is by any
   *  caller needing a DuckDbProfileSource (lib/dataHub/profile/index.ts) built from this same
   *  resolved source, without a second LIMIT 0 probe query. */
  columns: EngineColumn[];
}

/** Returns null when the dataset/version/asset is missing or its format has no
 * supported table reader. Read failures and live-table limits throw a useful error. */
export async function loadDatasetSource(
  projectId: string,
  datasetId: string,
  engine: EngineHandle,
  sampleRows: number,
): Promise<LoadedDatasetSource | null> {
  const store = useDatasetStore.getState();
  const dataset = store.datasets[datasetId];
  if (!dataset || dataset.deletedAt || dataset.archive || dataset.projectId !== projectId) return null;
  const version = store.versions[dataset.currentVersionId];
  if (!version || !version.primaryAssetPath) return null;
  if (version.databaseRef && version.databaseRef.mode !== "snapshot") {
    throw new Error("This is a live database table. Import a snapshot in Connections before using Transform; the saved preview is not the full table.");
  }
  const asset = await store.getAsset(version.treeId, version.primaryAssetPath);
  if (!asset) return null;

  const name = `dh-src-${datasetId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let tableSql: string;
  if (asset.remote) {
    // A dataset read in place (Hugging Face, or a cloud bucket). Unlike the blob path, a failure here is worth
    // surfacing (expired token, unaccepted terms, a bucket that changed), so it throws instead of returning null.
    const { registerRemote } = await import("@/lib/dataHub/engine/registerRemote");
    tableSql = await registerRemote(engine, asset.remote, name);
  } else {
    const resolved = await registerBlobAsset(projectId, asset, engine, name);
    if (!resolved) return null;
    tableSql = resolved;
  }

  const sampleResult = await engine.query(`SELECT * FROM ${tableSql} LIMIT ${sampleRows}`);
  const sampleDf = engineResultToDataFrame(sampleResult);

  const loadFull = async (): Promise<DataFrame> => {
    const fullResult = await engine.query(`SELECT * FROM ${tableSql}`);
    return engineResultToDataFrame(fullResult);
  };

  return { sampleDf, tableSql, loadFull, columns: sampleResult.columns };
}

async function registerBlobAsset(projectId: string, asset: DatasetAsset, engine: EngineHandle, name: string): Promise<string | null> {
  // A table kept as partitions is read through all of its files at once (lib/dataHub/partitions).
  if (isPartitionManifestAsset(asset)) return registerPartitionedAsset(projectId, asset, engine, name);
  // The parquet sidecar reads faster and is always DuckDB-native when present ("reads prefer
  // this" — DatasetAsset's own doc comment); fall back to the raw original blob otherwise.
  const stored = await resolveAssetFile(projectId, asset);
  if (!stored) return null;
  const resolved = await readableTable(stored.file, stored.formatId);
  if (!resolved) return null;

  await engine.registerFile(name, resolved.file);
  return resolved.reader(name);
}
