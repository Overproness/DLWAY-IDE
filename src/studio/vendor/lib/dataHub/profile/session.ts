import { createEngine } from "../engine";
import { withScopedFiles } from "../engine/scopedFiles";
import { quoteIdent } from "../engine/sql";
import { readableTable, resolveAssetFile } from "../engine/readableTable";
import { useDatasetStore } from "../store/datasetStore";
import { isPartitionManifestAsset } from "../partitions/manifest";
import { registerPartitionedAsset } from "../partitions/read";
import { engineResultToDataFrame } from "../transform/loadDatasetSource";
import type { DatasetVersion } from "../model/types";
import type { EngineHandle } from "../engine/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { ProfileSource } from "./index";
import { loadLocalTable, PROFILE_PREVIEW_ROWS, tableDataFrame } from "./localTable";
import type { QualityIssue } from "./qualityIssues";
import type { ColumnProfile } from "../eda";

export interface ProfileSession {
  sampleDf: DataFrame;
  source: ProfileSource | null;
  close(): Promise<void>;
}

/** Resolves an immutable version. A preview never starts full-table analysis. */
export async function openProfileSession(
  projectId: string,
  version: Pick<DatasetVersion, "id" | "treeId" | "primaryAssetPath">,
  full: boolean,
  signal?: AbortSignal,
): Promise<ProfileSession> {
  signal?.throwIfAborted();
  if (!version.primaryAssetPath) throw new Error("This dataset has no single table to profile. Open it in Structure.");
  const asset = await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath);
  if (!asset) throw new Error("Dataset asset not found.");
  const stored = asset.remote ? null : await resolveAssetFile(projectId, asset);
  const file = stored?.file ?? null;
  signal?.throwIfAborted();
  if (file && !asset.remote) {
    const local = await loadLocalTable(file, stored!.formatId);
    signal?.throwIfAborted();
    if (local && (!full || local.source)) return { ...local, close: async () => {} };
  }
  let engine: EngineHandle | null = null;
  const name = `profile-${crypto.randomUUID()}`;
  const tableName = `${name}-table`;
  let materialized = false;
  const close = async () => {
    if (!engine) return;
    if (materialized) await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(tableName)}`).catch(() => {});
    await engine.dropFile(name).catch(() => {});
    await engine.close().catch(() => {});
  };
  try {
    engine = withScopedFiles(await createEngine());
    signal?.throwIfAborted();
    let tableSql: string;
    if (asset.remote) {
      const { registerRemote } = await import("@/lib/dataHub/engine/registerRemote");
      tableSql = await registerRemote(engine, asset.remote, name, { signal });
    } else if (isPartitionManifestAsset(asset)) {
      // A table kept as partitions: the engine reads every partition's file as one table (the scoped engine drops them when the session closes).
      tableSql = await registerPartitionedAsset(projectId, asset, engine, name);
    } else {
      const readable = file;
      if (!readable) throw new Error("Dataset file could not be resolved.");
      const resolved = await readableTable(readable, stored!.formatId);
      if (!resolved) throw new Error("This file has no table to profile. Open it in Structure.");
      await engine.registerFile(name, resolved.file);
      tableSql = resolved.reader(name);
      // Reuse parsed text for repeated analysis queries, bounded to avoid buffering big files.
      if (full && !asset.parquet && readable.size <= 8 * 1024 * 1024) {
        await engine.query(`CREATE TEMP TABLE ${quoteIdent(tableName)} AS SELECT * FROM ${tableSql}`);
        materialized = true;
        tableSql = quoteIdent(tableName);
      }
    }
    signal?.throwIfAborted();
    const result = await engine.query(`SELECT * FROM ${tableSql} LIMIT ${PROFILE_PREVIEW_ROWS}`);
    signal?.throwIfAborted();
    return { sampleDf: engineResultToDataFrame(result), source: { kind: "duckdb", engine, tableSql, columns: result.columns }, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export function sqlForIssue(
  kind: "outliers" | "outliers-iqr" | "mixed-type" | "duplicate-rows",
  column: string | undefined,
  tableSql: string,
  mean = 0,
  std = 0,
  fences?: { lower: number; upper: number },
): string {
  const ident = quoteIdent(column ?? "");
  if (kind === "outliers-iqr" && fences) {
    return `SELECT * FROM ${tableSql} WHERE ${ident} IS NOT NULL AND (CAST(${ident} AS DOUBLE) < ${fences.lower} OR CAST(${ident} AS DOUBLE) > ${fences.upper}) LIMIT 200`;
  }
  if (kind === "outliers") return `SELECT * FROM ${tableSql} WHERE ${ident} IS NOT NULL AND ABS(CAST(${ident} AS DOUBLE) - ${mean}) > ${3 * std} LIMIT 200`;
  if (kind === "mixed-type") return `SELECT * FROM ${tableSql} WHERE ${ident} IS NOT NULL AND TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) IS NULL LIMIT 200`;
  return `SELECT *, COUNT(*) AS ${quoteIdent("copies")} FROM ${tableSql} GROUP BY ALL HAVING COUNT(*) > 1 LIMIT 200`;
}

export async function readProfileIssueRows(source: ProfileSource, issue: QualityIssue, profile: ColumnProfile | null): Promise<DataFrame> {
  if (issue.kind === "constant-column") throw new Error("This issue has no individual rows to inspect.");
  if (source.kind === "duckdb") {
    return engineResultToDataFrame(await source.engine.query(sqlForIssue(issue.kind, "column" in issue ? issue.column : undefined, source.tableSql, profile?.numeric?.mean, profile?.numeric?.std, issue.kind === "outliers-iqr" ? issue : undefined)));
  }
  if (issue.kind === "duplicate-rows") {
    const groups = new Map<string, { row: typeof source.rows[number]; count: number }>();
    for (const row of source.rows) {
      const key = JSON.stringify(row);
      const group = groups.get(key);
      if (group) group.count++;
      else groups.set(key, { row, count: 1 });
    }
    return tableDataFrame([...source.headers, "copies"], [...groups.values()].filter((group) => group.count > 1).slice(0, 200).map((group) => [...group.row, group.count]));
  }
  const index = source.headers.indexOf(issue.column);
  const rows = source.rows.filter((row) => {
    const value = row[index];
    if (value === null || value === undefined) return false;
    const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    if (issue.kind === "mixed-type") return !Number.isFinite(numeric);
    if (issue.kind === "outliers-iqr") return Number.isFinite(numeric) && (numeric < issue.lower || numeric > issue.upper);
    return !!profile?.numeric && Number.isFinite(numeric) && Math.abs(numeric - profile.numeric.mean) > 3 * profile.numeric.std;
  }).slice(0, 200);
  return tableDataFrame(source.headers, rows, source.columns);
}
