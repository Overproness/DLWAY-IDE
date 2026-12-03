// Merges the connected rows into a table (a dataset) by key: a row whose key is already there replaces it, a row with a new key
// is added, everything else stays. The table is the step's output dataset — a dedicated one by default, or an existing one
// the person picks — and each change is one new version of it, so the table's history is its versions. Put after "New Rows"
// it keeps a table up to date from data that arrives in pieces.
//
// Merging the same rows twice gives the same table, so a retried or repeated step can't duplicate anything. When there is
// nothing to change no version is added. A merge of ordinary size is done on JavaScript rows; one where the rows coming in number more than 200,000, or the table has
// more than a million, is done INSIDE the engine instead (data/upsertSql.ts) — the same merge, rule for rule, whose result is written as a Parquet file and never
// becomes JavaScript values — so a table can keep growing past what a browser tab holds as rows.
//
// Deletes are OFF unless the step is set to pass them on, and then in one of two ways. "Rows marked in a column": an incoming row whose
// chosen column holds the chosen value (is_deleted = true) removes the row with its key. "Rows missing from the incoming rows": the incoming
// rows are the whole table, and any row whose key isn't among them is removed — which would be disastrous if they were only what changed, so
// it refuses unless the rows coming in are known to be the whole table (not an incremental read), and refuses to delete every row.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { mergeWithHistory, upsertRows } from "../data/upsertRows";
import { upsertInEngine } from "../data/upsertSql";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { upsertRowsAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface UpsertRowsAdapterConfig {
  projectId: string;
  /** Columns that identify a row (a composite key is fine). At least one. */
  keyColumns: string[];
  /** Pass deletions on: rows marked as deleted in a column, or rows missing from a full copy. Omitted: rows are never removed. */
  deletes?: { mode: "flag"; column: string; value: string } | { mode: "missing" };
  /** Keep the history of a row that changes (a slowly changing dimension, type 2): the current row is closed on the day of the change and a new one starts, so the table holds every value a row had and when. */
  history?: { trackColumns?: string[]; validFromColumn?: string; validToColumn?: string; currentColumn?: string; asOf?: string; closeMissing?: boolean };
  /** The table being kept up to date; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

/** A table larger than this is merged in the engine rather than held as JavaScript rows. */
const MAX_TABLE_ROWS = 1_000_000;

/** The merge done inside the engine, for a side too big to hold as rows: the same result as upsertRows, written straight to Parquet. */
async function mergeInEngine(
  ctx: ExecuteContext<UpsertRowsAdapterConfig>,
  engine: EngineHandle,
  where: { destinationId: string; incomingVersion: DatasetVersion; existingVersion: DatasetVersion | null },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const { destinationId, incomingVersion, existingVersion } = where;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  let incomingRef: string;
  let existingRef: string | null = null;
  try {
    incomingRef = await registerDatasetVersionTable(config.projectId, incomingVersion, engine, `pipe-upsert-${ctx.runId}-${ctx.nodeId}-in`);
    if (existingVersion) existingRef = await registerDatasetVersionTable(config.projectId, existingVersion, engine, `pipe-upsert-${ctx.runId}-${ctx.nodeId}-table`);
  } catch (err) {
    return fail(`The rows can't be read in the engine: ${err instanceof Error ? err.message : String(err)}`);
  }
  const merged = await upsertInEngine({
    engine,
    existingRef,
    incomingRef,
    keyColumns: config.keyColumns,
    deletes: { flag: config.deletes?.mode === "flag" ? { column: config.deletes.column, value: config.deletes.value } : undefined, missing: config.deletes?.mode === "missing" },
  });
  if (!merged.ok) return fail(merged.message);
  try {
    const { counts } = merged;
    if (config.deletes?.mode === "missing" && counts.existingRows > 0 && counts.rows === 0) {
      return fail(`Every one of the table's ${counts.existingRows.toLocaleString()} rows is missing from the rows coming in, so deleting them would empty the table. Nothing was changed, check what the step before it read.`);
    }
    const extras = [
      counts.deletesNotFound > 0 ? `${counts.deletesNotFound.toLocaleString()} marked as deleted but not in the table` : "",
      counts.duplicatesInIncoming > 0 ? `${counts.duplicatesInIncoming.toLocaleString()} repeated key${counts.duplicatesInIncoming === 1 ? "" : "s"} in the new rows (the last one was used)` : "",
      counts.addedColumns.length > 0 ? `new column${counts.addedColumns.length === 1 ? "" : "s"}: ${counts.addedColumns.join(", ")}` : "",
      "merged in the engine, the table being too big to hold as rows",
    ].filter(Boolean);
    const suffix = ` (${extras.join("; ")})`;

    if (existingVersion && counts.added === 0 && counts.updated === 0 && counts.deleted === 0 && counts.addedColumns.length === 0 && counts.rows === counts.existingRows) {
      const ref: ArtifactReference = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: destinationId,
        versionId: existingVersion.id,
        producedByOperationId: "data.upsertRows",
        completeness: "full",
        label: `${counts.existingRows} rows · ${merged.columns.length} columns`,
      };
      const note = `Nothing to change, the table already has these rows (${counts.existingRows.toLocaleString()} rows, v${existingVersion.versionNumber}).${suffix}`;
      return { ok: true, outputs: { output: ref }, diagnostics: [note], note };
    }
    if (counts.rows === 0) return fail("There are no rows to merge in and the table is empty, so there is nothing to keep.");

    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: destinationId,
      selectSql: merged.selectSql,
      createdBy: "transform",
      label: `Upsert: ${counts.added} added, ${counts.updated} updated${counts.deleted > 0 ? `, ${counts.deleted} deleted` : ""}`,
      inputVersionIds: [incomingVersion.id, ...(existingVersion ? [existingVersion.id] : [])],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    });
    if (!published.ok) return fail(published.reason === "empty" ? "There are no rows to merge in and the table is empty, so there is nothing to keep." : `The table would have ${published.rowCount.toLocaleString()} rows, more than the ${published.maxRows.toLocaleString()} the browser is asked to hold.`);
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: destinationId,
      versionId: published.version.id,
      producedByOperationId: "data.upsertRows",
      completeness: "full",
      label: `${published.rowCount} rows · ${published.columns.length} columns`,
    };
    const note = `${counts.added.toLocaleString()} added, ${counts.updated.toLocaleString()} updated${counts.deleted > 0 ? `, ${counts.deleted.toLocaleString()} deleted` : ""}, the table now has ${published.rowCount.toLocaleString()} rows (v${published.version.versionNumber}).${suffix}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note };
  } finally {
    await merged.cleanup();
  }
}

export const upsertRowsAdapter: OperationAdapter<UpsertRowsAdapterConfig> = {
  operationId: "data.upsertRows",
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

  async validate(config: UpsertRowsAdapterConfig): Promise<ValidateResult> {
    const parsed = upsertRowsAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (new Set(parsed.data.keyColumns).size !== parsed.data.keyColumns.length) {
      return { ok: false, issues: [{ severity: "error", message: "A key column is listed twice." }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<UpsertRowsAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("upsertRowsAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const input = ctx.inputs.data;
    // How many rows are coming in, known before they are read as rows: a batch past the JS merge's ceiling is merged in the engine instead.
    const inputVersion = input?.assetId && input.versionId ? await resolveDatasetVersion(config.projectId, input.assetId, { policy: "pinned", versionId: input.versionId }) : null;
    const incomingRowsKnown = inputVersion?.ok ? inputVersion.version.stats.rowCount : null;
    let inEngine = incomingRowsKnown !== null && incomingRowsKnown > ML_MAX_ROWS;
    if (config.history && inEngine) return fail("Keeping history is done on the rows in the browser, and the rows coming in are too many for that. Merge them without history, or in pieces.");
    let incoming: Awaited<ReturnType<typeof loadVersionFrame>> | null = null;
    if (inEngine) {
      if (!inputVersion?.ok) return fail(inputVersion?.message ?? 'The "data" input isn\'t connected to a step that produced a dataset.');
    } else {
      incoming = await loadVersionFrame({ projectId: config.projectId, ref: input, engine, tableName: `pipe-upsert-${ctx.runId}-${ctx.nodeId}-in`, label: 'The "data" input' });
      if (!incoming.ok) return fail(incoming.message);
      if (incoming.df.rowCount > ML_MAX_ROWS) {
        // the version's own count didn't say, the rows do
        if (!inputVersion?.ok) return fail('The "data" input isn\'t connected to a step that produced a dataset.');
        inEngine = true;
      }
    }
    const inputDatasetId = input.assetId!;
    // Rows missing from the incoming rows are only gone from the source if the incoming rows ARE the source — all of it.
    if (config.deletes?.mode === "missing" && input.completeness !== "full") {
      return fail("Deleting the rows that are missing needs the rows coming in to be the whole table, and this step can't tell that they are (they may be only what changed). Read the whole table instead, or have the source mark deleted rows and choose \"Rows marked in a column\".");
    }

    const inputName = (await getDatasetRow(config.projectId, inputDatasetId))?.name ?? "dataset";
    let destinationId: string;
    try {
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (table)`,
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
      if (config.history) return fail("Keeping history is done on the rows in the browser, and this table is too big for that.");
      return mergeInEngine(ctx, engine, { destinationId, incomingVersion: inputVersion.version, existingVersion: current.ok && hasData ? current.version : null });
    }
    if (!incoming?.ok) return fail('The "data" input isn\'t connected to a step that produced a dataset.');
    let existing: DataFrame | null = null;
    if (current.ok && hasData) {
      const loaded = await loadVersionFrame({
        projectId: config.projectId,
        ref: { kind: "Dataset", projectId: config.projectId, assetId: destinationId, versionId: current.version.id },
        engine,
        tableName: `pipe-upsert-${ctx.runId}-${ctx.nodeId}-table`,
        label: "The table being updated",
      });
      if (!loaded.ok) return fail(loaded.message);
      if (loaded.df.rowCount > MAX_TABLE_ROWS) return fail(`The table has ${loaded.df.rowCount.toLocaleString()} rows; updating it in the browser is limited to ${MAX_TABLE_ROWS.toLocaleString()}.`);
      existing = loaded.df;
    }

    // History: the change closes the row that was current and starts a new one (the slowly changing dimension of type 2), instead of overwriting it
    const historyMerged = config.history ? mergeWithHistory(existing, incoming.df, config) : null;
    if (historyMerged && !historyMerged.ok) return fail(historyMerged.message);
    const merged = historyMerged ?? upsertRows(existing, incoming.df, config.keyColumns, { flag: config.deletes?.mode === "flag" ? { column: config.deletes.column, value: config.deletes.value } : undefined, missing: config.deletes?.mode === "missing" });
    if (!merged.ok) return fail(merged.message);
    // A "missing" merge that empties a table that had rows is a mistake (an empty read, a wrong table), not a deletion anyone meant.
    if (config.deletes?.mode === "missing" && existing && existing.rowCount > 0 && merged.df.rowCount === 0) {
      return fail(`Every one of the table's ${existing.rowCount.toLocaleString()} rows is missing from the rows coming in, so deleting them would empty the table. Nothing was changed, check what the step before it read.`);
    }
    if (merged.df.rowCount > MAX_TABLE_ROWS) return fail(`The table would have ${merged.df.rowCount.toLocaleString()} rows; updating it in the browser is limited to ${MAX_TABLE_ROWS.toLocaleString()}.`);

    const extras = [
      merged.deletesNotFound > 0 ? `${merged.deletesNotFound.toLocaleString()} marked as deleted but not in the table` : "",
      merged.duplicatesInIncoming > 0 ? `${merged.duplicatesInIncoming.toLocaleString()} repeated key${merged.duplicatesInIncoming === 1 ? "" : "s"} in the new rows (the last one was used)` : "",
      merged.addedColumns.length > 0 ? `new column${merged.addedColumns.length === 1 ? "" : "s"}: ${merged.addedColumns.join(", ")}` : "",
    ].filter(Boolean);
    const suffix = extras.length > 0 ? ` (${extras.join("; ")})` : "";

    // Nothing to change: keep the table's current version rather than add an identical one.
    if (existing && current.ok && merged.added === 0 && merged.updated === 0 && merged.deleted === 0 && merged.addedColumns.length === 0 && merged.df.rowCount === existing.rowCount) {
      const ref: ArtifactReference = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: destinationId,
        versionId: current.version.id,
        producedByOperationId: "data.upsertRows",
        completeness: "full",
        label: `${existing.rowCount} rows · ${existing.columns.length} columns`,
      };
      const note = `Nothing to change, the table already has these rows (${existing.rowCount.toLocaleString()} rows, v${current.version.versionNumber}).${suffix}`;
      return { ok: true, outputs: { output: ref }, diagnostics: [note], note };
    }
    if (merged.df.rowCount === 0) return fail("There are no rows to merge in and the table is empty, so there is nothing to keep.");

    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: destinationId,
      df: merged.df,
      createdBy: "transform",
      label: `Upsert: ${merged.added} added, ${merged.updated} updated${merged.deleted > 0 ? `, ${merged.deleted} deleted` : ""}`,
      inputVersionIds: [input.versionId!, ...(current.ok && hasData ? [current.version.id] : [])],
    });
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: destinationId,
      versionId: version.id,
      producedByOperationId: "data.upsertRows",
      completeness: "full",
      label: `${merged.df.rowCount} rows · ${merged.df.columns.length} columns`,
    };
    const note = `${merged.added.toLocaleString()} added, ${merged.updated.toLocaleString()} updated${merged.deleted > 0 ? `, ${merged.deleted.toLocaleString()} deleted` : ""}, the table now has ${merged.df.rowCount.toLocaleString()} rows (v${version.versionNumber}).${suffix}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note };
  },
};
