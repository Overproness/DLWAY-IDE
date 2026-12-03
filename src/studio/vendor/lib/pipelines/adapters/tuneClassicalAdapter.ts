// "Tune classical model": a hyperparameter search over a classical-ML node of a Model Builder graph, run unattended. It tries settings (random, Bayesian or
// grid), scores each on the validation rows (or by k-fold cross-validation on the train and validation rows), never touches the test rows, and hands on
// the study: every trial, the best settings, and the score of the settings the graph has now. Apply the best settings in Model Builder's Tune tab, or read them
// from the study and set them on the graph; this step does not change the graph.
//
// It runs the same search the Tune tab runs (lib/ml/tune/run.ts), in a pool of plain-JavaScript workers.

import { getAsset } from "@/lib/project-store";
import { nonFeatureColumnNames } from "@/lib/dataHub/schema/mlSchema";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { metricInfo, defaultMetric, type TuneMetric } from "@/lib/ml/tune/metrics";
import { taskOfNode } from "@/lib/ml/tune/graphTarget";
import type { ClassicalWorkerFactory } from "@/lib/ml/tune/classicalWorker";
import type { ValidationPlan } from "@/lib/ml/tune/data";
import type { StudyRecord } from "@/lib/ml/tune/record";
import { formatParam } from "@/lib/ml/tune/space";
import { columnOf, frameToRecords, isMissing, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { upsertStepAsset } from "../assets/commitProvenance";
import { getDatasetRow } from "../assets/outputDataset";
import { classicalTargetColumn } from "./trainClassicalAdapter";
import type { SavedModelGraph } from "../ml/trainingPlan";
import { tuneClassicalAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface TuneClassicalAdapterConfig {
  projectId: string;
  modelGraphAssetId: string;
  /** Random and Bayesian (TPE) are built in; Optuna needs Python and is only offered in Model Builder's Tune tab. */
  method: "random" | "tpe" | "grid" | "hill-climb" | "annealing" | "genetic";
  /** The score to improve; the usual one for the task when absent (ROC-AUC for two classes, F1 for more, RMSE for a number). */
  metric?: TuneMetric;
  trials: number;
  /** Stop starting trials after this many minutes. */
  timeLimitMinutes?: number;
  /** "validation": score on the validation rows. "3" or "5": cross-validate on the train and validation rows. */
  validation: "validation" | "3" | "5" | "loo";
  seed: number;
}

export { DEFAULT_TUNE_CLASSICAL_CONFIG } from "../ml/tuneDefaults";

const PLANS: Record<TuneClassicalAdapterConfig["validation"], ValidationPlan> = { validation: { kind: "validation" }, "3": { kind: "folds", folds: 3 }, "5": { kind: "folds", folds: 5 }, loo: { kind: "leave-one-out" } };

function loadGraph(projectId: string, assetId: string, pinned?: Record<string, unknown>): { graph: SavedModelGraph; name: string } | null {
  const asset = getAsset(assetId, projectId);
  const graph = (pinned?.[assetId] ?? asset?.metadata?.graph) as SavedModelGraph | undefined;
  return asset && graph ? { graph, name: asset.name } : null;
}

export const tuneClassicalAdapter: OperationAdapter<TuneClassicalAdapterConfig> = {
  operationId: "ml.tuneClassical",
  operationVersion: 1,
  owningModule: "ml",
  inputPorts: [{ name: "data", kind: "DatasetPartitions", required: true }],
  outputPorts: [{ name: "study", kind: "MetricSet", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: TuneClassicalAdapterConfig): Promise<ValidateResult> {
    const parsed = tuneClassicalAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const loaded = loadGraph(config.projectId, config.modelGraphAssetId);
    if (!loaded) return { ok: false, issues: [{ severity: "error", message: `Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.` }] };
    const { checkClassicalTune } = await import("@/lib/ml/tune/run");
    const checked = checkClassicalTune(loaded.graph.nodes);
    if (!checked.ok) return { ok: false, issues: [{ severity: "error", message: `"${loaded.name}": ${checked.message}` }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<TuneClassicalAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("tuneClassicalAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const loadedGraph = loadGraph(config.projectId, config.modelGraphAssetId, ctx.pinnedAssets);
    if (!loadedGraph) return fail(`Model graph "${config.modelGraphAssetId}" has no saved graph, open it in Model Builder and save it.`);
    // The search code (and the script generator it needs) is loaded only when a search runs: this module is registered at start-up.
    const { checkClassicalTune, runClassicalTune } = await import("@/lib/ml/tune/run");
    const checked = checkClassicalTune(loadedGraph.graph.nodes);
    if (!checked.ok) return fail(checked.message);

    const loadedData = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-tune-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loadedData.ok) return fail(loadedData.message);
    const { df, version: dataVersion } = loadedData;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; tuning in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const mlSchema = ctx.inputs.data.assetId ? (await getDatasetRow(config.projectId, ctx.inputs.data.assetId))?.mlSchema : undefined;
    const target = classicalTargetColumn(loadedGraph.graph, mlSchema);
    if (!target) return fail("Say what to predict: set the target column on an Output node in Model Builder, or mark it as the target in the Schema Editor.");
    const targetColumn = columnOf(df, target);
    if (!targetColumn) return fail(`The target column "${target}" isn't in the data.`);

    const keep: number[] = [];
    for (let i = 0; i < df.rowCount; i++) if (!isMissing(targetColumn.values[i])) keep.push(i);
    if (keep.length < df.rowCount) ctx.onLog?.("warn", `${df.rowCount - keep.length} row(s) have no "${target}" value and were left out.`);
    const headers = df.columns.map((c) => c.name);
    const records = frameToRecords(df, keep) as Record<string, string | number>[];
    const excluded = new Set(nonFeatureColumnNames(mlSchema));
    if (headers.filter((h) => h !== target && h !== "split" && !excluded.has(h)).length === 0) return fail("There are no feature columns left once the target and split columns are set aside.");

    const metric = config.metric ?? defaultMetric(taskOfNode(checked.node), new Set(records.map((r) => String(r[target]))).size);
    if (metricInfo(metric).engine !== "classical") return fail(`"${metricInfo(metric).label}" is a neural-network score. Choose another.`);
    ctx.onProgress?.(0, "Starting the search…");

    let study: StudyRecord;
    try {
      study = await runClassicalTune({
        projectId: config.projectId,
        nodes: loadedGraph.graph.nodes,
        nodeId: checked.node.id,
        target,
        dataset: { name: loadedGraph.name, headers, records },
        method: config.method,
        metric,
        maxTrials: config.trials,
        timeBudgetMs: config.timeLimitMinutes && config.timeLimitMinutes > 0 ? config.timeLimitMinutes * 60_000 : undefined,
        plan: PLANS[config.validation],
        seed: config.seed,
        mlSchema,
        modelGraphId: config.modelGraphAssetId,
        signal: ctx.cancellationSignal,
        workerFactory: ctx.runtimeServices?.classicalWorkerFactory as ClassicalWorkerFactory | undefined,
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

    const output: ArtifactReference = { kind: "MetricSet", projectId: config.projectId, assetId: asset.id, producedByOperationId: "ml.tuneClassical", completeness: "full" };
    const label = metricInfo(metric).label;
    const best = study.best;
    const now = study.baseline;
    const gain = now ? (study.direction === "maximize" ? best.value - now.value : now.value - best.value) : null;
    const settings = Object.entries(best.params).map(([k, v]) => `${k} ${formatParam(v)}`).join(", ");
    return {
      ok: true,
      outputs: { study: output },
      diagnostics: [
        `Tried ${study.trials.length} setting${study.trials.length === 1 ? "" : "s"} of ${study.algorithm.replace(/_/g, " ")} (${config.method === "tpe" ? "Bayesian" : config.method}, ${study.validation}).`,
        `Best ${label} ${Number(best.value.toPrecision(4))}${now ? `; the graph's own settings score ${Number(now.value.toPrecision(4))}${gain !== null ? (gain > 0 ? `, ${Number(gain.toPrecision(2))} better` : ", no better") : ""}` : ""}.`,
        `Best settings: ${settings}.`,
        study.testScore ? `Scored once on the ${study.testScore.rows.toLocaleString()} test rows (none of them used to choose): ${label.toLowerCase()} ${Number(study.testScore.value.toPrecision(4))}.` : (study.testNote ?? ""),
        study.warning ?? "",
        study.message ?? "",
      ].filter(Boolean),
    };
  },
};
