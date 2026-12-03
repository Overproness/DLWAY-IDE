// Replaces whole partitions of a table (a dataset) with the connected rows: the value in the partition column says which partition a
// row belongs to, every existing row of a partition that arrives again is replaced by the arriving rows of it, and partitions
// that don't arrive stay as they are. Each change is one new version of the table. Put after a step that reads one time window
// (a Backfill run gives it a window per run) it makes re-running a window give the same table instead of duplicating it — and
// lets a row that disappeared from the source disappear from its partition too, which Upsert Rows can't do.
//
// Replacing the same rows again gives the same table, so a retried or repeated step can't duplicate anything; when nothing
// changes no version is added. A merge of ordinary size is done on JavaScript rows; one where the rows coming in number more than 200,000, or the table has more than a million,
// is done INSIDE the engine instead (data/replacePartitionsSql.ts — the same rules, rule for rule) and written straight to a Parquet file, so a table can keep growing past
// what a browser tab holds as rows.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { replacePartitions } from "../data/replacePartitions";
import { replacePartitionsInEngine } from "../data/replacePartitionsSql";
import { replacePartitionsPartitioned, type ExistingTable } from "../data/replacePartitionsPartitioned";
import { publishPartitionedVersion } from "../assets/publishPartitionedVersion";
import { isPartitionManifestAsset } from "@/lib/dataHub/partitions/manifest";
import { readManifest } from "@/lib/dataHub/partitions/read";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { replacePartitionsAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ReplacePartitionsAdapterConfig {
  projectId: string;
  /** The column whose value says which partition a row belongs to (a month, a day, a region). */
  partitionColumn: string;
  /** The table being kept; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
  /** "partitioned": the table is kept as one Parquet file per partition, so a run writes only the partitions it replaces (and never reads the rest). */
  storage?: "single" | "partitioned";
}

/** The partitioned way: only the partitions that arrive are written; every other one is the same file as before. */
async function replaceIntoPartitions(ctx: ExecuteContext<ReplacePartitionsAdapterConfig>, engine: EngineHandle, incomingVersion: DatasetVersion, destinationId: string): Promise<ExecuteResult> {
  const { config } = ctx;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  const current = await resolveDatasetVersion(config.projectId, destinationId, { policy: "latestReady" });
  const hasData = current.ok && !!current.version.primaryAssetPath && (current.version.stats.rowCount ?? 1) > 0;

  let existing: ExistingTable = { kind: "none" };
  try {
    if (current.ok && hasData) {
      const primary = await useDatasetStore.getState().getAsset(current.version.treeId, current.version.primaryAssetPath!);
      if (primary && isPartitionManifestAsset(primary)) existing = { kind: "partitioned", manifest: await readManifest(config.projectId, primary) };
      else existing = { kind: "single", ref: await registerDatasetVersionTable(config.projectId, current.version, engine, `pipe-partitions-${ctx.runId}-${ctx.nodeId}-table`) };
    }
  } catch (err) {
    return fail(`The table being updated can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  let incomingRef: string;
  try {
    incomingRef = await registerDatasetVersionTable(config.projectId, incomingVersion, engine, `pipe-partitions-${ctx.runId}-${ctx.nodeId}-in`);
  } catch (err) {
    return fail(`The rows can't be read in the engine: ${err instanceof Error ? err.message : String(err)}`);
  }

  const merged = await replacePartitionsPartitioned({ projectId: config.projectId, engine, incomingRef, existing, partitionColumn: config.partitionColumn });
  if (!merged.ok) return fail(merged.message);
  try {
    const reference = (versionId: string, rows: number): ArtifactReference => ({
      kind: "Dataset",
      projectId: config.projectId,
      assetId: destinationId,
      versionId,
      producedByOperationId: "data.replacePartitions",
      completeness: "full",
      label: `${rows.toLocaleString()} rows · ${merged.manifest.columns.length} columns · ${merged.manifest.partitions.length} partitions`,
    });
    if (current.ok && merged.unchanged) {
      const note = `Nothing to change: ${merged.replaced.toLocaleString()} partition${merged.replaced === 1 ? "" : "s"} already held exactly these rows (${merged.existingRows.toLocaleString()} rows, v${current.version.versionNumber}).`;
      return { ok: true, outputs: { output: reference(current.version.id, merged.existingRows) }, diagnostics: [note], note };
    }
    const version = await publishPartitionedVersion({
      projectId: config.projectId,
      datasetId: destinationId,
      manifest: merged.manifest,
      createdBy: "transform",
      label: `Partitions: ${merged.replaced} replaced, ${merged.added} added`,
      inputVersionIds: [incomingVersion.id, ...(current.ok && hasData ? [current.version.id] : [])],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
    });
    const extras = [
      merged.converted ? "the table was one file and is now kept in partitions" : "",
      merged.addedColumns.length > 0 ? `new column${merged.addedColumns.length === 1 ? "" : "s"}: ${merged.addedColumns.join(", ")}` : "",
      `${merged.filesWritten.toLocaleString()} partition file${merged.filesWritten === 1 ? "" : "s"} written, ${(merged.manifest.partitions.length - merged.filesWritten).toLocaleString()} kept as they were`,
    ].filter(Boolean);
    const note = `${merged.replaced.toLocaleString()} partition${merged.replaced === 1 ? "" : "s"} replaced (${merged.rowsRemoved.toLocaleString()} rows out), ${merged.added.toLocaleString()} added: ${merged.rowsAdded.toLocaleString()} rows in; the table now has ${merged.rows.toLocaleString()} rows (${extras.join("; ")}).`;
    return { ok: true, outputs: { output: reference(version.id, merged.rows) }, diagnostics: [note], note };
  } finally {
    await merged.cleanup();
  }
}

/** A table larger than this is merged in the engine rather than held as JavaScript rows. */
const MAX_TABLE_ROWS = 1_000_000;

/** The replacement done inside the engine: the same result as replacePartitions, written straight to Parquet. */
async function replaceInEngine(
  ctx: ExecuteContext<ReplacePartitionsAdapterConfig>,
  engine: EngineHandle,
  where: { destinationId: string; incomingVersion: DatasetVersion; existingVersion: DatasetVersion | null },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const { destinationId, incomingVersion, existingVersion } = where;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  let incomingRef: string;
  let existingRef: string | null = null;
  try {
    incomingRef = await registerDatasetVersionTable(config.projectId, incomingVersion, engine, `pipe-partitions-${ctx.runId}-${ctx.nodeId}-in`);
    if (existingVersion) existingRef = await registerDatasetVersionTable(config.projectId, existingVersion, engine, `pipe-partitions-${ctx.runId}-${ctx.nodeId}-table`);
  } catch (err) {
    return fail(`The rows can't be read in the engine: ${err instanceof Error ? err.message : String(err)}`);
  }
  const merged = await replacePartitionsInEngine({ engine, existingRef, incomingRef, partitionColumn: config.partitionColumn });
  if (!merged.ok) return fail(merged.message);
  try {
    const { counts } = merged;
    const extras = [merged.addedColumns.length > 0 ? `new column${merged.addedColumns.length === 1 ? "" : "s"}: ${merged.addedColumns.join(", ")}` : "", "merged in the engine, the table being too big to hold as rows"].filter(Boolean);
    const suffix = ` (${extras.join("; ")})`;
    if (existingVersion && merged.unchanged) {
      const ref: ArtifactReference = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: destinationId,
        versionId: existingVersion.id,
        producedByOperationId: "data.replacePartitions",
        completeness: "full",
        label: `${counts.existingRows} rows · ${merged.columns.length} columns`,
      };
      const note = `Nothing to change: ${counts.replaced.toLocaleString()} partition${counts.replaced === 1 ? "" : "s"} already held exactly these rows (${counts.existingRows.toLocaleString()} rows, v${existingVersion.versionNumber}).`;
      return { ok: true, outputs: { output: ref }, diagnostics: [note], note };
    }
    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: destinationId,
      selectSql: merged.selectSql,
      createdBy: "transform",
      label: `Partitions: ${counts.replaced} replaced, ${counts.added} added`,
      inputVersionIds: [incomingVersion.id, ...(existingVersion ? [existingVersion.id] : [])],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    });
    if (!published.ok) return fail(published.reason === "empty" ? "There are no incoming rows, so no partition to replace." : `The table would have ${published.rowCount.toLocaleString()} rows, more than the ${published.maxRows.toLocaleString()} the browser is asked to hold.`);
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: destinationId,
      versionId: published.version.id,
      producedByOperationId: "data.replacePartitions",
      completeness: "full",
      label: `${published.rowCount} rows · ${published.columns.length} columns`,
    };
    const note = `${counts.replaced.toLocaleString()} partition${counts.replaced === 1 ? "" : "s"} replaced (${counts.rowsRemoved.toLocaleString()} rows out), ${counts.added.toLocaleString()} added: ${counts.rowsAdded.toLocaleString()} rows in; the table now has ${published.rowCount.toLocaleString()} rows (v${published.version.versionNumber}).${suffix}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note };
  } finally {
    await merged.cleanup();
  }
}

export const replacePartitionsAdapter: OperationAdapter<ReplacePartitionsAdapterConfig> = {
  operationId: "data.replacePartitions",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // The result depends on the table as it is when the step runs, not only on its inputs.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: ReplacePartitionsAdapterConfig): Promise<ValidateResult> {
    const parsed = replacePartitionsAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ReplacePartitionsAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("replacePartitionsAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const input = ctx.inputs.data;
    // The partitioned way reads the incoming rows only through the engine: no row-count ceiling, nothing held as JavaScript rows.
    if (config.storage === "partitioned") {
      const incomingVersion = input?.assetId && input.versionId ? await resolveDatasetVersion(config.projectId, input.assetId, { policy: "pinned", versionId: input.versionId }) : null;
      if (!incomingVersion?.ok) return fail(incomingVersion?.message ?? 'The "data" input isn\'t connected to a step that produced a dataset.');
      const name = (await getDatasetRow(config.projectId, input.assetId!))?.name ?? "dataset";
      let destinationId: string;
      try {
        destinationId = (
          await resolveOutputDataset({
            projectId: config.projectId,
            definitionId: ctx.definitionId,
            nodeId: ctx.nodeId,
            policy: config.output,
            origin: "transform",
            defaultName: `${name} (partitioned)`,
            inputDatasetIds: [input.assetId!],
            inheritMlSchemaFrom: input.assetId!,
          })
        ).datasetId;
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      return replaceIntoPartitions(ctx, engine, incomingVersion.version, destinationId);
    }
    // How many rows are coming in, known before they are read as rows: a batch past the JS merge's ceiling is merged in the engine instead.
    const inputVersion = input?.assetId && input.versionId ? await resolveDatasetVersion(config.projectId, input.assetId, { policy: "pinned", versionId: input.versionId }) : null;
    const incomingRowsKnown = inputVersion?.ok ? inputVersion.version.stats.rowCount : null;
    let inEngine = incomingRowsKnown !== null && incomingRowsKnown > ML_MAX_ROWS;
    let incoming: Awaited<ReturnType<typeof loadVersionFrame>> | null = null;
    if (inEngine) {
      if (!inputVersion?.ok) return fail(inputVersion?.message ?? 'The "data" input isn\'t connected to a step that produced a dataset.');
    } else {
      incoming = await loadVersionFrame({ projectId: config.projectId, ref: input, engine, tableName: `pipe-partitions-${ctx.runId}-${ctx.nodeId}-in`, label: 'The "data" input' });
      if (!incoming.ok) return fail(incoming.message);
      if (incoming.df.rowCount > ML_MAX_ROWS) {
        // the version's own count didn't say, the rows do
        if (!inputVersion?.ok) return fail('The "data" input isn\'t connected to a step that produced a dataset.');
        inEngine = true;
      }
    }
    const inputDatasetId = input.assetId!;

    const inputName = (await getDatasetRow(config.projectId, inputDatasetId))?.name ?? "dataset";
    let destinationId: string;
    try {
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (partitioned)`,
        inputDatasetIds: [inputDatasetId],
        inheritMlSchemaFrom: inputDatasetId,
      });
      destinationId = resolved.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    // The table as it is now. A dataset that has only its empty first version, or none with data yet, is an empty table.
    const current = await resolveDatasetVersion(config.projectId, destinationId, { policy: "latestReady" });
    const hasData = current.ok && !!current.version.primaryAssetPath && (current.version.stats.rowCount ?? 1) > 0;
    // A table of more than a million rows is merged in the engine too, whatever the size of what comes in.
    if (!inEngine && current.ok && hasData && (current.version.stats.rowCount ?? 0) > MAX_TABLE_ROWS && inputVersion?.ok) inEngine = true;
    if (inEngine && inputVersion?.ok) {
      return replaceInEngine(ctx, engine, { destinationId, incomingVersion: inputVersion.version, existingVersion: current.ok && hasData ? current.version : null });
    }
    if (!incoming?.ok) return fail('The "data" input isn\'t connected to a step that produced a dataset.');
    let existing: DataFrame | null = null;
    if (current.ok && hasData) {
      const loaded = await loadVersionFrame({
        projectId: config.projectId,
        ref: { kind: "Dataset", projectId: config.projectId, assetId: destinationId, versionId: current.version.id },
        engine,
        tableName: `pipe-partitions-${ctx.runId}-${ctx.nodeId}-table`,
        label: "The table being updated",
      });
      if (!loaded.ok) return fail(loaded.message);
      if (loaded.df.rowCount > MAX_TABLE_ROWS) return fail(`The table has ${loaded.df.rowCount.toLocaleString()} rows; updating it in the browser is limited to ${MAX_TABLE_ROWS.toLocaleString()}.`);
      existing = loaded.df;
    }

    const merged = replacePartitions(existing, incoming.df, config.partitionColumn);
    if (!merged.ok) return fail(merged.message);
    if (merged.df.rowCount > MAX_TABLE_ROWS) return fail(`The table would have ${merged.df.rowCount.toLocaleString()} rows; updating it in the browser is limited to ${MAX_TABLE_ROWS.toLocaleString()}.`);
    const extras = merged.addedColumns.length > 0 ? ` (new column${merged.addedColumns.length === 1 ? "" : "s"}: ${merged.addedColumns.join(", ")})` : "";

    // Nothing to change: keep the table's current version rather than add an identical one.
    if (existing && current.ok && merged.unchanged) {
      const ref: ArtifactReference = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: destinationId,
        versionId: current.version.id,
        producedByOperationId: "data.replacePartitions",
        completeness: "full",
        label: `${existing.rowCount} rows · ${existing.columns.length} columns`,
      };
      const note = `Nothing to change: ${merged.replaced.toLocaleString()} partition${merged.replaced === 1 ? "" : "s"} already held exactly these rows (${existing.rowCount.toLocaleString()} rows, v${current.version.versionNumber}).`;
      return { ok: true, outputs: { output: ref }, diagnostics: [note], note };
    }

    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: destinationId,
      df: merged.df,
      createdBy: "transform",
      label: `Partitions: ${merged.replaced} replaced, ${merged.added} added`,
      inputVersionIds: [input.versionId!, ...(current.ok && hasData ? [current.version.id] : [])],
    });
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: destinationId,
      versionId: version.id,
      producedByOperationId: "data.replacePartitions",
      completeness: "full",
      label: `${merged.df.rowCount} rows · ${merged.df.columns.length} columns`,
    };
    const note = `${merged.replaced.toLocaleString()} partition${merged.replaced === 1 ? "" : "s"} replaced (${merged.rowsRemoved.toLocaleString()} rows out), ${merged.added.toLocaleString()} added: ${merged.rowsAdded.toLocaleString()} rows in; the table now has ${merged.df.rowCount.toLocaleString()} rows (v${version.versionNumber}).${extras}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note };
  },
};
