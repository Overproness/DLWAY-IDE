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
    });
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
