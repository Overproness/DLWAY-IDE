// Trains one of Model Builder's classical-ML nodes (linear / logistic regression, decision tree, random forest,
// AdaBoost, k-nearest neighbours, naive Bayes, SVM) on the partitions a Split step produced and reports how it did
// on held-out rows — as the same metrics an Evaluate step makes, so a quality gate, a branch or a run comparison
// can use them. The script hands back its fitted model as data, which this step saves and registers as a model (see
// lib/ml/classical/): the "model" output feeds an Evaluate step, which can score it on train, validation and test
// like any other model. Runs are seeded, so the same seed on the same rows trains the same model. Clustering and
// density estimation have no target to score and are refused.
//
// The graph is turned into a script by the same generator Model Builder uses and run in a worker dedicated to this
// step; the script reports its results as a structured payload, which is converted here — never scraped from text.

import { getAsset } from "@/lib/project-store";
import { commitAssetId, stepStamp, upsertStepAsset } from "../assets/commitProvenance";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { nonFeatureColumnNames } from "@/lib/dataHub/schema/mlSchema";
import { classificationMetricsFromConfusion, regressionMetrics, type ClassificationMetrics, type RegressionMetrics } from "@/lib/ml/metrics";
import { buildClassicalModelFile } from "@/lib/ml/classical/file";
import { registerClassicalModel } from "@/lib/ml/classical/register";
import { classicalRunMetrics } from "@/lib/ml/classical/runMetrics";
import { scoreClassicalRecords } from "@/lib/ml/classical/score";
import { scoreSummary, type ScoreSummary } from "@/lib/ml/scoreMetrics";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { columnOf, frameToRecords, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow } from "../assets/outputDataset";
import { checkNumericFeatures, type SavedModelGraph } from "../ml/trainingPlan";
import { isTransientTfjsFailure, runInTfjsWorker, TfjsRunCancelled } from "../ml/tfjsRun";
import { createThrottle } from "../ml/throttle";
import { trainClassicalAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

/** The seed a classical script uses when the step names none. Kept in step with DEFAULT_CLASSICAL_SEED in the code generator, which this module
 *  imports only lazily. */
const DEFAULT_SEED = 42;

export interface TrainClassicalAdapterConfig {
  projectId: string;
  modelGraphAssetId: string;
  /** The partition it is scored on. */
  evaluateOn: "test" | "val";
  /** Seeds the algorithm's randomness; the same seed on the same rows trains the same model. */
  seed?: number;
}

/** Algorithms with no target column to score against. */
const UNSUPERVISED = new Set(["kmeans", "density_estimation"]);

/** The capsule of a classical step: the script, the rows, the fitted model's hash and its figures. Null (with a warning) when it cannot be made. */
async function classicalCapsule(
  ctx: ExecuteContext<TrainClassicalAdapterConfig>,
  run: { runAssetId: string; code: string; graph: { nodes: unknown[]; connections: unknown[] }; versionId: string; versionNumber?: number; headers: string[]; records: Record<string, unknown>[]; features: string[]; target: string; weightsHash: string | null; modelAssetId: string | null; metrics: Record<string, unknown>; startedAt: number },
) {
  try {
    const { captureStart, finishCapsule } = await import("@/lib/repro/capsule/capture");
    const { APP_VERSION, readBrowserFacts } = await import("@/lib/repro/capsule/environment");
    const { projectBlobs } = await import("@/lib/repro/capsule/blobs");
    const { readProjectGit } = await import("@/lib/repro/capsule/git");
    const row = ctx.inputs.data.assetId ? await getDatasetRow(ctx.config.projectId, ctx.inputs.data.assetId) : undefined;
    const seed = ctx.config.seed ?? DEFAULT_SEED;
    const start = await captureStart({ kind: "pipeline-step", filename: "pipeline-classical.js", code: run.code, appVersion: APP_VERSION.version, design: { modelGraphId: ctx.config.modelGraphAssetId, nodes: run.graph.nodes, connections: run.graph.connections }, data: { datasetId: ctx.inputs.data.assetId ?? null, name: row?.name ?? "data", versionId: run.versionId, versionNumber: run.versionNumber ?? null, headers: run.headers, records: run.records, features: run.features, target: run.target }, settings: { seed, evaluateOn: ctx.config.evaluateOn }, seed });
    const stored = run.weightsHash?.replace(/^sha256-/, "sha256:") ?? null;
    return await finishCapsule({
      start,
      run: { id: run.runAssetId, projectId: ctx.config.projectId, startedAt: run.startedAt, finishedAt: Date.now(), status: "completed" },
      epochs: [],
      runInfo: null,
      browser: await readBrowserFacts().catch(() => null),
      appVersion: APP_VERSION,
      model: run.modelAssetId ? { assetId: run.modelAssetId, path: null, weightsHash: stored && /^sha256:[0-9a-f]{64}$/.test(stored) ? stored : null, parameters: null } : null,
      blobs: projectBlobs(ctx.config.projectId),
      git: await readProjectGit(),
      metrics: Object.fromEntries(Object.entries(run.metrics).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]))),
    });
  } catch (error) {
    ctx.onLog?.("warn", `This run's capsule could not be kept: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const PREAMBLE = ["const hubData = dlway.payload.hubData;", "const dataHeaders = dlway.payload.dataHeaders;", ""].join("\n");

// ── Reading the graph ───────────────────────────────────────────────────────────────────────────────

interface LoadedGraph {
  graph: SavedModelGraph;
  name: string;
}

function loadGraph(projectId: string, assetId: string, pinned?: Record<string, unknown>): LoadedGraph | null {
  const asset = getAsset(assetId, projectId);
  const graph = (pinned?.[assetId] ?? asset?.metadata?.graph) as SavedModelGraph | undefined;
  return asset && graph ? { graph, name: asset.name } : null;
}

export type ClassicalGraphCheck = { ok: true; algorithm: string } | { ok: false; message: string };

/** Whether the saved graph holds a classical algorithm this step can score. */
export async function checkClassicalGraph(graph: SavedModelGraph | undefined): Promise<ClassicalGraphCheck> {
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) return { ok: false, message: "The model graph is empty, build it in Model Builder and save it." };
  const { CLASSICAL_ALGORITHM_TYPES } = await import("@/components/studio/builder/classicalCodeGenerator");
  const nodes = graph.nodes.filter((n) => CLASSICAL_ALGORITHM_TYPES.has(n.type));
  if (nodes.length === 0) return { ok: false, message: "This graph has no classical-ML node, a neural-network graph is trained by a Train Model step." };
  if (nodes.length > 1) return { ok: false, message: `The graph has ${nodes.length} classical-ML nodes; only one can be trained at a time.` };
  if (UNSUPERVISED.has(nodes[0].type)) return { ok: false, message: `"${nodes[0].type}" has no target column to score, so it produces no metrics a pipeline can use.` };
  return { ok: true, algorithm: nodes[0].type };
}

/** The target column the graph names — an Output node's, else the Schema Editor's saved "target" role. A classical script
 *  would otherwise fall back to the LAST column, which after a split is the split column itself. */
export function classicalTargetColumn(graph: SavedModelGraph, mlSchema: { roles: { name: string; role: string }[] } | undefined): string | undefined {
  const fromOutput = graph.nodes
    .filter((n) => n.type === "output")
    .map((n) => String(n.config?.targetColumn ?? "").trim())
    .find((c) => c.length > 0);
  return fromOutput ?? mlSchema?.roles.find((r) => r.role === "target")?.name;
}

// ── Reading the result ──────────────────────────────────────────────────────────────────────────────

export type ClassicalResult =
  | { ok: true; metrics: ClassificationMetrics | RegressionMetrics; algorithm: string; details: Record<string, unknown> }
  | { ok: false; message: string };

const numbers = (value: unknown): number[] | null => (Array.isArray(value) && value.length > 0 && value.every((n) => Number.isFinite(Number(n))) ? value.map(Number) : null);

/** Turns the payload a classical script reports into standard metrics. Regression scripts send their actual and predicted
 *  values; classification scripts send their confusion matrix (a 2×2 as counts for the binary case). */
export function metricsFromClassicalPayload(payload: unknown): ClassicalResult {
  const p = payload as { kind?: unknown; algorithm?: unknown; classes?: unknown; confusionMatrix?: unknown; actual?: unknown; predicted?: unknown; featureImportance?: unknown; coefficients?: unknown; intercept?: unknown; featureHeaders?: unknown } | null;
  if (!p || typeof p !== "object") return { ok: false, message: "The script reported no results." };
  const algorithm = typeof p.algorithm === "string" ? p.algorithm : "classical";
  const details: Record<string, unknown> = { algorithm };
  if (Array.isArray(p.featureHeaders)) details.featureHeaders = p.featureHeaders;
  if (Array.isArray(p.featureImportance)) details.featureImportance = p.featureImportance;
  if (Array.isArray(p.coefficients)) details.coefficients = p.coefficients;
  if (typeof p.intercept === "number") details.intercept = p.intercept;

  if (p.kind === "regression") {
    const actual = numbers(p.actual);
    const predicted = numbers(p.predicted);
    if (!actual || !predicted || actual.length !== predicted.length) return { ok: false, message: "The regression script didn't report the actual and predicted values of its test rows." };
    return { ok: true, metrics: regressionMetrics(actual, predicted), algorithm, details };
  }

  if (p.kind === "classification") {
    const classes = Array.isArray(p.classes) ? p.classes.map(String) : null;
    if (!classes || classes.length < 2) return { ok: false, message: "The classification script didn't report its classes." };
    const cm = p.confusionMatrix as unknown;
    let matrix: number[][] | null = null;
    if (Array.isArray(cm)) {
      matrix = cm.map((row) => (Array.isArray(row) ? row.map(Number) : []));
    } else if (cm && typeof cm === "object") {
      const { tp, tn, fp, fn } = cm as Record<string, unknown>;
      if ([tp, tn, fp, fn].every((n) => Number.isFinite(Number(n))) && classes.length === 2) matrix = [[Number(tn), Number(fp)], [Number(fn), Number(tp)]];
    }
    if (!matrix) return { ok: false, message: "The classification script didn't report a confusion matrix." };
    try {
      return { ok: true, metrics: classificationMetricsFromConfusion(matrix, classes), algorithm, details: { ...details, classes } };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  return { ok: false, message: `The script reported "${String(p.kind)}" results, which this step can't score.` };
}

// ── The step ────────────────────────────────────────────────────────────────────────────────────────

export const trainClassicalAdapter: OperationAdapter<TrainClassicalAdapterConfig> = {
  operationId: "ml.trainClassical",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "DatasetPartitions", required: true }],
  outputPorts: [
    { name: "metrics", kind: "MetricSet", required: true },
    { name: "model", kind: "ModelArtifact", required: false },
  ],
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

  async validate(config: TrainClassicalAdapterConfig): Promise<ValidateResult> {
    const parsed = trainClassicalAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const loaded = loadGraph(config.projectId, config.modelGraphAssetId);
    if (!loaded) return { ok: false, issues: [{ severity: "error", message: `Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.` }] };
    const checked = await checkClassicalGraph(loaded.graph);
    if (!checked.ok) return { ok: false, issues: [{ severity: "error", message: `"${loaded.name}": ${checked.message}` }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<TrainClassicalAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("trainClassicalAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const loadedGraph = loadGraph(config.projectId, config.modelGraphAssetId, ctx.pinnedAssets);
    if (!loadedGraph) return fail(`Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.`);
    const checked = await checkClassicalGraph(loadedGraph.graph);
    if (!checked.ok) return fail(checked.message);

    const loadedData = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-classical-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loadedData.ok) return fail(loadedData.message);
    const { df, version: dataVersion } = loadedData;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; training in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    const counts: Record<string, number> = { train: 0, val: 0, test: 0 };
    for (const value of splitColumn.values) if (typeof value === "string" && value in counts) counts[value]++;
    if (counts.train === 0) return fail('The "split" column has no "train" rows to train on.');
    if (counts[config.evaluateOn] === 0) return fail(`The "split" column has no "${config.evaluateOn}" rows to score on, change the partition, or give the Split step a ${config.evaluateOn} share.`);

    const mlSchema = ctx.inputs.data.assetId ? (await getDatasetRow(config.projectId, ctx.inputs.data.assetId))?.mlSchema : undefined;
    const targetName = classicalTargetColumn(loadedGraph.graph, mlSchema);
    if (!targetName) return fail("Say what to predict: set the target column on an Output node in Model Builder, or mark it as the target in the Schema Editor. Without one the script would train on the last column, which is the split column here.");
    const targetColumn = columnOf(df, targetName);
    if (!targetColumn) return fail(`The target column "${targetName}" isn't in the data.`);

    // Train rows fit the model; only the chosen partition scores it — the script evaluates on every row that isn't "train".
    const keep: number[] = [];
    let droppedMissingTarget = 0;
    for (let i = 0; i < df.rowCount; i++) {
      const partition = splitColumn.values[i];
      if (partition !== "train" && partition !== config.evaluateOn) continue;
      if (isMissing(targetColumn.values[i])) {
        droppedMissingTarget++;
        continue;
      }
      keep.push(i);
    }
    if (droppedMissingTarget > 0) ctx.onLog?.("warn", `${droppedMissingTarget} row(s) have no "${targetName}" value and were left out.`);

    const headers = df.columns.map((c) => c.name);
    const records = frameToRecords(df, keep) as Record<string, string | number>[];
    const excluded = new Set(nonFeatureColumnNames(mlSchema));
    const featureNames = headers.filter((h) => h !== targetName && h !== "split" && !excluded.has(h));
    if (featureNames.length === 0) return fail("There are no feature columns left once the target and split columns are set aside.");
    const numeric = checkNumericFeatures(records, featureNames);
    if (!numeric.ok) return fail(numeric.message);
    for (const warning of numeric.warnings) ctx.onLog?.("warn", warning);

    const { generateClassicalCode } = await import("@/components/studio/builder/classicalCodeGenerator");
    const script = generateClassicalCode(loadedGraph.graph.nodes, { name: loadedGraph.name, headers, rows: [], records, mlSchema, targetColumn: targetName }, { seed: config.seed });
    // When it can't build a script the generator returns a one-line comment saying why; a real one always reports its results.
    if (!script.includes("dlway.reportMetrics")) return fail(script.split("\n")[0].replace(/^\/\/\s*/, "") || "No training script could be made from this graph.");
    const code = PREAMBLE + script;
    const codeHash = await hashBlob(new Blob([code], { type: "text/javascript" }));
    ctx.onProgress?.(0, "Starting the TF.js worker…");

    const startedAt = Date.now();
    const holder: { payload: unknown } = { payload: null };
    const logGate = createThrottle(1000);
    try {
      await runInTfjsWorker({
        code,
        payload: { hubData: records, dataHeaders: headers },
        signal: ctx.cancellationSignal,
        workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
        label: operationLabel("ml.trainClassical"),
        onWaiting: (message) => ctx.onProgress?.(null, message),
        onMetrics: (payload) => {
          const kind = (payload as { kind?: unknown } | null)?.kind;
          if (kind === "classification" || kind === "regression") holder.payload = payload;
        },
        onOutput: (text, level) => {
          if (level === "error" || level === "warn") ctx.onLog?.(level, text);
          else if (logGate()) ctx.onLog?.("info", text);
        },
      });
    } catch (err) {
      if (err instanceof TfjsRunCancelled) return fail("Cancelled.");
      return fail(`Training failed: ${err instanceof Error ? err.message : String(err)}`, isTransientTfjsFailure(err));
    }

    if (holder.payload === null) return fail("The script finished without reporting any results.");
    const scored = metricsFromClassicalPayload(holder.payload);
    if (!scored.ok) return fail(scored.message);
    const { metrics, algorithm, details } = scored;
    const trainRows = keep.filter((i) => splitColumn.values[i] === "train").length;

    const inputAssetIds = [dataVersion.id, config.modelGraphAssetId].filter((id) => !!getAsset(id, config.projectId));

    // ── The model itself: the script hands back what it fitted; save it and register it so other steps can score it ──
    let modelRef: ArtifactReference | undefined;
    let modelAssetId: string | undefined;
    let scores: ScoreSummary | undefined;
    const built = buildClassicalModelFile(holder.payload, { name: loadedGraph.name, targetColumn: targetName, trainRows });
    if (!built.ok) {
      ctx.onLog?.("warn", `The metrics were recorded, but no model was saved: ${built.message}`);
    } else {
      if (built.note) ctx.onLog?.("info", built.note);
      const registered = await registerClassicalModel(config.projectId, built.file, {
        assetId: commitAssetId("modelArtifact", ctx),
        inputs: inputAssetIds,
        metadata: { ...stepStamp({ runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }), modelGraphAssetId: config.modelGraphAssetId, dataVersionId: dataVersion.id, codeHash },
      });
      if (!registered) {
        ctx.onLog?.("warn", "The metrics were recorded, but the model could not be registered in the project.");
      } else {
        modelAssetId = registered.asset.id;
        modelRef = { kind: "ModelArtifact", projectId: config.projectId, assetId: registered.asset.id, contentHash: registered.hash, producedByOperationId: "ml.trainClassical", completeness: "full" };
        // Score the evaluation rows with the saved model, for the metrics that need a score per row (ROC-AUC, PR-AUC, log loss, curves).
        if (built.file.task === "classification" && built.file.classes) {
          const evalRecords = records.filter((_, k) => splitColumn.values[keep[k]] === config.evaluateOn && built.file.classes!.includes(String(targetColumn.values[keep[k]])));
          const result = scoreClassicalRecords(built.file, evalRecords);
          if (result.task === "classification" && evalRecords.length > 0) {
            scores = scoreSummary(result.probabilities, evalRecords.map((r) => built.file.classes!.indexOf(String(r[targetName]))), built.file.classes);
          }
        }
      }
    }

    // What the step read and fitted, kept as its capsule (M4). Best effort: a run is never failed because its record could not be kept.
    const capsule = await classicalCapsule(ctx, { runAssetId: commitAssetId("trainingRun", ctx), code, graph: loadedGraph.graph, versionId: dataVersion.id, versionNumber: dataVersion.versionNumber, headers, records, features: featureNames, target: targetName, weightsHash: modelRef?.contentHash ?? null, modelAssetId: modelAssetId ?? null, metrics: classicalRunMetrics([{ partition: config.evaluateOn, metrics }]) as Record<string, unknown>, startedAt });

    // The step's run, for Experiments (and the Builder's Runs tab), as a network's training step leaves one.
    upsertStepAsset(
      {
        type: "trainingRun",
        name: `${loadedGraph.name}, training`,
        status: "ready",
        module: "modelBuilder",
        inputs: inputAssetIds,
        metadata: {
          source: "pipeline",
          engine: "classical",
          kind: "train",
          algorithm,
          modelName: loadedGraph.name,
          modelGraphAssetId: config.modelGraphAssetId,
          ...(modelAssetId ? { modelAssetId } : {}),
          dataVersionId: dataVersion.id,
          seed: config.seed ?? DEFAULT_SEED,
          metrics: classicalRunMetrics([{ partition: config.evaluateOn, metrics }]),
          history: [],
          epochsCompleted: 0,
          codeHash,
          ...(capsule ? { capsule } : {}),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );

    const evaluation = upsertStepAsset(
      {
        type: "evaluationRun",
        name: `${loadedGraph.name}: ${config.evaluateOn} evaluation`,
        status: "ready",
        module: "modelBuilder",
        inputs: inputAssetIds,
        metadata: {
          source: "pipeline",
          engine: "tfjs",
          classical: true,
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          partition: config.evaluateOn,
          taskType: metrics.kind,
          targetColumn: targetName,
          modelGraphAssetId: config.modelGraphAssetId,
          ...(modelAssetId ? { modelAssetId } : {}),
          dataVersionId: dataVersion.id,
          algorithm,
          seed: config.seed ?? DEFAULT_SEED,
          rows: { trainedOn: trainRows, scored: metrics.total, excludedMissingTarget: droppedMissingTarget },
          codeHash,
          details,
          metrics,
          ...(scores ? { scores } : {}),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    if (!evaluation) return fail("The results could not be registered in the project.");

    const output: ArtifactReference = { kind: "MetricSet", projectId: config.projectId, assetId: evaluation.id, producedByOperationId: "ml.trainClassical", completeness: "full" };
    const auc = scores?.rocAuc.value;
    const headline = metrics.kind === "classification" ? `accuracy ${((metrics.accuracy ?? 0) * 100).toFixed(1)}%${auc != null ? `, ROC-AUC ${auc.toFixed(3)}` : ""}` : `RMSE ${metrics.rmse?.toFixed(4)}`;
    return {
      ok: true,
      outputs: { metrics: output, ...(modelRef ? { model: modelRef } : {}) },
      diagnostics: [`Trained ${algorithm} on ${trainRows} train row(s); scored ${metrics.total} ${config.evaluateOn} row(s): ${headline}.${modelRef ? " The model is saved." : ""}`, ...numeric.warnings],
    };
  },
};
