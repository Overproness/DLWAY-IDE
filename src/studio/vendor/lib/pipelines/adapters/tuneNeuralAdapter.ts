// "Tune neural network": a hyperparameter search over a neural-network graph from Model Builder, run unattended. It tries settings (the optimizer's learning rate,
// the batch size, the epochs, each hidden layer's units, each Dropout's rate), trains the graph with each in the TF.js worker on the train rows, and scores each by the
// validation loss or accuracy after its last epoch. The test rows are never given to the worker. A trial that is clearly behind the others is stopped early, and its
// time goes to a new one. The step hands on the study: every trial, the best settings, and the score of the network as it is now. It does not change the graph: apply
// the best settings in Model Builder's Tune tab.
//
// It runs the same search the Tune tab runs (lib/ml/tune/neural.ts).

import { getAsset } from "@/lib/project-store";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { metricInfo, type TuneMetric } from "@/lib/ml/tune/metrics";
import type { StudyRecord } from "@/lib/ml/tune/record";
import { formatParam } from "@/lib/ml/tune/space";
import { columnOf, frameToRecords, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { upsertStepAsset } from "../assets/commitProvenance";
import { getDatasetRow } from "../assets/outputDataset";
import { checkGraphTrainable, type SavedModelGraph } from "../ml/trainingPlan";
import { tuneNeuralAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface TuneNeuralAdapterConfig {
  projectId: string;
  modelGraphAssetId: string;
  /** Random and Bayesian (TPE) are built in; Optuna needs Python and is only offered in Model Builder's Tune tab. */
  method: "random" | "tpe";
  /** The score to improve: the validation loss (any target) or the validation accuracy (classes). The validation loss when absent. */
  metric?: Extract<TuneMetric, "val_loss" | "val_accuracy">;
  trials: number;
  /** Stop starting trials after this many minutes. */
  timeLimitMinutes?: number;
  /** Stop a trial that is clearly behind: below the median of the earlier trials at the same epoch, or successive halving. The median rule when absent. */
  stopPoorTrials?: "off" | "median" | "halving";
  seed: number;
}

export { DEFAULT_TUNE_NEURAL_CONFIG } from "../ml/tuneDefaults";

function loadGraph(projectId: string, assetId: string, pinned?: Record<string, unknown>): { graph: SavedModelGraph; name: string } | null {
  const asset = getAsset(assetId, projectId);
  const graph = (pinned?.[assetId] ?? asset?.metadata?.graph) as SavedModelGraph | undefined;
  return asset && graph ? { graph, name: asset.name } : null;
}

export const tuneNeuralAdapter: OperationAdapter<TuneNeuralAdapterConfig> = {
  operationId: "ml.tuneNeural",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "DatasetPartitions", required: true }],
  outputPorts: [{ name: "study", kind: "MetricSet", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: TuneNeuralAdapterConfig): Promise<ValidateResult> {
    const parsed = tuneNeuralAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const loaded = loadGraph(config.projectId, config.modelGraphAssetId);
    if (!loaded) return { ok: false, issues: [{ severity: "error", message: `Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.` }] };
    const { checkNeuralTune } = await import("@/lib/ml/tune/neural");
    const checked = await checkNeuralTune(neuralGraphOf(loaded.graph));
    if (!checked.ok) return { ok: false, issues: [{ severity: "error", message: `"${loaded.name}": ${checked.message}` }] };
    if (config.metric === "val_accuracy") {
      const trainable = await checkGraphTrainable(loaded.graph);
      if (trainable.ok && trainable.head.taskType === "regression") {
        return { ok: false, issues: [{ severity: "error", message: `"${loaded.name}" predicts a number, which has no accuracy: choose the validation loss.` }] };
      }
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<TuneNeuralAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("tuneNeuralAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const loadedGraph = loadGraph(config.projectId, config.modelGraphAssetId, ctx.pinnedAssets);
    if (!loadedGraph) return fail(`Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.`);
    // The search code (and the generators it needs) is loaded only when a search runs: this module is registered at start-up.
    const { checkNeuralTune, runNeuralTune } = await import("@/lib/ml/tune/neural");
    const graph = neuralGraphOf(loadedGraph.graph);
    const checked = await checkNeuralTune(graph);
    if (!checked.ok) return fail(checked.message);
    const trainable = await checkGraphTrainable(loadedGraph.graph);
    if (!trainable.ok) return fail(trainable.message);
    const head = trainable.head;
    const regression = head.taskType === "regression";
    const metric = config.metric ?? "val_loss";
    if (metricInfo(metric).engine !== "neural") return fail(`"${metricInfo(metric).label}" is a score for a classical model. Choose the validation loss or accuracy.`);
    if (regression && metric === "val_accuracy") return fail("The graph predicts a number, which has no accuracy: choose the validation loss.");

    const loadedData = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-tuneNN-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loadedData.ok) return fail(loadedData.message);
    const { df, version: dataVersion } = loadedData;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; tuning in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);
    const splitColumn = columnOf(df, "split");
    if (!splitColumn) return fail('The data has no "split" column, connect this step to a Split Dataset step.');
    if (!splitColumn.values.some((v) => v === "train")) return fail('The "split" column has no "train" rows to train on.');
    if (!splitColumn.values.some((v) => v === "val")) return fail('The "split" column has no "val" rows, so a trial has no validation rows to be scored on. Give the split a validation share.');

    // A row is searched on only when every output has a target for it, as when the network is trained.
    const targetColumns = [];
    for (const h of trainable.heads) {
      const column = columnOf(df, h.targetColumn);
      if (!column) return fail(`The graph's target column "${h.targetColumn}" isn't in the data.`);
      targetColumns.push(column);
    }
    const keep: number[] = [];
    for (let i = 0; i < df.rowCount; i++) if (targetColumns.every((c) => !isMissing(c.values[i]))) keep.push(i);
    if (keep.length < df.rowCount) ctx.onLog?.("warn", `${df.rowCount - keep.length} row(s) have no target value and were left out.`);
    const headers = df.columns.map((c) => c.name);
    const records = frameToRecords(df, keep) as Record<string, string | number>[];
    const mlSchema = ctx.inputs.data.assetId ? (await getDatasetRow(config.projectId, ctx.inputs.data.assetId))?.mlSchema : undefined;

    const stopPoorTrials = config.stopPoorTrials ?? "median";
    ctx.onProgress?.(0, "Starting the search…");
    let study: StudyRecord;
    try {
      study = await runNeuralTune({
        projectId: config.projectId,
        graph,
        target: head.targetColumn,
        regression,
        dataset: { name: loadedGraph.name, headers, records },
        method: config.method,
        metric,
        maxTrials: config.trials,
        timeBudgetMs: config.timeLimitMinutes && config.timeLimitMinutes > 0 ? config.timeLimitMinutes * 60_000 : undefined,
        seed: config.seed,
        prune: stopPoorTrials !== "off",
        pruner: stopPoorTrials === "halving" ? "halving" : "median",
        mlSchema,
        modelGraphId: config.modelGraphAssetId,
        signal: ctx.cancellationSignal,
        workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
        onStatus: (message) => {
          if (message) ctx.onProgress?.(null, message);
        },
        // The study is written once, below, with the run's provenance.
        keep: false,
        onUpdate: (s) => ctx.onProgress?.(Math.min(1, s.trials.length / Math.max(1, s.maxTrials)), `Trial ${s.trials.length} of ${s.maxTrials}${s.best ? ` · best ${Number(s.best.value.toPrecision(4))}` : ""}`),
      });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    if (study.status === "stopped" && study.stopped === "cancelled") return fail("Cancelled.");
    if (study.status === "failed") return fail(study.message ?? "The search failed.");
    if (!study.best) return fail(`${study.message ?? "No trial finished."} There is no best setting to report.`);

    const { id: _studyId, name, ...rest } = study;
    void _studyId;
    const inputAssetIds = [dataVersion.id, config.modelGraphAssetId].filter((id) => !!getAsset(id, config.projectId));
    const asset = upsertStepAsset(
      {
        type: "tuningStudy",
        name: `${name} (pipeline)`,
        status: "ready",
        module: "modelBuilder",
        inputs: inputAssetIds,
        metadata: { ...(rest as unknown as Record<string, unknown>), source: "pipeline", dataVersionId: dataVersion.id },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    if (!asset) return fail("The study could not be registered in the project.");

    const output: ArtifactReference = { kind: "MetricSet", projectId: config.projectId, assetId: asset.id, producedByOperationId: "ml.tuneNeural", completeness: "full" };
    const label = metricInfo(metric).label;
    const best = study.best;
    const now = study.baseline;
    const gain = now ? (study.direction === "maximize" ? best.value - now.value : now.value - best.value) : null;
    const settings = Object.entries(best.params).map(([k, v]) => `${k} ${formatParam(v)}`).join(", ");
    const stopped = study.trials.filter((t) => t.state === "pruned").length;
    return {
      ok: true,
      outputs: { study: output },
      diagnostics: [
        `Tried ${study.trials.length} setting${study.trials.length === 1 ? "" : "s"} of the network (${config.method === "tpe" ? "Bayesian" : config.method}${stopped > 0 ? `, ${stopped} stopped early` : ""}).`,
        `Best ${label.toLowerCase()} ${Number(best.value.toPrecision(4))}${now ? `; the network as it is now scores ${Number(now.value.toPrecision(4))}${gain !== null ? (gain > 0 ? `, ${Number(gain.toPrecision(2))} better` : ", no better") : ""}` : ""}.`,
        `Best settings: ${settings}.`,
        study.testScore ? `Scored once on the ${study.testScore.rows.toLocaleString()} test rows (none of them used to choose): ${label.toLowerCase()} ${Number(study.testScore.value.toPrecision(4))}.` : (study.testNote ?? ""),
        study.warning ?? "",
        study.message ?? "",
      ].filter(Boolean),
    };
  },
};

/** The graph as the search reads it: the nodes, the connections and the training settings. */
function neuralGraphOf(graph: SavedModelGraph): import("@/lib/ml/tune/neural").NeuralGraph {
  return { nodes: graph.nodes, connections: graph.connections, training: graph.training ?? {} };
}
