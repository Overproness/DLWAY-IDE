// Passes on only the rows of a dataset that are new since the last time this step read it — an incremental read. The step
// remembers the exact dataset version it consumed (its "watermark", kept with the step's run record and honoured only once
// that whole run succeeded), and each run compares the newest version with that one. The first run, or a run after the
// step's settings changed or the earlier version was removed, reads everything. With nothing new the step finishes without
// an output and what depends on it is skipped, not failed.
//
// Honest limits: deletions are not passed on; and because a run that succeeds moves the position forward, running the same pipeline
// again straight away finds nothing new — including a parameter sweep. Up to 200,000 rows on a side the comparison is done on JavaScript
// rows; past that it is done INSIDE the engine (data/newRowsSql.ts — the same rules, rule for rule) and the new rows are written straight
// to a Parquet file, so a version can be far bigger than a browser tab holds as rows.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { countQueryRows, publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { findNewRows, selectRows } from "../data/newRows";
import { findNewRowsInEngine } from "../data/newRowsSql";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { lastCommittedWatermark } from "../runs/watermark";
import { newRowsAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult, Watermark } from "../types";

export interface NewRowsAdapterConfig {
  projectId: string;
  /** Columns that identify a row (a composite key is fine). Empty: a row is new when the exact row wasn't there before. */
  keyColumns: string[];
  /** With key columns: also pass on rows whose key was there but whose other values changed. */
  includeChanged: boolean;
  /** Raised by "read everything again": a different number is a different reading, so the next run starts over. */
  restartToken?: number;
  /** Where the new rows go; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

export const newRowsSignature = (datasetId: string, config: Pick<NewRowsAdapterConfig, "keyColumns" | "includeChanged" | "restartToken">): string =>
  JSON.stringify({ datasetId, keys: config.keyColumns, changed: config.keyColumns.length > 0 && config.includeChanged, restart: config.restartToken ?? 0 });

/** The comparison done inside the engine, for a version too big to hold as JavaScript rows: the same result as findNewRows, written straight to Parquet. */
async function newRowsInEngine(
  ctx: ExecuteContext<NewRowsAdapterConfig>,
  engine: EngineHandle,
  where: { datasetId: string; current: DatasetVersion; before: { ok: true; version: DatasetVersion } | { ok: false; message: string } | null; mark: Watermark | undefined; signature: string; watermark: Watermark },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const { datasetId, current, before, mark, signature, watermark } = where;
  const number = current.versionNumber;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });

  let currentRef: string;
  try {
    currentRef = await registerDatasetVersionTable(config.projectId, current, engine, `pipe-newrows-${ctx.runId}-${ctx.nodeId}-now`);
  } catch (err) {
    return fail(`The data can't be read in the engine: ${err instanceof Error ? err.message : String(err)}`);
  }

  let why: string | null = null; // set when every row is treated as new
  let selectSql = `SELECT * FROM ${currentRef}`;
  let counts = { newCount: 0, changedCount: 0 };
  let columnNote = "";
  let cleanup: () => Promise<void> = async () => {};
  if (!mark) why = "First read";
  else if (mark.signature !== signature) why = "This step's settings changed since it last read";
  else if (!before || !before.ok) why = `The version read last time is no longer available (${before?.ok === false ? before.message : "not found"})`;
  else {
    let previousRef: string;
    try {
      previousRef = await registerDatasetVersionTable(config.projectId, before.version, engine, `pipe-newrows-${ctx.runId}-${ctx.nodeId}-before`);
    } catch (err) {
      why = `The version read last time is no longer available (${err instanceof Error ? err.message : String(err)})`;
      previousRef = "";
    }
    if (!why) {
      const found = await findNewRowsInEngine({ engine, currentRef, previousRef, keyColumns: config.keyColumns, includeChanged: config.includeChanged });
      if (!found.ok) return fail(found.message);
      selectSql = found.selectSql;
      counts = found;
      cleanup = found.cleanup;
      if (found.added.length > 0) columnNote += ` New column${found.added.length === 1 ? "" : "s"}: ${found.added.join(", ")}.`;
      if (found.removed.length > 0) columnNote += ` No longer there: ${found.removed.join(", ")}.`;
    }
  }

  try {
    const rowCount = await countQueryRows(engine, selectSql);
    if (rowCount === 0) {
      return { ok: true, outputs: {}, diagnostics: [], note: `No new rows since v${mark?.versionNumber ?? "?"}, the data is now at v${number}.${columnNote}`, watermark };
    }
    const inputName = (await getDatasetRow(config.projectId, datasetId))?.name ?? "dataset";
    let outputDatasetId: string;
    try {
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (new rows)`,
        inputDatasetIds: [datasetId],
        inheritMlSchemaFrom: datasetId,
      });
      outputDatasetId = resolved.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: outputDatasetId,
      selectSql,
      createdBy: "transform",
      label: mark && !why ? `New rows v${mark.versionNumber ?? "?"} → v${number}` : `All rows of v${number}`,
      inputVersionIds: [current.id],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      maxRows: Number.MAX_SAFE_INTEGER,
    });
    if (!published.ok) return fail("The new rows could not be published.");
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: published.version.id,
      producedByOperationId: "data.newRows",
      completeness: "full",
      label: `${published.rowCount} rows · ${published.columns.length} columns`,
    };
    const rows = published.rowCount.toLocaleString();
    const note = why
      ? `${why}, every row (${rows}) is new. The data is at v${number}.${columnNote}`
      : `${rows} new row${published.rowCount === 1 ? "" : "s"}${counts.changedCount > 0 ? ` (${counts.newCount} added, ${counts.changedCount} changed)` : ""} since v${mark?.versionNumber ?? "?"}, the data is now at v${number}.${columnNote}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note, watermark };
  } finally {
    await cleanup();
  }
}

