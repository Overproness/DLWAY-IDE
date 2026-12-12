// Replays an already-fitted preprocessing on a dataset — never re-fitting. This is how the exact
// preprocessing a model was trained with reaches new data (rows to score, a fresh export) so the
// model sees features built the same way. Steps that only make sense while training (oversampling,
// data valuation) are skipped, as PipelineRunner.transform always does.

import { PipelineRunner } from "@/lib/ml/preprocessing/pipeline";
import { ensureCustomStepsRegistered } from "@/lib/ml/preprocessing/customSteps/store";
import "@/lib/ml/preprocessing/transforms/index";
import { isFittedPreprocessingAsset, loadFittedPreprocessing } from "@/lib/ml/fittedPreprocessing";
import { getAsset } from "@/lib/project-store";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { columnOf, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { applyOnEngine, ENGINE_PREPROCESSING_MAX_ROWS, tooBigReason } from "../ml/preprocessingOnEngine";
import type { FittedPreprocessingFile } from "@/lib/ml/fittedPreprocessing";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { applyPreprocessingAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ApplyPreprocessingAdapterConfig {
  projectId: string;
  output?: DatasetOutputPolicy;
}

/** A table past what the page holds: what the fitted pipeline learned is applied to it in the data engine, and the result is written out from there. */
async function applyOnEngineRoute(
  ctx: ExecuteContext<ApplyPreprocessingAdapterConfig>,
  file: FittedPreprocessingFile,
  fittedAssetId: string | undefined,
  big: { version: DatasetVersion; tableSql: string; rowCount: number },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const engine = ctx.runtimeServices?.engine as EngineHandle;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  if (big.rowCount > ENGINE_PREPROCESSING_MAX_ROWS) return fail(`The data has ${big.rowCount.toLocaleString()} rows; preprocessing is limited to ${ENGINE_PREPROCESSING_MAX_ROWS.toLocaleString()}.`);
  try {
    const have = new Set((await engine.query(`SELECT * FROM ${big.tableSql} LIMIT 0`)).columns.map((c) => c.name));
    const missing = file.inputColumns.filter((c) => !have.has(c.name));
    if (missing.length > 0) return fail(`The data is missing column(s) the preprocessing was fitted on: ${missing.map((c) => c.name).join(", ")}.`);
    const applied = await applyOnEngine(engine, file.pipeline.steps, file.pipeline.fittedStates, big.tableSql);
    if (!applied.ok) return fail(tooBigReason(big.rowCount, ML_MAX_ROWS, applied.failure));
    const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
    const resolved = await resolveOutputDataset({
      projectId: config.projectId,
      definitionId: ctx.definitionId,
      nodeId: ctx.nodeId,
      policy: config.output,
      origin: "preprocessing_output",
      defaultName: `${inputName} (preprocessed)`,
      inputDatasetIds: [ctx.inputs.data.assetId!],
      inheritMlSchemaFrom: ctx.inputs.data.assetId,
    });
    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: resolved.datasetId,
      selectSql: applied.sql,
      createdBy: "prepflow",
      label: "fitted preprocessing applied",
      inputVersionIds: fittedAssetId ? [big.version.id, fittedAssetId] : [big.version.id],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      maxRows: ENGINE_PREPROCESSING_MAX_ROWS,
    });
    if (!published.ok) return fail(published.reason === "empty" ? "The steps left no rows." : "The preprocessed rows could not be published.");
    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: resolved.datasetId,
      versionId: published.version.id,
      producedByOperationId: "ml.applyPreprocessing",
      completeness: "full",
    };
    return { ok: true, outputs: { output }, diagnostics: [`Applied ${file.pipeline.steps.filter((s) => s.enabled).length} fitted step(s) to ${big.rowCount.toLocaleString()} row(s) in the data engine.`] };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export const applyPreprocessingAdapter: OperationAdapter<ApplyPreprocessingAdapterConfig> = {
  operationId: "ml.applyPreprocessing",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [
    { name: "data", kind: "Dataset", required: true },
    { name: "fitted", kind: "FittedPreprocessing", required: true },
  ],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  cacheResult: true,
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: true,
    fitApplyModes: true,
  },

  async validate(config: ApplyPreprocessingAdapterConfig): Promise<ValidateResult> {
    const parsed = applyPreprocessingAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) {
        return { ok: false, issues: [{ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` }] };
      }
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ApplyPreprocessingAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    // A flow may use steps a person wrote: they are put in the registry first, as the PrepFlow tab does.
    await ensureCustomStepsRegistered(config.projectId).catch(() => []);
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("applyPreprocessingAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // ── The fitted state ─────────────────────────────────────────────────────
    const fittedRef = ctx.inputs.fitted;
    const fittedAsset = fittedRef?.assetId ? getAsset(fittedRef.assetId, config.projectId) : null;
    const hash = fittedRef?.contentHash ?? (fittedAsset && isFittedPreprocessingAsset(fittedAsset) ? (fittedAsset.metadata.hash as string) : undefined);
    if (!hash) return fail('The "fitted" input isn\'t connected to a step that produced fitted preprocessing.');
    const file = await loadFittedPreprocessing(config.projectId, hash);
    if (!file) return fail("The stored fitted preprocessing is missing or damaged, fit it again.");

    // ── The rows ─────────────────────────────────────────────────────────────
    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-applyprep-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
      maxRows: ML_MAX_ROWS,
    });
    // More rows than the page holds: the fitted steps are written onto the table in the data engine (preprocessingOnEngine.ts).
    if (!loaded.ok && loaded.tooBig) return applyOnEngineRoute(ctx, file, fittedAsset?.id, loaded.tooBig);
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; preprocessing in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);
    const missing = file.inputColumns.filter((c) => !columnOf(df, c.name));
    if (missing.length > 0) return fail(`The data is missing column(s) the preprocessing was fitted on: ${missing.map((c) => c.name).join(", ")}.`);

    const applied = await PipelineRunner.transform(file.pipeline, df, { strict: true });
    if (applied.failedStepId) {
      const step = file.pipeline.steps.find((s) => s.id === applied.failedStepId);
      return fail(`Step "${step?.label ?? step?.transformId ?? applied.failedStepId}" failed: ${applied.failedError}`);
    }

    // ── Publish ──────────────────────────────────────────────────────────────
    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
      const resolved = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "preprocessing_output",
        defaultName: `${inputName} (preprocessed)`,
        inputDatasetIds: [ctx.inputs.data.assetId!],
        inheritMlSchemaFrom: ctx.inputs.data.assetId,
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
      df: applied.df,
      createdBy: "prepflow",
      label: "fitted preprocessing applied",
      inputVersionIds: fittedAsset ? [dataVersion.id, fittedAsset.id] : [dataVersion.id],
    });

    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "ml.applyPreprocessing",
      completeness: "full",
    };
    return { ok: true, outputs: { output }, diagnostics: [`Applied ${file.pipeline.steps.filter((s) => s.enabled).length} fitted step(s) to ${df.rowCount} row(s).`, ...applied.log] };
  },
};
