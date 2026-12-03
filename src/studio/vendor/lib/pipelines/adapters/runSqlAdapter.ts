// Runs one SQL query over the datasets connected to the step and publishes the result as the next version of a dataset (a Parquet file written by the engine itself,
// so the rows never become JavaScript values — see assets/publishQueryAsVersion.ts). It is a saved view you can
// schedule: the query is part of the pipeline (so a revision records exactly which SQL ran), what it reads is the connected datasets (so lineage and
// dependencies are the pipeline's own), and what it makes is an ordinary dataset — which a dashboard or another step can read like any other.
//
// The query runs in DLWAY's in-browser DuckDB. The connected datasets are the tables `data` (first, required), `other` and `third`. It has to be
// ONE read-only query (see data/sqlStep.ts); a result over the row limit fails the step rather than being clipped; a result with no rows fails too
// (an empty table is almost always a mistake, and downstream steps would be fed nothing). Honest limits: only datasets stored in this browser can be
// queried (not a Hugging Face dataset read in place); a query that uses random() or now() gives a different table each run, so its result is never
// reused from an earlier run.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { countQueryRows, publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { DEFAULT_SQL_ROWS, MAX_SQL_ROWS, SQL_TABLES, sqlProblem } from "../data/sqlStep";
import { sqlIsDeterministic } from "../data/determinism";
import { runSqlAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface RunSqlAdapterConfig {
  projectId: string;
  /** One read-only query over the tables data, other and third. */
  sql: string;
  /** The most rows the result may have; more fails the step. Defaults to 1,000,000. */
  maxRows?: number;
  /** Publish a result with no rows instead of failing. */
  allowEmpty?: boolean;
  /** Where the result goes; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const runSqlAdapter: OperationAdapter<RunSqlAdapterConfig> = {
  operationId: "data.runSql",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [
    { name: "data", kind: "Dataset", required: true },
    { name: "other", kind: "Dataset", required: false },
    { name: "third", kind: "Dataset", required: false },
  ],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // A query may use random() or now(): the same inputs need not give the same table.
    deterministicCaching: false,
    fitApplyModes: false,
  },
  // A query that uses neither the clock nor random numbers gives the same table for the same datasets, so a run reuses the last result when the query and the connected datasets are as they were.
  cacheResult: true,
  async cacheIdentity({ config }) {
    return sqlIsDeterministic(config.sql) && config.output?.mode !== "existing" ? { deterministic: true } : null;
  },

  async validate(config: RunSqlAdapterConfig): Promise<ValidateResult> {
    const parsed = runSqlAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const problem = sqlProblem(parsed.data.sql);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RunSqlAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("runSqlAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const problem = sqlProblem(config.sql);
    if (problem) return fail(problem);
    const maxRows = Math.min(config.maxRows ?? DEFAULT_SQL_ROWS, MAX_SQL_ROWS);

    const connected = SQL_TABLES.filter((port) => ctx.inputs[port]?.assetId && ctx.inputs[port]?.versionId);
    if (!connected.includes("data")) return fail('The "data" input isn\'t connected to a step that produced a dataset.');

    // Each connected dataset becomes a table named for its port.
    const inputVersionIds: string[] = [];
    const views: string[] = [];
    try {
      for (const port of connected) {
        const ref = ctx.inputs[port] as ArtifactReference;
        const resolved = await resolveDatasetVersion(config.projectId, ref.assetId!, { policy: "pinned", versionId: ref.versionId! });
        if (!resolved.ok) return fail(`The "${port}" input: ${resolved.message}`);
        let reader: string;
        try {
          reader = await registerDatasetVersionTable(config.projectId, resolved.version, engine, `pipe-sql-${ctx.runId}-${ctx.nodeId}-${port}`);
        } catch (err) {
          return fail(`The "${port}" input can't be queried: ${err instanceof Error ? err.message : String(err)}`);
        }
        await engine.query(`CREATE OR REPLACE TEMP VIEW ${quoteIdent(port)} AS SELECT * FROM ${reader}`);
        views.push(port);
        inputVersionIds.push(resolved.version.id);
      }

      // Counted by the engine first: a query that doesn't run, a result over the limit and an empty one are all refused before a dataset is made or a byte is written.
      let rowCount: number;
      try {
        rowCount = await countQueryRows(engine, config.sql);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return fail(`The query failed: ${detail}${/does not exist|not found|catalog/i.test(detail) ? `, the tables it can read are ${connected.join(", ")}${connected.length < SQL_TABLES.length ? " (connect a dataset to \"other\" or \"third\" to use more)" : ""}` : ""}`);
      }
      if (rowCount > maxRows) return fail(`The query returns ${rowCount.toLocaleString()} rows, more than the limit of ${maxRows.toLocaleString()}, so it was not published (a partial table would look complete). Narrow it, or raise the row limit (up to ${MAX_SQL_ROWS.toLocaleString()}).`);
      if (rowCount === 0 && !config.allowEmpty) return fail("The query returned no rows. Nothing was published, check its WHERE and JOIN conditions.");

      let datasetId: string;
      try {
        const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
        const resolvedOutput = await resolveOutputDataset({
          projectId: config.projectId,
          definitionId: ctx.definitionId,
          nodeId: ctx.nodeId,
          policy: config.output,
          origin: "transform",
          defaultName: `${inputName} (query)`,
          inputDatasetIds: connected.map((port) => ctx.inputs[port].assetId!),
        });
        datasetId = resolvedOutput.datasetId;
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }

      const firstLine = config.sql.trim().split("\n")[0].slice(0, 80);
      const published = await publishQueryAsVersion({
        projectId: config.projectId,
        engine,
        datasetId,
        selectSql: config.sql,
        createdBy: "transform",
        label: `SQL: ${firstLine}`,
        inputVersionIds,
        commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
        maxRows,
        allowEmpty: config.allowEmpty,
      });
      if (!published.ok) return fail(published.reason === "empty" ? "The query returned no rows. Nothing was published, check its WHERE and JOIN conditions." : `The query returns more than ${maxRows.toLocaleString()} rows, so it was not published.`);
      const { version } = published;
      const output: ArtifactReference = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: datasetId,
        versionId: version.id,
        producedByOperationId: "data.runSql",
        completeness: "full",
        label: `${published.rowCount} rows · ${published.columns.length} columns`,
      };
      const note = `The query returned ${published.rowCount.toLocaleString()} rows × ${published.columns.length} columns from ${connected.join(", ")}, published as v${version.versionNumber}.`;
      return { ok: true, outputs: { output }, diagnostics: [note], note };
    } finally {
      for (const view of views) await engine.query(`DROP VIEW IF EXISTS ${quoteIdent(view)}`).catch(() => {});
    }
  },
};
