// Publishes the result of a SELECT as a new version of a dataset WITHOUT its rows ever becoming JavaScript arrays: DuckDB counts them, writes them out as a
// Parquet file (`COPY … TO … (FORMAT PARQUET)`), and what reaches the browser's memory is that file's bytes — compressed, and stored by content hash like any
// other blob. This is what lets a data step handle a table far past the ceiling the DataFrame-based steps have (loadVersionFrame's 200,000 rows): the ceiling here is
// the engine's memory and the size of the Parquet file, not the number of rows × columns of JS values. applyRecipe's SQL-folded path already works this way; this
// is the same tail for any step that has a SELECT.
//
// The result is a Parquet version (`data.parquet`), whose column names and row count are recorded the same way a CSV version's are, so Data Hub, the profile and every
// reader that prefers Parquet treat it like any other. Like publishDataFrameAsVersion, a step commits once per run: a second attempt hands back the version the first wrote.

import "@/lib/dataHub/formats";
import { quoteLiteral } from "@/lib/dataHub/engine/sql";
import { profileTableSql } from "@/lib/dataHub/engine/profile";
import { getFormat } from "@/lib/dataHub/formats/registry";
import { putCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { engineFileSource } from "@/lib/dataHub/engine/engineFileSource";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetAsset, DatasetVersion } from "@/lib/dataHub/model/types";
import { recordLineage } from "@/lib/project-store";
import { findStepOutputs, stampPipelineCommit, type PipelineCommit } from "./commitProvenance";
import { ensureDatasetStoreLoaded } from "./ensureDatasetStoreLoaded";

/** More rows than this from one query is refused unless the step asks for more: a table this big is a mistake as often as it is a plan. */
export const DEFAULT_QUERY_ROWS = 5_000_000;

export interface PublishQueryAsVersionInput {
  projectId: string;
  /** The OUTPUT dataset (see outputDataset.ts) — the new version's parent is its previous version. */
  datasetId: string;
  engine: EngineHandle;
  /** A complete SELECT (no trailing semicolon) over tables the engine can already see. */
  selectSql: string;
  createdBy: DatasetVersion["createdBy"];
  label?: string;
  /** The dataset versions this was computed from, recorded as lineage edges. */
  inputVersionIds?: string[];
  commit?: PipelineCommit;
  /** The most rows the query may return; more is refused before anything is written. */
  maxRows?: number;
  /** What an empty result does: fail (the default — a step's output is almost never meant to be empty) or publish the empty table. */
  allowEmpty?: boolean;
}

export type PublishQueryResult =
  | { ok: true; version: DatasetVersion; rowCount: number; columns: string[] }
  | { ok: false; reason: "too-many-rows"; rowCount: number; maxRows: number }
  | { ok: false; reason: "empty" };

export async function versionAlreadyCommitted(projectId: string, datasetId: string, commit: PipelineCommit): Promise<DatasetVersion | undefined> {
  await ensureDatasetStoreLoaded(projectId);
  const versions = useDatasetStore.getState().versions;
  for (const asset of findStepOutputs(projectId, commit.runId, commit.nodeId)) {
    if (asset.type !== "datasetVersion" || asset.metadata?.datasetId !== datasetId) continue;
    const version = versions[asset.id];
    if (version) return version;
  }
  return undefined;
}

/** How many rows the query returns, counted by the engine. Throws the engine's own error for a query that doesn't run. */
export async function countQueryRows(engine: EngineHandle, selectSql: string): Promise<number> {
  const body = selectSql.trim().replace(/;+\s*$/, "");
  const counted = await engine.query(`SELECT count(*) AS n FROM (${body}\n) AS pipeline_count`);
  return Number(counted.rows[0]?.[0] ?? 0);
}

export async function publishQueryAsVersion(input: PublishQueryAsVersionInput): Promise<PublishQueryResult> {
  const { engine, selectSql, projectId } = input;
  const maxRows = input.maxRows ?? DEFAULT_QUERY_ROWS;
  const body = selectSql.trim().replace(/;+\s*$/, "");

  if (input.commit) {
    const already = await versionAlreadyCommitted(projectId, input.datasetId, input.commit);
    if (already) {
      const primary = already.primaryAssetPath ? await useDatasetStore.getState().getAsset(already.treeId, already.primaryAssetPath) : undefined;
      return { ok: true, version: already, rowCount: already.stats.rowCount ?? 0, columns: primary?.headers ?? [] };
    }
  }

  // Counted first, so a result over the limit or an empty one is refused before a byte is written.
  const rowCount = await countQueryRows(engine, body);
  if (rowCount > maxRows) return { ok: false, reason: "too-many-rows", rowCount, maxRows };
  if (rowCount === 0 && !input.allowEmpty) return { ok: false, reason: "empty" };

  const fileName = "data.parquet";
  const contentType = "application/vnd.apache.parquet";
  const outName = `pipe-query-${crypto.randomUUID()}.parquet`;
  // The engine's file is kept until the version is made and profiled (the profile reads it), and dropped whatever happens.
  try {
    await engine.query(`COPY (${body}\n) TO ${quoteLiteral(outName)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const probe = await engine.query(`SELECT * FROM (${body}\n) AS pipeline_probe LIMIT 0`);
    const columns = probe.columns.map((c) => c.name);
    // Stored from the engine's own file: on the desktop Rust copies it into the project's store while it hashes it, and the bytes never come to the page.
    const stored = await putBlob(projectId, engineFileSource(engine, outName));
    const asset: DatasetAsset = {
      treeId: "", // datasetStore.addVersion recomputes and overwrites this for every asset
      path: fileName,
      parentPath: "",
      name: fileName,
      nameLower: fileName,
      kind: "file",
      role: "primary",
      formatId: "parquet",
      blob: { hash: stored.hash, size: stored.size, contentType },
      headers: columns,
      rowCount,
      addedAt: Date.now(),
    };

    await ensureDatasetStoreLoaded(projectId);
    const version = await useDatasetStore.getState().addVersion(input.datasetId, {
      createdBy: input.createdBy,
      assets: [asset],
      primaryAssetPath: fileName,
      stats: { fileCount: 1, totalBytes: stored.size, rowCount, columnCount: columns.length },
      label: input.label,
    });
    if (input.inputVersionIds?.length) recordLineage(input.inputVersionIds, version.id, projectId);
    if (input.commit) stampPipelineCommit(projectId, version.id, input.commit);

    // Best effort, as applyRecipe does it: a profile for the new version so Data Hub opens it without computing one, read from the file the engine wrote (still there). Failing to is not failing to publish.
    try {
      const reader = getFormat("parquet")?.duckdbReader;
      if (reader) {
        const tableSql = reader(outName);
        const probe = await engine.query(`SELECT * FROM ${tableSql} LIMIT 0`);
        await putCachedProfile(version.id, fileName, await profileTableSql(engine, tableSql, probe.columns));
      }
    } catch {
      /* a later reader computes the profile on demand */
    }
    return { ok: true, version, rowCount, columns };
  } finally {
    await engine.dropFile(outName).catch(() => {});
  }
}
