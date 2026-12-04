// What a node points at, in words — derived from its config at render time (rather than stored on
// the node) so it survives reopening a saved definition, which only persists ids.

import { getAsset } from "@/lib/project-store";
import type { DatasetVersionPolicy } from "@/lib/pipelines/assets/resolveDatasetVersion";
import type { DatasetOutputPolicy } from "@/lib/pipelines/types";
import { metricOptionFor, type GateCondition } from "@/lib/ml/qualityGate";
import type { OperationNodeData } from "./graphMapping";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { parseKaggleDataset } from "@/lib/pipelines/data/kaggleRef";
import { parseHuggingFaceDataset } from "@/lib/pipelines/data/huggingFaceRef";
import { tableLabel, type DatabaseTableRef } from "@/lib/pipelines/data/databaseRef";
import { pipelineNameOf } from "@/lib/pipelines/operations/pipelineNames";

interface SummarizableConfig {
  durationSeconds?: number;
  maxRecords?: number;
  // data.captureDevice
  transport?: "serial" | "simulator" | "websocket" | "mqtt";
  portKey?: string;
  topic?: string;
  maxSessionRows?: number;
  append?: boolean;
  projectId?: string;
  datasetId?: string;
  recipeAssetId?: string;
  prepFlowAssetId?: string;
  /** dataHub.readDataset names its version policy "policy"; dataHub.applyRecipe names it "primary". */
  policy?: DatasetVersionPolicy;
  primary?: DatasetVersionPolicy;
  sources?: Record<string, { datasetId: string; policy: DatasetVersionPolicy }>;
  output?: DatasetOutputPolicy;
  // data.callApi
  connector?: { name?: string };
  // data.refreshKaggle
  dataset?: string;
  // data.replacePartitions
  partitionColumn?: string;
  // data.refreshDatabase
  connectionName?: string;
  table?: DatabaseTableRef;
  incremental?: { column?: string };
  // data.writeDatabase
  kind?: string;
  // data.upsertRows
  deletes?: { mode?: string; column?: string; value?: string };
  // data.runSql
  sql?: string;
  // ml.readModel
  modelAssetId?: string;
  // ml.readFitted
  fittedAssetId?: string;
  // ml.splitDataset
  trainFraction?: number;
  valFraction?: number;
  splitMode?: string;
  randomSeed?: number;
  stratifyColumn?: string;
  // ml.trainModelGraph
  modelGraphAssetId?: string;
  modelName?: string;
  // ml.evaluateModel (and where a classical model is scored)
  partition?: string;
  partitions?: string[];
  evaluateOn?: string;
  head?: string;
  // ml.tuneClassical, ml.tuneNeural
  method?: string;
  stopPoorTrials?: string;
  trials?: number;
  validation?: string;
  // ml.batchPredict
  batchSize?: number;
  onBadRows?: string;
  // ml.qualityGate
  conditions?: GateCondition[];
  // ml.promoteModel
  slot?: string;
  // ml.scoreEndpoint
  format?: string;
  outputColumn?: string;
  // ml.fineTuneModel
  epochs?: number;
  learningRate?: number;
  trainableLayers?: number;
  // data.checkIntegrity
  targetColumn?: string;
  // data.validateDataset
  useDatasetConstraints?: boolean;
  requiredColumns?: string[];
  minRows?: number;
  extraConstraints?: unknown[];
  onViolation?: string;
  // code.runScript
  runtime?: string;
  code?: string;
  source?: { origin?: string; path?: string };
  params?: Record<string, unknown>;
  trust?: unknown;
  inputNames?: string[];
  outputNames?: string[];
  keyColumns?: string[];
  includeChanged?: boolean;
  url?: string;
  whenUnchanged?: string;
  // ml.exportFineTuneScript
  hfModelId?: string;
  task?: string;
  textColumn?: string;
  // control.branch
  condition?: { kind?: string; takeThen?: boolean; op?: string; value?: number; conditions?: GateCondition[] };
  // control.stop
  outcome?: string;
  message?: string;
  // pipeline.run
  pipelineId?: string;
  parameterValues?: Record<string, unknown>;
  resultStepId?: string;
  resultPort?: string;
  // pipeline.setVariables, pipeline.variablesToTable
  fromRow?: { rowNumber?: number; columns?: { column: string; variable: string }[] };
  assignments?: { name: string; expression: string }[];
  names?: string[];
  // control.wait, files.readFromFolder
  until?: string;
  seconds?: number;
  time?: string;
  path?: string;
  // control.loop
  mode?: string;
  count?: number;
  values?: string[];
  chunkRows?: number;
  groupColumn?: string;
  collect?: string;
  parallel?: number;
  // files.saveToFolder, files.saveToBucket
  connectionId?: string;
  prefix?: string;
  // ml.trainHead
  encoderModelId?: string;
  encoderKind?: string;
  inputColumn?: string;
  labelColumn?: string;
  hidden?: number;
  folder?: string;
  onExisting?: string;
  dataFormat?: string;
  partitionBy?: string[];
  fileNameFrom?: string;
  // deploy.buildPackage
  targets?: string[];
  packageName?: string;
  smokeCheck?: boolean;
  // deploy.publish
  deploymentId?: string;
  destination?: string;
  app?: string;
}