export const newRowsAdapter: OperationAdapter<NewRowsAdapterConfig> = {
  operationId: "data.newRows",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  control: { role: "optional" },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // What it returns depends on where the last run got to, not only on its inputs.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: NewRowsAdapterConfig): Promise<ValidateResult> {
    const parsed = newRowsAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (new Set(parsed.data.keyColumns).size !== parsed.data.keyColumns.length) {
      return { ok: false, issues: [{ severity: "error", message: "A key column is listed twice." }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<NewRowsAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("newRowsAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const input = ctx.inputs.data;
    if (!input?.assetId || !input.versionId) return fail('The "data" input isn\'t connected to a step that produced a dataset.');
    const datasetId = input.assetId;
    const signature = newRowsSignature(datasetId, config);

    const current = await resolveDatasetVersion(config.projectId, datasetId, { policy: "pinned", versionId: input.versionId });
    if (!current.ok) return fail(current.message);
    const number = current.version.versionNumber;

    const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
    const watermark: Watermark = { signature, datasetId, versionId: current.version.id, versionNumber: number, rows: current.version.stats.rowCount ?? undefined };

    // Nothing new to read: the same version as last time.
    if (mark && mark.signature === signature && mark.versionId === current.version.id) {
      return { ok: true, outputs: {}, diagnostics: [], note: `No new rows, the data is still at v${number}.`, watermark };
    }

    // How big the two versions are, known before either is read as rows: past the JS comparison's ceiling the engine does it instead.
    const beforeResolved = mark && mark.signature === signature ? await resolveDatasetVersion(config.projectId, datasetId, { policy: "pinned", versionId: mark.versionId }) : null;
    const tooBigForRows = (current.version.stats.rowCount ?? 0) > ML_MAX_ROWS || (beforeResolved?.ok && (beforeResolved.version.stats.rowCount ?? 0) > ML_MAX_ROWS);
    if (tooBigForRows) return newRowsInEngine(ctx, engine, { datasetId, current: current.version, before: beforeResolved, mark, signature, watermark });

    const loaded = await loadVersionFrame({ projectId: config.projectId, ref: input, engine, tableName: `pipe-newrows-${ctx.runId}-${ctx.nodeId}-now`, label: 'The "data" input' });
    if (!loaded.ok) return fail(loaded.message);
    // The version's own count didn't say how big it is, the rows do.
    if (loaded.df.rowCount > ML_MAX_ROWS) return newRowsInEngine(ctx, engine, { datasetId, current: current.version, before: beforeResolved, mark, signature, watermark });

    let why: string | null = null; // set when every row is treated as new
    let indexes: number[] | null = null;
    let counts = { newCount: 0, changedCount: 0 };
    let columnNote = "";
    if (!mark) why = "First read";
    else if (mark.signature !== signature) why = "This step's settings changed since it last read";
    else {
      const before = await loadVersionFrame({
        projectId: config.projectId,
        ref: { kind: "Dataset", projectId: config.projectId, assetId: datasetId, versionId: mark.versionId },
        engine,
        tableName: `pipe-newrows-${ctx.runId}-${ctx.nodeId}-before`,
        label: `The version read last time (v${mark.versionNumber ?? "?"})`,
      });
      if (!before.ok) why = `The version read last time is no longer available (${before.message})`;
      else {
        // Its own count didn't say how big it is, the rows do: too big for this comparison, so the engine does it.
        if (before.df.rowCount > ML_MAX_ROWS) return newRowsInEngine(ctx, engine, { datasetId, current: current.version, before: beforeResolved, mark, signature, watermark });
        const found = findNewRows(loaded.df, before.df, { keyColumns: config.keyColumns, includeChanged: config.includeChanged });
        if (!found.ok) return fail(found.message);
        indexes = found.indexes;
        counts = found;
        if (found.added.length > 0) columnNote += ` New column${found.added.length === 1 ? "" : "s"}: ${found.added.join(", ")}.`;
        if (found.removed.length > 0) columnNote += ` No longer there: ${found.removed.join(", ")}.`;
      }
    }

    const df = indexes ? selectRows(loaded.df, indexes) : loaded.df;
    if (df.rowCount === 0) {
      return { ok: true, outputs: {}, diagnostics: [], note: `No new rows since v${mark?.versionNumber ?? "?"}, the data is now at v${number}.${columnNote}`, watermark };
    }

    const inputName = (await getDatasetRow(config.projectId, datasetId))?.name ?? "dataset";
    let outputDatasetId: string;
    try {
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (new rows)`,
        inputDatasetIds: [datasetId],
        inheritMlSchemaFrom: datasetId,
      });
      outputDatasetId = resolved.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df,
      createdBy: "transform",
      label: mark && !why ? `New rows v${mark.versionNumber ?? "?"} → v${number}` : `All rows of v${number}`,
      inputVersionIds: [current.version.id],
    });

    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "data.newRows",
      completeness: "full",
      label: `${df.rowCount} rows · ${df.columns.length} columns`,
    };
    const rows = df.rowCount.toLocaleString();
    const note = why
      ? `${why}, every row (${rows}) is new. The data is at v${number}.${columnNote}`
      : `${rows} new row${df.rowCount === 1 ? "" : "s"}${counts.changedCount > 0 ? ` (${counts.newCount} added, ${counts.changedCount} changed)` : ""} since v${mark?.versionNumber ?? "?"}, the data is now at v${number}.${columnNote}`;
    return { ok: true, outputs: { output }, diagnostics: [note], note, watermark };
  },
};
