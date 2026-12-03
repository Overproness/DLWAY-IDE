// Trains the neural network drawn in Model Builder on the partitions a Split step produced,
// entirely in the browser: the graph is turned into TF.js code by the same generator Model Builder
// uses, and run in a worker dedicated to this step. The trained model is stored in browser storage
// (content-addressed, no project folder needed) and registered as a `modelArtifact`, with a
// `trainingRun` recording what it was trained on and how it ended.
//
// Scope: tabular or image (a manifest of images) data; classification, binary or regression targets;
// one Output node or several (one head each). Classical-ML graphs are refused with a message (see ml/trainingPlan.ts).

import { getAsset } from "@/lib/project-store";
import { commitAssetId, stepStamp, upsertStepAsset } from "../assets/commitProvenance";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { isValidModelArtifactFile, type ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { browserModelPath, registerBrowserModel } from "@/lib/ml/browserModels";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { columnOf, frameToRecords, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow } from "../assets/outputDataset";
import { checkGraphTrainable, isImageManifest, planTraining, type SavedModelGraph } from "../ml/trainingPlan";
import { gatherPagedFacts, PAGE_ROWS, PAGED_TRAIN_MAX_ROWS, readTrainingPage, type PagedHead } from "../ml/pagedRows";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { isTransientTfjsFailure, runInTfjsWorker, TfjsRunCancelled } from "../ml/tfjsRun";
import { createThrottle } from "../ml/throttle";
import { trainModelGraphAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { asSeed, freshSeed } from "@/lib/repro/seed";
import { projectBlobs } from "@/lib/repro/capsule/blobs";
import { readProjectGit } from "@/lib/repro/capsule/git";
import { captureStart, finishCapsule, parameterCount, weightsHashOf } from "@/lib/repro/capsule/capture";
import { APP_VERSION, readBrowserFacts } from "@/lib/repro/capsule/environment";
import type { CapsuleEpoch, CapsuleStart } from "@/lib/repro/capsule/schema";

export interface TrainModelGraphAdapterConfig {
  projectId: string;
  modelGraphAssetId: string;
  /** Overrides the graph's own model name. */
  modelName?: string;
}

/** The per-epoch record the generated training code reports (see tfCodeGenerator's EPOCH_METRICS_LINE). */
export interface EpochMetrics {
  epoch: number;
  totalEpochs: number;
  loss?: number;
  valLoss?: number;
  accuracy?: number;
  valAccuracy?: number;
}

function isEpochMetrics(value: unknown): value is EpochMetrics {
  const m = value as Partial<EpochMetrics> & { kind?: string };
  return !!m && m.kind === "epoch" && typeof m.epoch === "number" && typeof m.totalEpochs === "number";
}

function progressMessage(m: EpochMetrics): string {
  const parts = [`Epoch ${m.epoch}/${m.totalEpochs}`];
  if (typeof m.loss === "number") parts.push(`loss ${m.loss.toFixed(4)}`);
  if (typeof m.accuracy === "number") parts.push(`acc ${(m.accuracy * 100).toFixed(1)}%`);
  return parts.join(" · ");
}

/** The graph to train: the revision's pinned copy when a run supplies one, else the live asset's. */
function loadGraph(projectId: string, assetId: string, pinned?: Record<string, unknown>): { graph: SavedModelGraph; name: string } | null {
  const asset = getAsset(assetId, projectId);
  const graph = (pinned?.[assetId] ?? asset?.metadata?.graph) as SavedModelGraph | undefined;
  return asset && graph ? { graph, name: asset.name } : null;
}

interface TrainedRun {
  result: { artifact: ModelArtifactFile | null; lastEpoch: EpochMetrics | null };
  plan: NonNullable<Awaited<ReturnType<typeof planTraining>> & { ok: true }>["plan"];
  dataVersion: { id: string; versionNumber?: number };
  partitionCounts: { train: number; val: number; test: number };
  droppedMissingTarget: number;
  codeHash: string;
  /** For the run's capsule (M4): what was fixed when it started, and what the worker said while it ran. */
  capsule: CapsuleRecord;
}

interface CapsuleRecord {
  start: CapsuleStart | null;
  /** The design the run used, kept on the run so it can be restored after the graph is edited. */
  design: { nodes: unknown[]; connections: unknown[]; training: Record<string, unknown> };
  seed: number;
  /** Why the capsule has no data hash, when it has none. */
  dataNote?: string;
  startedAt: number;
  epochs: CapsuleEpoch[];
  runInfo: Record<string, unknown> | null;
}

/** The seed a run draws from: the graph's own, else a fresh one, recorded so the run can be repeated (as a Model Builder run's is). */
function seeded(graph: SavedModelGraph): { graph: SavedModelGraph; seed: number } {
  const seed = asSeed(graph.training?.seed) ?? freshSeed();
  return { graph: { ...graph, training: { ...graph.training, seed } }, seed };
}

const epochOf = (m: EpochMetrics): CapsuleEpoch => ({ epoch: m.epoch, ...(typeof m.loss === "number" ? { loss: m.loss } : {}), ...(typeof m.accuracy === "number" ? { accuracy: m.accuracy } : {}), ...(typeof m.valLoss === "number" ? { valLoss: m.valLoss } : {}), ...(typeof m.valAccuracy === "number" ? { valAccuracy: m.valAccuracy } : {}) });

/** What a capsule starts from. Best effort: a run is never failed because its record could not be started. */
async function startCapsule(ctx: ExecuteContext<TrainModelGraphAdapterConfig>, graph: SavedModelGraph, seed: number, code: string, settings: Record<string, unknown>, data: Parameters<typeof captureStart>[0]["data"]): Promise<CapsuleStart | null> {
  try {
    return await captureStart({ kind: "pipeline-step", filename: "pipeline-step.js", code, appVersion: APP_VERSION.version, design: { modelGraphId: ctx.config.modelGraphAssetId, nodes: graph.nodes, connections: graph.connections }, data, settings, seed });
  } catch (error) {
    ctx.onLog?.("warn", `This run's capsule could not be started: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** What the run read, hashed the way a Model Builder run's is, so the version can be checked against it and carried in a capsule file; the rows the step was given when the version cannot be read that way. */
async function dataFacts(projectId: string, datasetId: string | null, version: { id: string; versionNumber?: number }, name: string, rows: { headers: string[]; records: Record<string, unknown>[] }, features: string[], target: string, engine: EngineHandle) {
  const { currentDataRows } = await import("@/lib/repro/verify/data");
  const now = datasetId ? await currentDataRows(projectId, datasetId, version.id, engine) : null;
  const read = now?.ok ? { headers: now.headers, records: now.records } : rows;
  return { datasetId, name, versionId: version.id, versionNumber: version.versionNumber ?? null, ...read, features, target };
}

/** The finished capsule, or null (with a warning) when it cannot be made. */
async function endCapsule(ctx: ExecuteContext<TrainModelGraphAdapterConfig>, record: CapsuleRecord, runId: string, modelAssetId: string, artifact: ModelArtifactFile) {
  if (!record.start) return null;
  try {
    return await finishCapsule({
      start: record.start,
      run: { id: runId, projectId: ctx.config.projectId, startedAt: record.startedAt, finishedAt: Date.now(), status: "completed" },
      epochs: record.epochs,
      runInfo: record.runInfo,
      browser: await readBrowserFacts(),
      appVersion: APP_VERSION,
      model: { assetId: modelAssetId, path: browserModelPath(modelAssetId), weightsHash: await weightsHashOf(artifact), parameters: parameterCount(artifact.weightSpecs) },
      blobs: projectBlobs(ctx.config.projectId),
      git: await readProjectGit(),
      ...(record.dataNote ? { dataNote: record.dataNote } : {}),
    });
  } catch (error) {
    ctx.onLog?.("warn", `This run's capsule could not be kept: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** What follows a finished training run, however the rows reached the worker: check what it made, record the run, register the model. */
async function finishTraining(ctx: ExecuteContext<TrainModelGraphAdapterConfig>, run: TrainedRun): Promise<ExecuteResult> {
  const { config } = ctx;
  const { result, plan, dataVersion, partitionCounts, droppedMissingTarget, codeHash, capsule: record } = run;
  const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
  if (!result.artifact) return fail("Training finished without producing a model. The script never saved one.");
  // The generator can't always tell from the layers that a model reads pictures (Flatten and Dense say nothing): the data does.
  if (plan.images && result.artifact.modality.input !== "image") result.artifact = { ...result.artifact, modality: { ...result.artifact.modality, input: "image" } };
  if (plan.heads.length > 1 && (result.artifact.heads?.length ?? 0) !== plan.heads.length) return fail("The trained model didn't record its outputs, so it can't be scored or applied later, train it again.");

  const finalMetrics = result.lastEpoch;
  const epochsCompleted = finalMetrics?.epoch ?? plan.epochs;

  const inputAssetIds = [dataVersion.id, config.modelGraphAssetId].filter((id) => !!getAsset(id, config.projectId));
  const modelAssetId = commitAssetId("modelArtifact", ctx);
  const capsule = await endCapsule(ctx, record, commitAssetId("trainingRun", ctx), modelAssetId, result.artifact);
  const finishedAt = Date.now();
  const trainingRun = upsertStepAsset(
    {
      type: "trainingRun",
      name: `${plan.modelName}, training`,
      status: "ready",
      module: "modelBuilder",
      inputs: inputAssetIds,
      metadata: {
        engine: "tfjs",
        source: "pipeline",
        pipelineRunId: ctx.runId,
        nodeId: ctx.nodeId,
        modelGraphAssetId: config.modelGraphAssetId,
        modelName: plan.modelName,
        modelAssetId,
        datasetAssetId: ctx.inputs.data.assetId,
        dataVersionId: dataVersion.id,
        ...(dataVersion.versionNumber !== undefined ? { datasetVersionNumber: dataVersion.versionNumber } : {}),
        hyperparams: { epochs: plan.epochs, batchSize: plan.batchSize, seed: record.seed },
        seed: record.seed,
        epochsCompleted,
        totalEpochs: plan.epochs,
        history: record.epochs,
        ranAt: finishedAt,
        durationMs: finishedAt - record.startedAt,
        metrics: finalMetrics ?? undefined,
        rows: { ...partitionCounts, usedForTraining: partitionCounts.train, droppedMissingTarget },
        codeHash,
        warnings: plan.warnings,
        design: record.design,
        ...(capsule ? { capsule } : {}),
      },
    },
    config.projectId,
    { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
  );
  const registered = await registerBrowserModel(config.projectId, result.artifact, {
    assetId: modelAssetId,
    module: "modelBuilder",
    inputs: trainingRun ? [trainingRun.id] : [],
    metadata: {
      ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }),
      // A model with several outputs lists them all, as the trained file recorded them; the target and task here are the first one's.
      targetColumn: result.artifact.heads?.[0]?.targetColumn ?? plan.head.targetColumn,
      taskType: result.artifact.heads?.[0]?.taskType ?? plan.head.taskType,
      ...(plan.heads.length > 1 ? { heads: result.artifact.heads!.map((h) => ({ name: h.name, targetColumn: h.targetColumn, taskType: h.taskType })) } : {}),
      epochs: epochsCompleted,
      metrics: finalMetrics ?? undefined,
    },
  });
  if (!registered) return fail("The trained model could not be registered in the project.");
  const { asset: modelAsset, hash: modelHash } = registered;

  const model: ArtifactReference = {
    kind: "ModelArtifact",
    projectId: config.projectId,
    assetId: modelAsset.id,
    contentHash: modelHash,
    producedByOperationId: "ml.trainModelGraph",
    completeness: "full",
  };
  const outputs = plan.heads.length > 1 ? ` with ${plan.heads.length} outputs (${plan.heads.map((h) => h.name).join(", ")})` : "";
  const diagnostics = [`Trained "${plan.modelName}"${outputs} for ${epochsCompleted} epoch(s) on ${partitionCounts.train} train row(s).`, ...plan.warnings];
  return { ok: true, outputs: { model }, diagnostics };
}

/** What the paged path asks of the table. */
const PAGE_REQUEST = "page";

/** Training on a table too big to hold as rows: the worker asks for each page (dlway.pull) and the engine answers it, so only a page is ever held. */
async function trainPaged(
  ctx: ExecuteContext<TrainModelGraphAdapterConfig>,
  engine: EngineHandle,
  loadedGraph: { graph: SavedModelGraph; name: string },
  version: DatasetVersion,
): Promise<ExecuteResult> {
  const { config } = ctx;
  const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
  const total = version.stats.rowCount!;
  if (total > PAGED_TRAIN_MAX_ROWS) return fail(`The training data has ${total.toLocaleString()} rows; training on a page at a time is limited to ${PAGED_TRAIN_MAX_ROWS.toLocaleString()}.`);

  let tableSql: string;
  let columns: { name: string; type: string }[];
  try {
    tableSql = await registerDatasetVersionTable(config.projectId, version, engine, `pipe-train-${ctx.runId}-${ctx.nodeId}`);
    columns = (await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`)).rows.map((r) => ({ name: String(r[0]), type: String(r[1]) }));
  } catch (err) {
    return fail(`The training data can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const headers = columns.map((c) => c.name);
  if (!headers.includes("split")) return fail('The data has no "split" column, connect this step to a Split Dataset step.');

  const graphCheck = await checkGraphTrainable(loadedGraph.graph);
  if (!graphCheck.ok) return fail(graphCheck.message);
  for (const h of graphCheck.heads) if (!headers.includes(h.targetColumn)) return fail(`The graph's target column "${h.targetColumn}" isn't in the training data.`);
  if (isImageManifest(headers)) return fail("A table of images is trained from the picture files, not a page of numbers at a time. Only tabular data is trained on a table this big.");

  const mlSchema = ctx.inputs.data.assetId ? (await getDatasetRow(config.projectId, ctx.inputs.data.assetId))?.mlSchema : undefined;
  const dataset = { name: loadedGraph.name, headers, rows: [], records: [], mlSchema };
  const { resolveFeatureHeaders } = await import("@/components/studio/builder/tfCodeGenerator");
  const featureNames = resolveFeatureHeaders(dataset, graphCheck.heads);
  if (featureNames.length === 0) return fail("There are no feature columns left once the target and split columns are set aside.");

  const heads: PagedHead[] = graphCheck.heads.map((h) => ({ name: h.name, targetColumn: h.targetColumn, taskType: h.taskType }));
  ctx.onProgress?.(0, "Reading the table's classes and partitions…");
  const gathered = await gatherPagedFacts({ engine, tableSql, heads, featureNames });
  if (!gathered.ok) return fail(gathered.message);
  const { facts } = gathered;
  if (facts.counts.train === 0) return fail('The "split" column has no "train" rows to train on.');
  const droppedMissingTarget = facts.totalRows - facts.usableRows;
  if (droppedMissingTarget > 0) ctx.onLog?.("warn", `${droppedMissingTarget.toLocaleString()} row(s) have no value for ${heads.length > 1 ? "one of the targets" : `"${heads[0].targetColumn}"`} and were left out.`);

  const withSeed = seeded(loadedGraph.graph);
  const planned = await planTraining({
    graph: withSeed.graph,
    dataset,
    modelName: config.modelName,
    projectId: config.projectId,
    paged: { labelValues: facts.labelValues, pageRows: PAGE_ROWS, trainRows: facts.counts.train, valRows: facts.counts.val, testRows: facts.counts.test },
  });
  if (!planned.ok) return fail(planned.message);
  const { plan } = planned;
  const warnings = [...facts.warnings, ...plan.warnings];
  for (const warning of warnings) ctx.onLog?.("warn", warning);

  const codeHash = await hashBlob(new Blob([plan.code], { type: "text/javascript" }));
  const settings = { ...withSeed.graph.training, epochs: plan.epochs, batchSize: plan.batchSize };
  // The rows of a table this big are never all held at once, so the capsule says it does not know the data's hash.
  const record: CapsuleRecord = {
    start: await startCapsule(ctx, loadedGraph.graph, withSeed.seed, plan.code, settings, null),
    design: { nodes: loadedGraph.graph.nodes, connections: loadedGraph.graph.connections, training: { ...settings, modelName: plan.modelName } },
    seed: withSeed.seed,
    dataNote: "the table was read a page at a time, so its rows were never hashed together; the run's record names the version it read",
    startedAt: Date.now(),
    epochs: [],
    runInfo: null,
  };
  ctx.onProgress?.(0, "Starting the TF.js worker…");
  const result: { artifact: ModelArtifactFile | null; lastEpoch: EpochMetrics | null } = { artifact: null, lastEpoch: null };
  const progressGate = createThrottle(250);
  const logGate = createThrottle(1000);
  try {
    await runInTfjsWorker({
      code: plan.code,
      captureModelArtifacts: true,
      signal: ctx.cancellationSignal,
      workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
      label: operationLabel("ml.trainModelGraph"),
      onWaiting: (message) => ctx.onProgress?.(null, message),
      onPull: async (request) => {
        const ask = request as { kind?: string; split?: string; offset?: number; limit?: number };
        if (ask.kind !== PAGE_REQUEST || typeof ask.split !== "string") throw new Error("The training script asked for something this step does not provide.");
        const page = await readTrainingPage({ engine, tableSql, heads, labelValues: facts.labelValues, featureNames, split: ask.split, offset: Number(ask.offset ?? 0), limit: Math.min(Number(ask.limit ?? PAGE_ROWS), PAGE_ROWS) });
        return { value: page, transfer: [page.features.buffer, ...page.targets.map((t) => t.buffer)] };
      },
      onRunInfo: (info) => {
        record.runInfo = info;
      },
      onMetrics: (metrics) => {
        if (!isEpochMetrics(metrics)) return;
        result.lastEpoch = metrics;
        record.epochs.push(epochOf(metrics));
        if (progressGate(metrics.epoch === metrics.totalEpochs)) ctx.onProgress?.(metrics.epoch / metrics.totalEpochs, progressMessage(metrics));
      },
      onOutput: (text, level) => {
        if (level === "error" || level === "warn") ctx.onLog?.(level, text);
        else if (logGate()) ctx.onLog?.("info", text);
      },
      onModelArtifact: (captured) => {
        if (isValidModelArtifactFile(captured.artifact)) result.artifact = captured.artifact;
      },
    });
  } catch (err) {
    if (err instanceof TfjsRunCancelled) return fail("Cancelled.");
    return fail(`Training failed: ${err instanceof Error ? err.message : String(err)}`, isTransientTfjsFailure(err));
  }
  const done = await finishTraining(ctx, { result, plan: { ...plan, warnings }, dataVersion: version, partitionCounts: { train: facts.counts.train, val: facts.counts.val, test: facts.counts.test }, droppedMissingTarget, codeHash, capsule: record });
  if (done.ok) done.diagnostics.push(`The table is too big to hold as rows, so it was trained a page of ${PAGE_ROWS.toLocaleString()} rows at a time (the rows of a page are shuffled each epoch, and the pages in a different order).`);
  return done;
}

export const trainModelGraphAdapter: OperationAdapter<TrainModelGraphAdapterConfig> = {
  operationId: "ml.trainModelGraph",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "DatasetPartitions", required: true }],
  outputPorts: [{ name: "model", kind: "ModelArtifact", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: true,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: TrainModelGraphAdapterConfig): Promise<ValidateResult> {
    const parsed = trainModelGraphAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const loaded = loadGraph(config.projectId, config.modelGraphAssetId);
    if (!loaded) {
      return { ok: false, issues: [{ severity: "error", message: `Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.` }] };
    }
    const trainable = await checkGraphTrainable(loaded.graph);
    if (!trainable.ok) return { ok: false, issues: [{ severity: "error", message: `"${loaded.name}": ${trainable.message}` }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<TrainModelGraphAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("trainModelGraphAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const loadedGraph = loadGraph(config.projectId, config.modelGraphAssetId, ctx.pinnedAssets);
    if (!loadedGraph) return fail(`Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.`);

    // A table past the in-memory limit stays in the engine and is read a page at a time.
    const dataRef = ctx.inputs.data;
    const dataResolved = dataRef?.assetId && dataRef.versionId ? await resolveDatasetVersion(config.projectId, dataRef.assetId, { policy: "pinned", versionId: dataRef.versionId }) : null;
    if (dataResolved?.ok && (dataResolved.version.stats.rowCount ?? 0) > ML_MAX_ROWS) return trainPaged(ctx, engine, loadedGraph, dataResolved.version);

    const loadedData = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-train-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loadedData.ok) return fail(loadedData.message);
    const { df, version: dataVersion } = loadedData;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The training data has ${df.rowCount.toLocaleString()} rows; training in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    const partitionCounts = { train: 0, val: 0, test: 0 };
    for (const value of splitColumn.values) {
      if (value === "train" || value === "val" || value === "test") partitionCounts[value]++;
    }
    if (partitionCounts.train === 0) return fail('The "split" column has no "train" rows to train on.');

    // The target column the graph names; rows without a target can't be trained on or scored.
    const graphCheck = await checkGraphTrainable(loadedGraph.graph);
    if (!graphCheck.ok) return fail(graphCheck.message);
    const targetColumns = [];
    for (const h of graphCheck.heads) {
      const column = columnOf(df, h.targetColumn);
      if (!column) return fail(`The graph's target column "${h.targetColumn}" isn't in the training data.`);
      targetColumns.push(column);
    }
    // A row is trained on only when every output has a target for it.
    const keep: number[] = [];
    for (let i = 0; i < df.rowCount; i++) if (targetColumns.every((c) => !isMissing(c.values[i]))) keep.push(i);
    const droppedMissingTarget = df.rowCount - keep.length;
    if (droppedMissingTarget > 0) ctx.onLog?.("warn", `${droppedMissingTarget} row(s) have no value for ${targetColumns.length > 1 ? "one of the targets" : `"${targetColumns[0].name}"`} and were left out.`);

    const dataRow = ctx.inputs.data.assetId ? await getDatasetRow(config.projectId, ctx.inputs.data.assetId) : undefined;
    const mlSchema = dataRow?.mlSchema;
    const headers = df.columns.map((c) => c.name);
    const records = frameToRecords(df, keep) as Record<string, string | number>[];

    const withSeed = seeded(loadedGraph.graph);
    const planned = await planTraining({
      graph: withSeed.graph,
      dataset: { name: loadedGraph.name, headers, rows: [], records, mlSchema },
      modelName: config.modelName,
      projectId: config.projectId,
    });
    if (!planned.ok) return fail(planned.message);
    const { plan } = planned;
    for (const warning of plan.warnings) ctx.onLog?.("warn", warning);

    const codeHash = await hashBlob(new Blob([plan.code], { type: "text/javascript" }));
    const settings = { ...withSeed.graph.training, epochs: plan.epochs, batchSize: plan.batchSize };
    const facts = await dataFacts(config.projectId, ctx.inputs.data.assetId ?? null, dataVersion, dataRow?.name ?? "data", { headers, records }, plan.featureNames, plan.head.targetColumn, engine);
    const record: CapsuleRecord = {
      start: await startCapsule(ctx, loadedGraph.graph, withSeed.seed, plan.code, settings, facts),
      design: { nodes: loadedGraph.graph.nodes, connections: loadedGraph.graph.connections, training: { ...settings, modelName: plan.modelName } },
      seed: withSeed.seed,
      startedAt: Date.now(),
      epochs: [],
      runInfo: null,
    };
    ctx.onProgress?.(0, "Starting the TF.js worker…");

    // Filled in by the worker's callbacks; a holder object because TypeScript can't see those
    // assignments and would narrow plain `let`s to null.
    const result: { artifact: ModelArtifactFile | null; lastEpoch: EpochMetrics | null } = { artifact: null, lastEpoch: null };
    const progressGate = createThrottle(250);
    const logGate = createThrottle(1000);
    try {
      await runInTfjsWorker({
        code: plan.code,
        payload: { hubData: records, dataHeaders: headers },
        captureModelArtifacts: true,
        signal: ctx.cancellationSignal,
        workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
        label: operationLabel("ml.trainModelGraph"),
        onWaiting: (message) => ctx.onProgress?.(null, message),
        // Said in more than one message (at the start, once seeded, and the held-out answers at the end): kept together.
        onRunInfo: (info) => {
          record.runInfo = { ...record.runInfo, ...info };
        },
        onMetrics: (metrics) => {
          if (!isEpochMetrics(metrics)) return;
          result.lastEpoch = metrics;
          record.epochs.push(epochOf(metrics));
          if (progressGate(metrics.epoch === metrics.totalEpochs)) ctx.onProgress?.(metrics.epoch / metrics.totalEpochs, progressMessage(metrics));
        },
        // Warnings and errors always reach the job log; the per-epoch lines only once a second.
        onOutput: (text, level) => {
          if (level === "error" || level === "warn") ctx.onLog?.(level, text);
          else if (logGate()) ctx.onLog?.("info", text);
        },
        onModelArtifact: (captured) => {
          if (isValidModelArtifactFile(captured.artifact)) result.artifact = captured.artifact;
        },
      });
    } catch (err) {
      if (err instanceof TfjsRunCancelled) return fail("Cancelled.");
      return fail(`Training failed: ${err instanceof Error ? err.message : String(err)}`, isTransientTfjsFailure(err));
    }
    return finishTraining(ctx, { result, plan, dataVersion, partitionCounts, droppedMissingTarget, codeHash, capsule: record });
  },
};