/** One to three short lines: what the node targets, which dataset version it reads, where it writes. */
export function summarizeNode(data: OperationNodeData, connectedPorts: string[] = []): string[] {
  const config = (data.config ?? {}) as SummarizableConfig;
  const { projectId } = config;
  const nameOf = (assetId: string | undefined): string | undefined => (assetId && projectId ? (getAsset(assetId, projectId)?.name ?? undefined) : undefined);

  const versionOf = (policy: DatasetVersionPolicy | undefined): string => {
    if (policy?.policy !== "pinned") return "latest version";
    const versionNumber = projectId ? getAsset(policy.versionId, projectId)?.metadata?.versionNumber : undefined;
    return typeof versionNumber === "number" ? `pinned to v${versionNumber}` : "pinned version";
  };
  const outputLine = (): string => {
    if (config.output?.mode === "existing") return `→ adds to ${nameOf(config.output.datasetId) ?? "an existing dataset"}`;
    return config.output?.mode === "dedicated" && config.output.name ? `→ dataset "${config.output.name}"` : "→ its own dataset";
  };

  switch (data.operationId) {
    case "dataHub.readDataset":
      return [nameOf(config.datasetId) ?? "unknown dataset", versionOf(config.policy)];
    case "dataHub.applyRecipe": {
      const input = connectedPorts.includes("primary") ? "the connected input" : `${nameOf(config.datasetId) ?? "unknown dataset"} · ${versionOf(config.primary)}`;
      return [nameOf(config.recipeAssetId) ?? "unknown recipe", `on ${input}`, outputLine()];
    }
    case "prepFlow.runGraph": {
      const sources = Object.values(config.sources ?? {});
      const input =
        sources.length === 1
          ? `on ${nameOf(sources[0].datasetId) ?? "unknown dataset"} · ${versionOf(sources[0].policy)}`
          : `${sources.length} sources: ${sources.map((s) => nameOf(s.datasetId) ?? "?").join(", ")}`;
      return [nameOf(config.prepFlowAssetId) ?? "unknown workflow", input, outputLine()];
    }
    case "ml.readModel": {
      const target = projectId && config.modelAssetId ? getAsset(config.modelAssetId, projectId)?.metadata?.targetColumn : undefined;
      return [nameOf(config.modelAssetId) ?? "unknown model", typeof target === "string" ? `predicts ${target}` : "trained model"];
    }
    case "ml.fitPreprocessing": {
      const workflow = nameOf(config.prepFlowAssetId);
      return [workflow ?? "pick a PrepFlow workflow", "fit on the train rows only", outputLine()];
    }
    case "ml.applyPreprocessing":
      return ["Apply fitted preprocessing", "never re-fits", outputLine()];
    case "ml.readFitted":
      return [nameOf(config.fittedAssetId) ?? "unknown fitted preprocessing", "fitted on a train partition"];
    case "ml.splitDataset": {
      const train = Math.round((config.trainFraction ?? 0) * 100);
      const val = Math.round((config.valFraction ?? 0) * 100);
      const how = config.splitMode === "stratified" ? `stratified on ${config.stratifyColumn || "?"}` : (config.splitMode ?? "random");
      return [`Split ${train}/${val}/${100 - train - val}`, `${how} · seed ${config.randomSeed ?? 42}`, outputLine()];
    }
    case "ml.trainModelGraph":
      return [config.modelName || nameOf(config.modelGraphAssetId) || "unknown model graph", "trains on the train partition"];
    case "ml.trainClassical":
      return [nameOf(config.modelGraphAssetId) || "unknown model graph", `fits on train rows, scored on ${config.evaluateOn === "val" ? "validation" : "test"} rows`, "metrics only, no model kept"];
    case "ml.tuneClassical": {
      const how = config.method === "tpe" ? "Bayesian" : config.method === "grid" ? "grid" : config.method === "hill-climb" ? "hill-climbing" : config.method === "annealing" ? "annealing" : config.method === "genetic" ? "genetic" : "random";
      const validation = config.validation === "validation" ? "validation rows" : config.validation === "loo" ? "leave-one-out" : `${config.validation}-fold`;
      return [nameOf(config.modelGraphAssetId) || "unknown model graph", `${how} search, ${config.trials ?? "?"} trials, scored on ${validation}`, "test rows never used"];
    }
    case "ml.tuneNeural": {
      const how = config.method === "tpe" ? "Bayesian" : "random";
      const stop = config.stopPoorTrials === "off" ? "no early stopping" : config.stopPoorTrials === "halving" ? "poor trials halved away" : "poor trials stopped early";
      return [nameOf(config.modelGraphAssetId) || "unknown model graph", `${how} search, ${config.trials ?? "?"} trials, ${stop}`, "test rows never used"];
    }
    case "ml.evaluateModel":
      {
        const names: Record<string, string> = { train: "train", val: "validation", test: "test" };
        const parts = (config.partitions && config.partitions.length > 0 ? config.partitions : [config.partition ?? "test"]) as string[];
        const ordered = ["train", "val", "test"].filter((p) => parts.includes(p)).map((p) => names[p]);
        return [`Score on ${ordered.join(", ")} rows`, config.head ? `output "${config.head}"` : "accuracy · F1 · ROC-AUC · confusion matrix, or MAE · RMSE · R²"];
      }
    case "ml.batchPredict":
      return [config.head ? `Predict output "${config.head}"` : "Predict every row", `${(config.batchSize ?? 2000).toLocaleString()}-row batches · ${config.onBadRows === "fail" ? "fail on bad rows" : "mark bad rows"}`, outputLine()];
    case "ml.fineTuneModel": {
      const layers = (config.trainableLayers ?? 0) === 0 ? "all layers train" : `last ${config.trainableLayers} layer${config.trainableLayers === 1 ? "" : "s"} train`;
      const recipe = nameOf(config.recipeAssetId);
      return [config.modelName || "Fine-tune the connected model", `${config.epochs ?? "?"} epochs · lr ${config.learningRate ?? "?"} · ${layers}`, recipe ? `recipe: ${recipe}` : "on the train rows"];
    }
    case "data.checkIntegrity":
      return [config.targetColumn ? `predicting ${config.targetColumn}` : "the dataset's target", config.onViolation === "warn" ? "warns and continues" : "stops the pipeline on a blocking problem"];
    case "data.validateDataset": {
      const parts: string[] = [];
      if (config.useDatasetConstraints) parts.push("saved constraints");
      if (config.requiredColumns?.length) parts.push(`${config.requiredColumns.length} required column${config.requiredColumns.length === 1 ? "" : "s"}`);
      if (config.minRows) parts.push(`≥ ${config.minRows.toLocaleString()} rows`);
      if (config.extraConstraints?.length) parts.push(`${config.extraConstraints.length} extra rule${config.extraConstraints.length === 1 ? "" : "s"}`);
      return [parts.join(" · ") || "no rules yet", config.onViolation === "warn" ? "warns and continues" : "stops the pipeline if broken"];
    }
    case "data.newRows": {
      const keys = config.keyColumns?.length ? `keyed on ${config.keyColumns.join(", ")}` : "whole rows compared";
      return ["Only rows new since the last successful run", config.keyColumns?.length && config.includeChanged ? `${keys} · changed rows too` : keys, outputLine()];
    }
    case "data.captureDevice": {
      const where = config.transport === "serial" ? (config.portKey ? `USB ${config.portKey}` : "no board chosen yet") : config.transport === "simulator" ? "the simulated board" : (() => { try { return new URL(config.url ?? "").host; } catch { return "no address yet"; } })();
      return [config.transport === "mqtt" && config.topic ? `${where} · ${config.topic}` : where, `${config.durationSeconds ?? 60}s · up to ${(config.maxRecords ?? 100000).toLocaleString()} samples`, config.append ? "added as a session" : "replaces the output", outputLine()];
    }
    case "data.processSignals":
      return [nameOf(config.prepFlowAssetId) ?? "choose a flow", `one session at a time · up to ${(config.maxSessionRows ?? 3_000_000).toLocaleString()} samples each`, outputLine()];
    case "data.captureWebSocket": {
      let host = "no address yet";
      try { host = new URL(config.url ?? "").host; } catch { /* Address is still being entered. */ }
      return [host, `${config.durationSeconds ?? 30}s · up to ${(config.maxRecords ?? 10000).toLocaleString()} records`, outputLine()];
    }
    case "data.fetchUrl": {
      let host = config.url?.trim() || "no address yet";
      try {
        host = new URL(config.url ?? "").host || host;
      } catch {
        // an address that isn't valid yet is shown as typed
      }
      return [host, config.whenUnchanged === "pass" ? "hands on the last copy when unchanged" : "skips what follows when unchanged", outputLine()];
    }
    case "data.callApi": {
      const name = String(config.connector?.name ?? "").trim();
      return [name ? `${name} · ${config.table || "no table yet"}` : "no connector yet", config.whenUnchanged === "pass" ? "hands on the last copy when unchanged" : "skips what follows when unchanged", outputLine()];
    }
    case "data.refreshKaggle": {
      const typed = String(config.dataset ?? "").trim();
      const ref = parseKaggleDataset(typed);
      const dataset = ref ? `${ref.ownerSlug}/${ref.datasetSlug}` : typed;
      return [dataset ? `Kaggle: ${dataset}` : "no dataset yet", config.whenUnchanged === "pass" ? "hands on the last copy when nothing is newer" : "skips what follows when nothing is newer", outputLine()];
    }
    case "data.replacePartitions":
      return ["Replace partitions of a table", config.partitionColumn?.trim() ? `partitioned by ${config.partitionColumn.trim()}` : "no partition column yet", outputLine()];
    case "data.refreshHuggingFace": {
      const typed = String(config.dataset ?? "").trim();
      const ref = parseHuggingFaceDataset(typed);
      const dataset = ref ? `${ref.owner}/${ref.name}` : typed;
      return [dataset ? `Hugging Face: ${dataset}` : "no dataset yet", config.whenUnchanged === "pass" ? "hands on the last copy when nothing is newer" : "skips what follows when nothing is newer", outputLine()];
    }
    case "data.refreshBucket": {
      const key = String((config as { key?: string }).key ?? "").trim();
      return [key ? `${config.connectionName ?? "Bucket"}: ${key}` : "no file yet", config.whenUnchanged === "pass" ? "hands on the last copy when unchanged" : "skips what follows when unchanged", outputLine()];
    }
    case "data.refreshDrive": {
      const file = String((config as { fileName?: string }).fileName ?? "").trim();
      const provider = (config as { provider?: string }).provider;
      const drive = provider === "microsoft" ? "OneDrive" : provider === "dropbox" ? "Dropbox" : "Google Drive";
      return [file ? `${drive}: ${file}` : "no file yet", config.whenUnchanged === "pass" ? "hands on the last copy when unchanged" : "skips what follows when unchanged", outputLine()];
    }
    case "data.refreshDatabase": {
      const table = config.table?.name ? tableLabel(config.table) : "";
      const incremental = config.incremental?.column ? `only rows newer by ${config.incremental.column}` : null;
      return [table ? `${config.connectionName ?? "Database"}: ${table}` : "no table yet", incremental ?? (config.whenUnchanged === "pass" ? "hands on the last copy when unchanged" : "skips what follows when unchanged"), outputLine()];
    }
    case "data.writeDatabase": {
      const table = config.table as { schema?: string; name?: string } | undefined;
      const label = table?.name ? `${table.schema ? `${table.schema}.` : ""}${table.name}` : "";
      const how = config.kind === "upsert" ? `update by ${config.keyColumns?.length ? config.keyColumns.join(", ") : "a key (not chosen yet)"}` : config.kind === "replace" ? "replace the whole table" : "add the rows";
      return [label ? `${config.connectionName ?? "Database"}: ${label}` : "no table yet", how, "asks the connection's write mode first"];
    }
    case "data.runSql": {
      const first = String(config.sql ?? "").trim().split("\n")[0].slice(0, 60);
      return [first ? `SQL: ${first}` : "no query yet", outputLine()];
    }
    case "data.upsertRows":
      return [
        "Merge rows into a table by key",
        config.keyColumns?.length ? `keyed on ${config.keyColumns.join(", ")}` : "no key column yet",
        ...(config.deletes?.mode === "flag" ? [`deletes rows where ${config.deletes.column || "?"} is ${config.deletes.value || "?"}`] : config.deletes?.mode === "missing" ? ["deletes rows missing from the whole table"] : []),
        outputLine(),
      ];
    case "control.branch": {
      const c = config.condition;
      if (c?.kind === "rowCount") return [`then if rows ${c.op} ${(c.value ?? 0).toLocaleString()}`, "otherwise the else path"];
      if (c?.kind === "metric") {
        const first = c.conditions?.[0];
        const label = first ? (metricOptionFor(first.metric)?.label ?? first.metric) : "?";
        const value = first ? (metricOptionFor(first.metric)?.fraction ? `${+(first.value * 100).toFixed(2)}%` : String(first.value)) : "?";
        const more = (c.conditions?.length ?? 0) - 1;
        return [first ? `then if ${label} ${first.op} ${value}` : "no condition yet", more > 0 ? `+ ${more} more condition${more === 1 ? "" : "s"}` : "otherwise the else path"];
      }
      return [c?.takeThen === false ? "always the else path" : "always the then path", "a fixed switch"];
    }
    case "pipeline.run": {
      const name = pipelineNameOf(config.pipelineId);
      const values = Object.keys(config.parameterValues ?? {}).length;
      return [config.pipelineId ? (name ? `Runs "${name}"` : "Runs another pipeline") : "pick a pipeline to run", values > 0 ? `${values} parameter value${values === 1 ? "" : "s"} set` : "its published version, default parameters", config.resultStepId ? `hands on ${config.resultStepId.slice(-6)} → ${config.resultPort}` : "result not used"];
    }
    case "ml.trainHead": {
      const kind = config.encoderKind === "image" ? "pictures" : "text";
      return [config.inputColumn && config.labelColumn ? `${config.labelColumn} from ${kind} in ${config.inputColumn}` : `pick the ${kind} and class columns`, `encoder ${config.encoderModelId || "?"}`, config.hidden ? `${config.hidden}-unit hidden layer` : "linear head"];
    }
    case "files.saveToBucket": {
      const bucket = config.connectionId ? "a saved bucket" : "pick a bucket";
      return [`to ${bucket}, under ${config.prefix ? `${config.prefix}/` : "the top"}`, config.dataFormat && config.dataFormat !== "original" ? `datasets as ${String(config.dataFormat).toUpperCase()}` : "datasets as they are stored", config.onExisting === "replace" ? "replaces files of the same name" : config.onExisting === "fail" ? "stops if a file is there" : "keeps files already there"];
    }
    case "files.saveToFolder":
      return [`into ${config.folder || "?"}/`, config.dataFormat && config.dataFormat !== "original" ? `datasets as ${String(config.dataFormat).toUpperCase()}${config.partitionBy?.length ? `, in folders by ${config.partitionBy.join(", ")}` : config.fileNameFrom ? `, a file for each ${config.fileNameFrom}` : ""}` : "datasets as they are stored", config.onExisting === "replace" ? "replaces files of the same name" : config.onExisting === "fail" ? "stops if a file is there" : config.onExisting === "append" ? "adds to files already there" : "keeps files already there"];
    case "pipeline.setVariables": {
      const names = [...(config.fromRow?.columns ?? []).map((c) => c.variable), ...(config.assignments ?? []).map((a) => a.name)].filter(Boolean);
      return [names.length > 0 ? `Sets ${names.slice(0, 4).join(", ")}${names.length > 4 ? `, +${names.length - 4}` : ""}` : "no variables yet", config.fromRow?.columns?.length ? `from row ${config.fromRow.rowNumber ?? 1} of the table` : "from formulas", "the table goes on unchanged"];
    }
    case "pipeline.variablesToTable":
      return [config.names?.length ? `Puts ${config.names.slice(0, 3).join(", ")}${config.names.length > 3 ? ", …" : ""} in a table` : "Puts every parameter and variable in a table", "one row", outputLine()];
    case "files.readFromFolder":
      return [config.path ? `Reads ${config.path}` : "no file yet", `${String(config.format ?? "auto") === "auto" ? "kind from its name" : String(config.format).toUpperCase()}`, outputLine()];
    case "control.wait": {
      const what: Record<string, string> = { seconds: `Waits ${config.seconds ?? 0} s`, time: `Waits until ${config.time || "?"}`, file: `Waits for ${config.path || "a file"}`, datasetVersion: "Waits for a new dataset version" };
      return [what[config.until ?? ""] ?? "Waits", config.until === "file" || config.until === "datasetVersion" ? "gives up after a while" : "then goes on"];
    }
    case "control.loop": {
      const name = pipelineNameOf(config.pipelineId);
      const how: Record<string, string> = {
        count: `${config.count ?? "?"} times`,
        values: `${config.values?.length ?? 0} values`,
        columns: "each column",
        groups: `each group of ${config.groupColumn || "?"}`,
        chunks: `chunks of ${(config.chunkRows ?? 0).toLocaleString()} rows`,
        repeat: "repeat until a condition",
      };
      return [config.pipelineId ? `Runs "${name ?? "a pipeline"}"` : "pick a pipeline to run", how[config.mode ?? ""] ?? "", config.collect === "last" ? "keeps the last pass" : "joins the passes"];
    }
    case "control.merge":
      return ["Continues with whichever path ran"];
    case "control.stop":
      return [config.message || "no message yet", config.outcome === "failed" ? "ends the run as failed" : "ends the run early, as a success"];
    case "report.refreshDashboard":
      return [nameOf(config.datasetId) ?? "pick the dashboard's dataset", "checks every field, then refreshes", "the dashboard reads the new version"];
    case "code.runScript": {
      const language = config.runtime === "python" ? "Python" : "JavaScript";
      const origin = config.source?.origin === "project-file" ? `from ${config.source.path}` : "written here";
      const extras = (config.inputNames?.length ?? 0) + (config.outputNames?.length ?? 0);
      return [`${language} · ${origin}`, config.trust ? "trusted" : "not trusted yet, set it in the settings", extras > 0 ? `+${config.inputNames?.length ?? 0} in · +${config.outputNames?.length ?? 0} out` : outputLine()];
    }
    case "ml.exportFineTuneScript":
      return [config.hfModelId || "pick a model", `${config.task ?? "?"} · text in ${config.textColumn || "?"}`, "export, not run by DLWAY"];
    case "deploy.publish": {
      const where: Record<string, string> = { "huggingface-space": "Hugging Face Space", "huggingface-model": "Hugging Face model", "huggingface-app": "Hugging Face Python Space", "github-pages": "GitHub Pages", "github-repo": "GitHub repository", "project-folder": "project folder" };
      return [config.deploymentId ? "Publish a deployment" : "Choose a deployment", `to the ${where[config.destination ?? ""] ?? "chosen place"}${config.app ? ` (${config.app})` : ""}`, "never retried by itself"];
    }
    case "deploy.buildPackage": {
      const names: Record<string, string> = { browserDemo: "browser demo", modelFile: "model file" };
      return [config.packageName || "Package the model", (config.targets ?? []).map((t) => names[t] ?? t).join(" + ") || "nothing selected", config.smokeCheck === false ? "no smoke check" : "smoke-checked first"];
    }
    case "ml.scoreEndpoint": {
      let host = "";
      try {
        host = config.url ? new URL(config.url).host : "";
      } catch {
        host = config.url ?? "";
      }
      return [host || "No address yet", `adds ${config.outputColumn || "prediction"}`, `${config.batchSize ?? 100} rows per request`];
    }
    case "ml.promoteModel":
      return [config.slot ? `Champion of ${config.slot}` : "Name the slot", "when the gate approves", "else the champion stays"];
    case "ml.qualityGate": {
      const conditions = config.conditions ?? [];
      const describe = (c: GateCondition) => {
        const label = metricOptionFor(c.metric)?.label ?? c.metric;
        const value = metricOptionFor(c.metric)?.fraction && c.against === "threshold" ? `${+(c.value * 100).toFixed(2)}%` : String(c.value);
        return c.against === "baseline" ? `${label} vs baseline ${c.op} ${value}` : `${label} ${c.op} ${value}`;
      };
      if (conditions.length === 0) return ["No conditions yet", "double-click to add one"];
      return [describe(conditions[0]), conditions.length > 1 ? `+ ${conditions.length - 1} more condition${conditions.length === 2 ? "" : "s"}` : "approve or reject"];
    }
    default:
      return [];
  }
}

/** A readable name for each node — "Split Dataset · Split 70/15/15" — for messages that would
 *  otherwise quote a node's random id. Two nodes that would read the same get a short id suffix. */
export function nodeDisplayNames(nodes: { id: string; data: OperationNodeData }[]): Map<string, string> {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  const base = nodes.map((n) => {
    const summary = summarizeNode(n.data)[0];
    const name = summary ? `${operationLabel(n.data.operationId)} · ${summary}` : operationLabel(n.data.operationId);
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return { id: n.id, name };
  });
  for (const { id, name } of base) names.set(id, (counts.get(name) ?? 0) > 1 ? `${name} (${id.slice(-4)})` : name);
  return names;
}

/** Replaces each quoted node id in `message` with that node's display name. */
export function humanizeNodeIds(message: string, names: Map<string, string>): string {
  let result = message;
  for (const [id, name] of names) result = result.split(`"${id}"`).join(`"${name}"`);
  return result;
}
