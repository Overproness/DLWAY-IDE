// Assigns every row of a dataset to a train, validation or test partition — the pipeline's
// "Split dataset" step. It runs the registered `split-dataset` transform (seeded, so the same seed
// on the same rows always gives the same split) and publishes the result as a version of the node's
// output dataset with an added `split` column, which is exactly what Model Builder's generated
// training code and the Evaluate step read. Its output kind is `DatasetPartitions`: a dataset
// version whose rows carry their partition.
//
// Self-registers the transform registry so a run never depends on which panels were opened.
import "@/lib/ml/preprocessing/transforms/index";

import { getTransform } from "@/lib/ml/preprocessing/registry";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { columnOf, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { splitInEngine } from "../data/splitSql";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { SplitMode } from "../ml/splitDefaults";
import { splitDatasetAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface SplitDatasetAdapterConfig {
  projectId: string;
  trainFraction: number;
  valFraction: number;
  splitMode: SplitMode;
  randomSeed: number;
  stratifyColumn?: string;
  output?: DatasetOutputPolicy;
}

/** A column with this many distinct values relative to its rows is an identifier, not a class: a
 *  stratified split on it puts every row into its own group and sends them all to train. */
const ID_LIKE_UNIQUE_RATIO = 0.5;
const ID_LIKE_MIN_UNIQUE = 20;

function stratifyColumnProblem(df: DataFrame, name: string): string | null {
  const column = columnOf(df, name);
  if (!column) return `The stratify column "${name}" isn't in this dataset.`;
  const unique = new Set(column.values.map((v) => String(v))).size;
  if (unique > ID_LIKE_MIN_UNIQUE && unique / Math.max(1, df.rowCount) > ID_LIKE_UNIQUE_RATIO) {
    return `"${name}" has ${unique} distinct values across ${df.rowCount} rows, it looks like an ID rather than a class, so stratifying on it would not keep class proportions.`;
  }
  return null;
}

/** The most rows a table can have for the engine to split it (the table is written once, in shuffled order; see data/splitSql.ts). */
export const SPLIT_ENGINE_MAX_ROWS = 10_000_000;

async function splitBigTable(ctx: ExecuteContext<SplitDatasetAdapterConfig>, engine: EngineHandle, version: DatasetVersion): Promise<ExecuteResult> {
  const { config } = ctx;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  if (version.stats.rowCount! > SPLIT_ENGINE_MAX_ROWS) return fail(`This dataset has ${version.stats.rowCount!.toLocaleString()} rows; splitting it is limited to ${SPLIT_ENGINE_MAX_ROWS.toLocaleString()}.`);
  if (config.splitMode === "stratified" && !config.stratifyColumn) return fail("Pick the column to stratify on.");
  let tableSql: string;
  try {
    tableSql = await registerDatasetVersionTable(config.projectId, version, engine, `pipe-split-${ctx.runId}-${ctx.nodeId}`);
  } catch (err) {
    return fail(`The rows can't be read in the engine: ${err instanceof Error ? err.message : String(err)}`);
  }
  const split = await splitInEngine({ engine, tableSql, trainFraction: config.trainFraction, valFraction: config.valFraction, mode: config.splitMode, seed: config.randomSeed, stratifyColumn: config.stratifyColumn });
  if (!split.ok) return fail(split.message);
  try {
    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
      outputDatasetId = (
        await resolveOutputDataset({
          projectId: config.projectId,
          definitionId: ctx.definitionId,
          nodeId: ctx.nodeId,
          policy: config.output,
          origin: "preprocessing_output",
          defaultName: `${inputName} (split)`,
          inputDatasetIds: [ctx.inputs.data.assetId!],
          inheritMlSchemaFrom: ctx.inputs.data.assetId,
        })
      ).datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const published = await publishQueryAsVersion({
      projectId: config.projectId,
      engine,
      datasetId: outputDatasetId,
      selectSql: split.selectSql,
      createdBy: "prepflow",
      label: `Split: train=${split.counts.train}, val=${split.counts.val}, test=${split.counts.test}`,
      inputVersionIds: [version.id],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      maxRows: SPLIT_ENGINE_MAX_ROWS,
    });
    if (!published.ok) return fail(published.reason === "empty" ? "There are no rows to split." : `The table has ${published.rowCount.toLocaleString()} rows, more than the ${published.maxRows.toLocaleString()} a split can keep.`);
    const partitions: ArtifactReference = { kind: "DatasetPartitions", projectId: config.projectId, assetId: outputDatasetId, versionId: published.version.id, producedByOperationId: "ml.splitDataset", completeness: "full" };
    const shuffled = config.splitMode === "sequential" ? "in their original order" : "in a shuffled order, so a model read a page at a time sees every class on every page";
    return {
      ok: true,
      outputs: { partitions },
      diagnostics: [`Split: train=${split.counts.train}, val=${split.counts.val}, test=${split.counts.test}`, `The table is too big to hold as rows, so it was split inside the engine (a seeded hash of each row's position, not the random-number generator a small table uses) and written ${shuffled}.`],
    };
  } finally {
    await split.cleanup();
  }
}

export const splitDatasetAdapter: OperationAdapter<SplitDatasetAdapterConfig> = {
  operationId: "ml.splitDataset",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "partitions", kind: "DatasetPartitions", required: true }],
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
    fitApplyModes: false,
  },

  async validate(config: SplitDatasetAdapterConfig): Promise<ValidateResult> {
    const parsed = splitDatasetAdapterConfigSchema.safeParse(config);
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

  async execute(ctx: ExecuteContext<SplitDatasetAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("splitDatasetAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const parsed = splitDatasetAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    // A table past the in-memory limit is split inside the engine and written straight to Parquet; nothing here holds its rows.
    const inputRef = ctx.inputs.data;
    const inputResolved = inputRef?.assetId && inputRef.versionId ? await resolveDatasetVersion(config.projectId, inputRef.assetId, { policy: "pinned", versionId: inputRef.versionId }) : null;
    if (inputResolved?.ok && (inputResolved.version.stats.rowCount ?? 0) > ML_MAX_ROWS) return splitBigTable(ctx, engine, inputResolved.version);

    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-split-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    if (loaded.df.rowCount > ML_MAX_ROWS) {
      return fail(`This dataset has ${loaded.df.rowCount.toLocaleString()} rows; splitting in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);
    }
    if (loaded.df.rowCount < 3) return fail(`This dataset has only ${loaded.df.rowCount} row(s), too few to split into train, validation and test.`);

    // An existing `split` column would be joined by a second one from the transform, and anything
    // reading "split" would pick up the old assignment.
    const source: DataFrame = { ...loaded.df, columns: loaded.df.columns.filter((c) => c.name !== "split") };

    if (config.splitMode === "stratified") {
      const problem = stratifyColumnProblem(source, config.stratifyColumn!);
      if (problem) return fail(problem);
    }

    const transform = getTransform("split-dataset");
    if (!transform) return fail('The "split-dataset" transform is not registered.');
    const { result } = transform.fitTransform(source, {
      trainFraction: config.trainFraction,
      valFraction: config.valFraction,
      testFraction: 1 - config.trainFraction - config.valFraction,
      splitMode: config.splitMode,
      randomSeed: config.randomSeed,
      _targetColumn: config.stratifyColumn,
    } as never);

    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
      const output = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "preprocessing_output",
        defaultName: `${inputName} (split)`,
        inputDatasetIds: [ctx.inputs.data.assetId!],
        inheritMlSchemaFrom: ctx.inputs.data.assetId,
      });
      outputDatasetId = output.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df: result.df,
      createdBy: "prepflow",
      label: result.diagnostics[0],
      inputVersionIds: [loaded.version.id],
    });

    const partitions: ArtifactReference = {
      kind: "DatasetPartitions",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "ml.splitDataset",
      completeness: "full",
    };
    return { ok: true, outputs: { partitions }, diagnostics: result.diagnostics };
  },
};
