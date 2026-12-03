// Scores the rows of a dataset with a model hosted elsewhere (Azure ML, SageMaker, Vertex AI, MLflow serving, TF Serving, any HTTP service that takes rows and returns predictions) and publishes the rows
// with the predictions added as the next version of the step's dataset. The rows go out in batches in the shape the service expects (lib/ml/endpointScoring.ts), a busy service is retried, and a service that
// answers wrongly (an error, a different number of predictions than rows) fails the step with what it said.
//
// Honest limits: it runs in the browser, so the service has to allow calls from a web page (CORS) and be reachable over https from an https page; an access key typed into the step is saved with the
// pipeline (and an export of it), so use a key that can only score; the rows leave the computer, so this is a step to choose on purpose, never a default.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { endpointProblem, scoreWithEndpoint, type RequestFormat } from "@/lib/ml/endpointScoring";
import { columnOf, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { scoreEndpointAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ScoreEndpointAdapterConfig {
  projectId: string;
  url: string;
  headers?: { name: string; value: string }[];
  format: RequestFormat;
  /** The key the rows sit under in the body; the usual one for the format when empty. */
  bodyKey?: string;
  /** The columns sent (all when empty). */
  columns?: string[];
  batchSize?: number;
  /** Where the predictions are in the service's answer. */
  responsePath?: string;
  outputColumn?: string;
  output?: DatasetOutputPolicy;
}

export const scoreEndpointAdapter: OperationAdapter<ScoreEndpointAdapterConfig> = {
  operationId: "ml.scoreEndpoint",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "scored", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "external-write",
  capabilities: { cancellation: true, resume: false, batching: true, retries: true, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: ScoreEndpointAdapterConfig): Promise<ValidateResult> {
    const parsed = scoreEndpointAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const problem = endpointProblem(parsed.data.url);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ScoreEndpointAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("scoreEndpointAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const parsed = scoreEndpointAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const loaded = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-endpoint-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount === 0) return fail("The data has no rows to score.");
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; scoring through an endpoint from the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);
    const names = config.columns && config.columns.length > 0 ? config.columns : df.columns.map((c) => c.name);
    const missing = names.filter((n) => !columnOf(df, n));
    if (missing.length > 0) return fail(`The data has no column ${missing.map((m) => `"${m}"`).join(", ")}.`);
    const cols = names.map((n) => columnOf(df, n)!);
    const rows = Array.from({ length: df.rowCount }, (_, i) => cols.map((c) => (isMissing(c.values[i]) ? null : (c.values[i] as string | number | boolean))));

    ctx.onProgress?.(0, `Scoring ${df.rowCount.toLocaleString()} row(s) at ${new URL(config.url.trim()).host}…`);
    let result;
    try {
      result = await scoreWithEndpoint(
        { url: config.url, headers: config.headers, format: config.format, bodyKey: config.bodyKey, batchSize: config.batchSize, responsePath: config.responsePath, outputColumn: config.outputColumn },
        names,
        rows,
        { signal: ctx.cancellationSignal, onProgress: (done, total) => ctx.onProgress?.(done / total, `Scored ${done.toLocaleString()} of ${total.toLocaleString()} row(s)`), onRetry: (m) => ctx.onLog?.("warn", m) },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return message === "Cancelled." ? fail(message) : fail(message, /answered (429|5\d\d)|did not answer|Couldn't reach/.test(message));
    }
    // The predictions are added after the table's own columns, under free names.
    const taken = new Set(df.columns.map((c) => c.name));
    const added = result.columns.map((c) => {
      let name = c.name;
      for (let n = 2; taken.has(name); n++) name = `${c.name}_${n}`;
      taken.add(name);
      return { ...c, name };
    });
    const output: DataFrame = { rowCount: df.rowCount, columns: [...df.columns, ...added] };

    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
      const resolved = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: ctx.nodeId, policy: config.output, origin: "transform", defaultName: `${inputName} (scored)`, inputDatasetIds: [ctx.inputs.data.assetId!] });
      outputDatasetId = resolved.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const host = new URL(config.url.trim()).host;
    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df: output,
      createdBy: "transform",
      label: `${df.rowCount} scored by ${host}`,
      inputVersionIds: [dataVersion.id],
    });
    const scored: ArtifactReference = { kind: "Dataset", projectId: config.projectId, assetId: outputDatasetId, versionId: version.id, producedByOperationId: "ml.scoreEndpoint", completeness: "full" };
    const summary = `Scored ${df.rowCount.toLocaleString()} row(s) at ${host} in ${result.requests} request${result.requests === 1 ? "" : "s"}${result.retries > 0 ? ` (${result.retries} retried)` : ""}; added ${added.map((c) => c.name).join(", ")}.`;
    return { ok: true, outputs: { scored }, note: summary, diagnostics: [`Scored ${df.rowCount.toLocaleString()} row(s) at ${host} in ${result.requests} request${result.requests === 1 ? "" : "s"}${result.retries > 0 ? ` (${result.retries} retried)` : ""}; added ${added.map((c) => c.name).join(", ")}.`] };
  },
};
