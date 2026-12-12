// Fits a saved PrepFlow workflow's steps on the TRAINING rows of a split dataset only, then applies
// those same fitted steps to the validation and test rows. Held-out rows never contribute to the
// statistics (means, vocabularies, encodings), so evaluating on them stays honest — the leak that
// running a PrepFlow over the whole dataset before splitting would introduce.
//
//   train rows      → fit + transform   (steps that only make sense on training data — oversampling,
//                                         data valuation — run here and here alone)
//   val / test rows → transform with the fitted state (training-only steps are skipped)
//
// Outputs the transformed rows (still carrying their `split` column) and the fitted state as a
// `fittedPreprocessing` artifact, which Apply preprocessing can replay on new data later.

import { PipelineRunner } from "@/lib/ml/preprocessing/pipeline";
import { ensureCustomStepsRegistered } from "@/lib/ml/preprocessing/customSteps/store";
import type { Column, DataFrame } from "@/lib/ml/preprocessing/types";
import { registerFittedPreprocessing, type FittedPreprocessingFile } from "@/lib/ml/fittedPreprocessing";
import { commitAssetId, stepStamp } from "../assets/commitProvenance";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { columnOf, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { ENGINE_PREPROCESSING_MAX_ROWS, fitSplitOnEngine, splitPartitions, tooBigReason } from "../ml/preprocessingOnEngine";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { concatFrames, loadLinearPipeline, selectRows } from "../ml/preprocessingSupport";
import { fitPreprocessingAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface FitPreprocessingAdapterConfig {
  projectId: string;
  /** The saved PrepFlow workflow (a single chain of steps) to fit. */
  prepFlowAssetId: string;
  output?: DatasetOutputPolicy;
}

type Partition = "train" | "val" | "test";

function withSplit(df: DataFrame, split: Partition): DataFrame {
  const column: Column = { name: "split", type: "string", values: new Array(df.rowCount).fill(split) };
  return { ...df, columns: [...df.columns, column] };
}

/** A table past what the page holds: fitted on the train rows and applied to the others without leaving the data engine. */
async function fitOnEngine(
  ctx: ExecuteContext<FitPreprocessingAdapterConfig>,
  workflow: Extract<ReturnType<typeof loadLinearPipeline>, { ok: true }>,
  big: { version: import("@/lib/dataHub/model/types").DatasetVersion; tableSql: string; rowCount: number },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const engine = ctx.runtimeServices?.engine as EngineHandle;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  if (big.rowCount > ENGINE_PREPROCESSING_MAX_ROWS) return fail(`The data has ${big.rowCount.toLocaleString()} rows; preprocessing is limited to ${ENGINE_PREPROCESSING_MAX_ROWS.toLocaleString()}.`);
  try {
    const cut = await splitPartitions(engine, big.tableSql);
    if (!cut.ok) return fail(cut.message);
    const run = await fitSplitOnEngine(engine, workflow.pipeline.steps, cut.parts);
    if (!run.ok) return fail(run.message ?? tooBigReason(big.rowCount, ML_MAX_ROWS, run.failure) + (run.failure.part ? ` (on the ${run.failure.part} rows)` : ""));
    const { output: ran } = run;
    const file: FittedPreprocessingFile = {
      formatVersion: 1,
      kind: "fittedPreprocessing",
      pipeline: { ...workflow.pipeline, fittedStates: ran.fittedStates, updatedAt: Date.now() },
      inputColumns: ran.inputColumns,
      outputColumns: ran.outputColumns,
      fit: { partition: "train", rowsFitted: cut.parts.counts.train, sourceVersionId: big.version.id, prepFlowAssetId: config.prepFlowAssetId, targetColumn: workflow.targetColumn },
      fittedAt: new Date().toISOString(),
    };
    const registered = await registerFittedPreprocessing(config.projectId, file, {
      assetId: commitAssetId("fittedPreprocessing", ctx),
      name: `${workflow.assetName}, fitted`,
      inputs: [big.version.id, config.prepFlowAssetId],
      metadata: { source: "pipeline", ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }), prepFlowAssetId: config.prepFlowAssetId },
    });
    if (!registered) return fail("The fitted preprocessing could not be registered in the project.");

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
    const stepCount = file.pipeline.steps.filter((s) => s.enabled).length;
    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: resolved.datasetId,
      selectSql: ran.sql,
      createdBy: "prepflow",
      label: `${stepCount} step(s) fitted on ${cut.parts.counts.train} train row(s)`,
      inputVersionIds: [big.version.id, registered.asset.id],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      maxRows: ENGINE_PREPROCESSING_MAX_ROWS,
    });
    if (!published.ok) return fail(published.reason === "empty" ? "The steps left no rows." : "The preprocessed rows could not be published.");
    const label = `${stepCount} step${stepCount === 1 ? "" : "s"} · fitted on ${cut.parts.counts.train} train row${cut.parts.counts.train === 1 ? "" : "s"}`;
    const output: ArtifactReference = {
      kind: "DatasetPartitions",
      projectId: config.projectId,
      assetId: resolved.datasetId,
      versionId: published.version.id,
      producedByOperationId: "ml.fitPreprocessing",
      completeness: "full",
      label,
    };
    const fittedRef: ArtifactReference = {
      kind: "FittedPreprocessing",
      projectId: config.projectId,
      assetId: registered.asset.id,
      contentHash: registered.hash,
      producedByOperationId: "ml.fitPreprocessing",
      completeness: "full",
      label,
    };
    return { ok: true, outputs: { output, fitted: fittedRef }, diagnostics: [`${label}, run in the data engine over ${big.rowCount.toLocaleString()} rows (more than the ${ML_MAX_ROWS.toLocaleString()} the page holds).`] };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export const fitPreprocessingAdapter: OperationAdapter<FitPreprocessingAdapterConfig> = {
  operationId: "ml.fitPreprocessing",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "DatasetPartitions", required: true }],
  outputPorts: [
    { name: "output", kind: "DatasetPartitions", required: true },
    { name: "fitted", kind: "FittedPreprocessing", required: true },
  ],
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

  async validate(config: FitPreprocessingAdapterConfig): Promise<ValidateResult> {
    const parsed = fitPreprocessingAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const loaded = loadLinearPipeline(config.projectId, config.prepFlowAssetId);
    if (!loaded.ok) return { ok: false, issues: [{ severity: "error", message: loaded.message }] };
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) {
        return { ok: false, issues: [{ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` }] };
      }
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<FitPreprocessingAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    // A flow may use steps a person wrote: they are put in the registry first, as the PrepFlow tab does.
    await ensureCustomStepsRegistered(config.projectId).catch(() => []);
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("fitPreprocessingAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const workflow = loadLinearPipeline(config.projectId, config.prepFlowAssetId, ctx.pinnedAssets);
    if (!workflow.ok) return fail(workflow.message);

    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-fitprep-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
      maxRows: ML_MAX_ROWS,
    });
    // More rows than the page holds: the steps run in the data engine over the table, and only what they learned and the result's file come back (preprocessingOnEngine.ts).
    if (!loaded.ok && loaded.tooBig) return fitOnEngine(ctx, workflow, loaded.tooBig);
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: dataVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; preprocessing in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    const indexes: Record<Partition, number[]> = { train: [], val: [], test: [] };
    let other = 0;
    splitColumn.values.forEach((value, i) => {
      if (value === "train" || value === "val" || value === "test") indexes[value].push(i);
      else other++;
    });
    if (other > 0) return fail(`${other} row(s) have a "split" value other than train, val or test.`);
    if (indexes.train.length === 0) return fail('The "split" column has no "train" rows to fit on.');

    // ── Fit on the training rows alone ───────────────────────────────────────
    const trainInput = selectRows(df, indexes.train, ["split"]);
    const fitted = await PipelineRunner.fitTransform(workflow.pipeline, trainInput, { strict: true });
    if (fitted.failedStepId) {
      const step = workflow.pipeline.steps.find((s) => s.id === fitted.failedStepId);
      return fail(`Step "${step?.label ?? step?.transformId ?? fitted.failedStepId}" failed while fitting on the training rows: ${fitted.failedError}`);
    }

    // ── Apply the fitted state to the held-out rows ──────────────────────────
    const frames: DataFrame[] = [withSplit(fitted.df, "train")];
    for (const partition of ["val", "test"] as const) {
      if (indexes[partition].length === 0) continue;
      const applied = await PipelineRunner.transform(fitted.pipeline, selectRows(df, indexes[partition], ["split"]), { strict: true });
      if (applied.failedStepId) {
        const step = workflow.pipeline.steps.find((s) => s.id === applied.failedStepId);
        return fail(`Step "${step?.label ?? step?.transformId ?? applied.failedStepId}" failed on the ${partition} rows: ${applied.failedError}`);
      }
      frames.push(withSplit(applied.df, partition));
    }
    const combined = concatFrames(frames);
    if (!combined.ok) return fail(combined.message);

    // ── Keep the fitted state, then publish the transformed rows ─────────────
    const file: FittedPreprocessingFile = {
      formatVersion: 1,
      kind: "fittedPreprocessing",
      pipeline: fitted.pipeline,
      inputColumns: trainInput.columns.map((c) => ({ name: c.name, type: c.type })),
      outputColumns: fitted.df.columns.map((c) => c.name),
      fit: { partition: "train", rowsFitted: indexes.train.length, sourceVersionId: dataVersion.id, prepFlowAssetId: config.prepFlowAssetId, targetColumn: workflow.targetColumn },
      fittedAt: new Date().toISOString(),
    };
    const registered = await registerFittedPreprocessing(config.projectId, file, {
      assetId: commitAssetId("fittedPreprocessing", ctx),
      name: `${workflow.assetName}, fitted`,
      inputs: [dataVersion.id, config.prepFlowAssetId],
      metadata: { source: "pipeline", ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }), prepFlowAssetId: config.prepFlowAssetId },
    });
    if (!registered) return fail("The fitted preprocessing could not be registered in the project.");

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
    const stepCount = file.pipeline.steps.filter((s) => s.enabled).length;
    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df: combined.df,
      createdBy: "prepflow",
      label: `${stepCount} step(s) fitted on ${indexes.train.length} train row(s)`,
      inputVersionIds: [dataVersion.id, registered.asset.id],
    });

    const label = `${stepCount} step${stepCount === 1 ? "" : "s"} · fitted on ${indexes.train.length} train row${indexes.train.length === 1 ? "" : "s"}`;
    const output: ArtifactReference = {
      kind: "DatasetPartitions",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "ml.fitPreprocessing",
      completeness: "full",
    };
    const fittedRef: ArtifactReference = {
      kind: "FittedPreprocessing",
      projectId: config.projectId,
      assetId: registered.asset.id,
      contentHash: registered.hash,
      producedByOperationId: "ml.fitPreprocessing",
      completeness: "full",
      label,
    };
    return {
      ok: true,
      outputs: { output, fitted: fittedRef },
      diagnostics: [`Fitted ${label}; applied to ${indexes.val.length} val and ${indexes.test.length} test row(s).`, ...fitted.log],
    };
  },
};
