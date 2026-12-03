// The run index (M5, §4.1): one row for every run the project has kept, whichever module made it, read from the records each module already keeps. It stores nothing of its own: the rows are
// computed from the records, so there is no second copy to drift. Tags, notes, stars and a group are kept on the run's own record (annotations.ts).
//
// Sources: Model Builder runs and the runs of a pipeline's training step (`trainingRun` records), Research runs, the trials of a hyperparameter search (`tuningStudy` records, folded into
// one line per search) and Fine-Tune runs (in the browser and on a kernel). A script DLWAY exported but did not run is not a run. A run whose model has been evaluated carries the figures of those
// evaluations too (evaluations.ts), added under the run's own: what the run measured itself is never replaced.

import { getAsset, getProjectAssets, type ProjectAsset } from "@/lib/project-store";
import { verificationsOf } from "@/lib/repro/verify/record";
import { studyOf, type StudyRecord } from "@/lib/ml/tune/record";
import { figuresByModel } from "./evaluations";
import type { z } from "zod";
import type { runSchema } from "@/lib/research/schemas";

type ResearchRun = z.infer<typeof runSchema>;

export type RunKind = "builder" | "pipeline-step" | "research" | "tuning-trial" | "finetune-kernel" | "finetune-head";

export interface RunRow {
  id: string;
  kind: RunKind;
  name: string;
  status: "completed" | "stopped" | "failed" | "running";
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  design: { id: string | null; name: string | null };
  data: { datasetId: string | null; name: string | null; versionId: string | null; versionNumber: number | null };
  /** The settings and layer fields, flattened to one level: "epochs", "batchSize", "layers.Dense 1.units". */
  params: Record<string, number | string | boolean>;
  /** The last epoch's figures. */
  metrics: Record<string, number>;
  history: { epoch: number; [metric: string]: number }[];
  seed: number | null;
  /** Runs that repeat one experiment with other seeds share a group id. */
  group: string | null;
  tags: string[];
  note: string;
  starred: boolean;
  runtime: { backend?: string; device?: string } | null;
  verified: "identical" | "reproduced" | "not-reproduced" | null;
  /** The run was made to check another run, not as an experiment of its own. */
  verifies: string | null;
  /** The model the run made, when it is kept in the project: its evaluations are what error analysis opens. */
  modelAssetId?: string | null;
  /** A trial of a hyperparameter search: the search it belongs to, and which way its score is better. Its trials are one line of the table, showing the best. */
  study?: { id: string; name: string; direction: "maximize" | "minimize"; metric: string } | null;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The settings a person would want a column for, and the layers' fields under the layer's own name. Nothing that is an object or a list is kept whole. */
export function flattenParams(training: Record<string, unknown> | undefined, nodes: { id?: unknown; type?: unknown; config?: Record<string, unknown> }[] | undefined): RunRow["params"] {
  const out: RunRow["params"] = {};
  for (const [key, value] of Object.entries(training ?? {})) {
    if (["modelName", "resume", "checkpointFrequency", "startFrom", "integrity", "group", "compareWith", "compareFix"].includes(key)) continue;
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") out[key] = value;
  }
  const counts = new Map<string, number>();
  for (const node of nodes ?? []) {
    const type = String(node.type ?? "");
    if (["input", "output", "comment", "group_box"].includes(type)) continue;
    const seen = (counts.get(type) ?? 0) + 1;
    counts.set(type, seen);
    const title = `${type.replace(/_/g, " ")} ${seen}`;
    for (const [key, value] of Object.entries(node.config ?? {})) {
      if (/init|description/i.test(key)) continue;
      if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") out[`layers.${title}.${key}`] = value;
    }
  }
  return out;
}

const isTrainingRun = (asset: ProjectAsset) => asset.type === "trainingRun" && asset.module === "modelBuilder" && (asset.metadata?.kind === "train" || asset.metadata?.source === "pipeline");

/** One `trainingRun` record as a row. */
export function rowFromTrainingRun(asset: ProjectAsset, projectId: string): RunRow {
  const m = asset.metadata ?? {};
  const design = (m.design ?? null) as { nodes?: { id?: unknown; type?: unknown; config?: Record<string, unknown> }[]; training?: Record<string, unknown> } | null;
  // A classical model has none of the network's settings (epochs, batch size): its columns are its own node's fields and the seed.
  const settings = { ...(m.engine === "classical" ? {} : (design?.training ?? {})), ...((m.hyperparams ?? {}) as Record<string, unknown>) };
  const graph = str(m.modelGraphId) ? getAsset(str(m.modelGraphId)!, projectId) : null;
  const version = str(m.dataVersionId) ? getAsset(str(m.dataVersionId)!, projectId) : null;
  const dataset = getAsset(str(m.datasetAssetId) ?? str(version?.metadata?.datasetId) ?? "", projectId);
  const ranAt = num(m.ranAt) ?? asset.updatedAt;
  const duration = num(m.durationMs);
  const metrics = Object.fromEntries(Object.entries((m.metrics ?? {}) as Record<string, unknown>).filter(([, v]) => num(v) !== null)) as Record<string, number>;
  const history = (Array.isArray(m.history) ? m.history : []).flatMap((entry) => {
    const e = entry as Record<string, unknown>;
    if (num(e?.epoch) === null) return [];
    const row: RunRow["history"][number] = { epoch: e.epoch as number };
    for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"]) if (num(e[key]) !== null) row[key] = e[key] as number;
    return [row];
  });
  const capsule = m.capsule as { environment?: { tfjs?: { backend?: string | null } | null; gpu?: { description?: string | null } | null } } | undefined;
  const last = verificationsOf(m).at(-1);
  const failed = m.runStatus === "failed";
  return {
    id: asset.id,
    kind: m.source === "pipeline" ? "pipeline-step" : "builder",
    name: str(m.modelName) ?? asset.name,
    status: failed ? "failed" : m.runStatus === "stopped" ? "stopped" : "completed",
    startedAt: duration !== null ? ranAt - duration : null,
    finishedAt: ranAt,
    durationMs: duration,
    design: { id: str(m.modelGraphId), name: graph?.name ?? null },
    data: { datasetId: str(m.datasetAssetId), name: dataset?.name ?? null, versionId: str(m.dataVersionId), versionNumber: num(m.datasetVersionNumber) ?? num(version?.metadata?.versionNumber) },
    params: flattenParams(settings, design?.nodes),
    metrics,
    history,
    seed: num(settings.runSeed) ?? num(settings.seed) ?? num(m.seed),
    group: str(m.group) ?? str(settings.group),
    tags: Array.isArray(m.tags) ? (m.tags as unknown[]).filter((t): t is string => typeof t === "string") : [],
    note: str(m.note) ?? "",
    starred: m.starred === true,
    runtime: capsule?.environment ? { backend: capsule.environment.tfjs?.backend ?? undefined, device: capsule.environment.gpu?.description ?? undefined } : null,
    verified: last && (last.verdict === "identical" || last.verdict === "reproduced" || last.verdict === "not-reproduced") ? last.verdict : null,
    verifies: str(m.verifyOf),
    // A Builder run records its model; a pipeline step's model is an output of its run record.
    modelAssetId: str(m.modelAssetId) ?? asset.outputs?.find((id) => getAsset(id, projectId)?.type === "modelArtifact") ?? null,
  };
}

/** A frozen Research run as a row. A Research run cannot change, so its tags and the rest are kept beside it (`annotations`). */
export function rowFromResearchRun(run: ResearchRun, annotations: { tags?: string[]; note?: string; starred?: boolean; group?: string } = {}): RunRow {
  const history = new Map<number, RunRow["history"][number]>();
  for (const obs of run.history) {
    const name = obs.metric.toLowerCase();
    const key = name.includes("loss") ? (obs.split === "validation" ? "valLoss" : "loss") : name.includes("acc") ? (obs.split === "validation" ? "valAccuracy" : "accuracy") : null;
    if (!key || (obs.split !== "train" && obs.split !== "validation")) continue;
    const entry = history.get(obs.epoch) ?? { epoch: obs.epoch };
    entry[key] = obs.value;
    history.set(obs.epoch, entry);
  }
  const rows = [...history.values()].sort((a, b) => a.epoch - b.epoch);
  const metrics: Record<string, number> = {};
  const last = rows.at(-1);
  if (last) for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"]) if (last[key] !== undefined) metrics[key] = last[key];
  for (const entry of run.metrics) if (Number.isFinite(entry.value)) metrics[`${entry.metric.split}.${entry.metric.name}`] = entry.value;
  const params: RunRow["params"] = {};
  for (const [key, value] of Object.entries(run.config)) if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") params[key] = value;
  const seed = typeof run.config.seed === "number" ? run.config.seed : null;
  return {
    id: run.id,
    kind: "research",
    name: run.experimentId,
    status: run.status === "completed" ? "completed" : run.status === "running" ? "running" : run.status === "failed" ? "failed" : "stopped",
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.finishedAt !== null ? run.finishedAt - run.startedAt : null,
    design: { id: run.experimentId, name: null },
    data: { datasetId: null, name: null, versionId: null, versionNumber: null },
    params,
    metrics,
    history: rows,
    seed,
    group: annotations.group ?? null,
    tags: annotations.tags ?? [],
    note: annotations.note ?? "",
    starred: annotations.starred === true,
    runtime: { backend: run.runtime, device: run.environment.device },
    verified: null,
    verifies: null,
  };
}

/** The dataset and version a record names, from the ids it keeps. */
function dataOf(projectId: string, ids: { datasetId?: string | null; versionId?: string | null }, inputs: readonly string[], name: string | null): RunRow["data"] {
  const linked = inputs.map((id) => getAsset(id, projectId)).filter((a): a is ProjectAsset => !!a && (a.type === "dataset" || a.type === "datasetVersion"));
  const versionId = ids.versionId ?? linked.find((a) => a.type === "datasetVersion")?.id ?? null;
  const version = versionId ? getAsset(versionId, projectId) : null;
  const datasetId = ids.datasetId ?? str(version?.metadata?.datasetId) ?? linked.find((a) => a.type === "dataset")?.id ?? null;
  const dataset = datasetId ? getAsset(datasetId, projectId) : null;
  return { datasetId, name: dataset?.name ?? name, versionId, versionNumber: num(version?.metadata?.versionNumber) };
}

const annotationsOf = (raw: unknown): { tags: string[]; note: string; starred: boolean; group: string | null } => {
  const a = (raw ?? {}) as Record<string, unknown>;
  return { tags: Array.isArray(a.tags) ? (a.tags as unknown[]).filter((t): t is string => typeof t === "string") : [], note: str(a.note) ?? "", starred: a.starred === true, group: str(a.group) };
};

/** A search's score under the name the other runs use for the same figure, so the two can be read in one column: a score on rows the model did not learn from. */
const scoreName = (metric: string): string => (metric === "accuracy" ? "valAccuracy" : metric === "loss" ? "valLoss" : `val.${metric}`);

/** The trials of one search, each a row. A trial's id names the study and the trial, which is how its star and tags are kept on the study's record. */
export function rowsFromStudy(asset: ProjectAsset, study: StudyRecord, projectId: string): RunRow[] {
  const m = asset.metadata ?? {};
  const data = dataOf(projectId, { versionId: str(m.dataVersionId) }, asset.inputs, study.datasetName || null);
  const metric = scoreName(study.metric);
  const annotations = (m.annotations ?? {}) as Record<string, unknown>;
  return study.trials.map((trial) => {
    const params: RunRow["params"] = { algorithm: study.algorithm, search: study.method };
    for (const [key, value] of Object.entries(trial.params)) params[key] = value;
    return {
      id: `${study.id}:trial:${trial.number}`,
      kind: "tuning-trial",
      name: `${study.name} #${trial.number + 1}`,
      status: trial.state === "failed" ? "failed" : trial.state === "pruned" ? "stopped" : "completed",
      startedAt: null,
      finishedAt: study.finishedAt ?? study.startedAt,
      durationMs: trial.durationMs,
      design: { id: study.modelGraphId ?? null, name: study.modelGraphId ? (getAsset(study.modelGraphId, projectId)?.name ?? null) : null },
      data,
      params,
      metrics: trial.value === null ? {} : { [metric]: trial.value },
      history: trial.intermediate.map((value, index) => ({ epoch: index + 1, [metric]: value })),
      seed: num(study.seed),
      runtime: null,
      verified: null,
      verifies: null,
      ...annotationsOf(annotations[String(trial.number)]),
      study: { id: study.id, name: study.name, direction: study.direction, metric },
    };
  });
}

/** A Fine-Tune run as a row, whether it ran in the browser or on a kernel. Null for a script that was exported to run elsewhere. */
export function rowFromFineTune(asset: ProjectAsset, projectId: string): RunRow | null {
  const m = asset.metadata ?? {};
  if (asset.type !== "trainingRun" || m.kind !== "fineTune" || m.method === "export-script") return null;
  const kernel = m.engine === "kernel";
  const history = (Array.isArray(m.history) ? m.history : []).flatMap((entry) => {
    const e = entry as Record<string, unknown>;
    if (num(e?.epoch) === null) return [];
    const row: RunRow["history"][number] = { epoch: e.epoch as number };
    for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"]) if (num(e[key]) !== null) row[key] = e[key] as number;
    return [row];
  });
  // The model that is kept is the best epoch's, so its figures are the run's; the last epoch's training figures stand beside them.
  const tuned = ((m.evaluation as { tuned?: Record<string, unknown> } | undefined)?.tuned ?? {}) as Record<string, unknown>;
  const last = history.at(-1);
  const metrics: Record<string, number> = {};
  for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"]) if (last && last[key] !== undefined) metrics[key] = last[key];
  if (num(tuned.accuracy) !== null) metrics.valAccuracy = tuned.accuracy as number;
  if (num(tuned.loss) !== null) metrics.valLoss = tuned.loss as number;
  const params: RunRow["params"] = { method: str(m.method) ?? "continue" };
  for (const [key, value] of Object.entries((m.hyperparams ?? {}) as Record<string, unknown>)) if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") params[key] = value;
  if (str(m.baseModelName)) params.baseModel = m.baseModelName as string;
  const capsuleData = (m.capsuleStart as { data?: { datasetId?: string | null; name?: string; versionId?: string | null } } | undefined)?.data;
  const startedAt = num(m.startedAt);
  const finishedAt = num(m.finishedAt) ?? (asset.status === "running" ? null : asset.createdAt);
  const model = str(m.tunedModelAssetId);
  return {
    id: asset.id,
    kind: kernel ? "finetune-kernel" : "finetune-head",
    name: str(m.outputName) ?? asset.name,
    status: asset.status === "running" ? "running" : asset.status === "failed" ? "failed" : m.stoppedByUser ? "stopped" : "completed",
    startedAt,
    finishedAt,
    durationMs: startedAt !== null && finishedAt !== null ? finishedAt - startedAt : null,
    design: { id: null, name: str(m.baseModelName) },
    data: dataOf(projectId, { datasetId: capsuleData?.datasetId ?? null, versionId: str(m.dataVersionId) ?? capsuleData?.versionId ?? null }, asset.inputs, capsuleData?.name ?? null),
    params,
    metrics,
    history,
    seed: null,
    ...annotationsOf(m),
    runtime: kernel ? { backend: "kernel", device: str(m.gpu) ?? undefined } : null,
    verified: null,
    verifies: null,
    modelAssetId: model,
  };
}

/** Every run the project has kept outside Research: training in the Model Builder and in pipelines, search trials and Fine-Tune runs, newest first. */
export function rowsOfProject(projectId: string | null): RunRow[] {
  if (!projectId) return [];
  const rows: RunRow[] = [];
  const assets = getProjectAssets(projectId);
  const figures = figuresByModel(assets);
  for (const asset of assets) {
    if (isTrainingRun(asset)) rows.push(rowFromTrainingRun(asset, projectId));
    else if (asset.type === "tuningStudy") {
      const study = studyOf(asset);
      if (study) rows.push(...rowsFromStudy(asset, study, projectId));
    } else {
      const row = rowFromFineTune(asset, projectId);
      if (row) rows.push(row);
    }
  }
  return rows
    .map((row) => (row.modelAssetId && figures.has(row.modelAssetId) ? { ...row, metrics: { ...figures.get(row.modelAssetId), ...row.metrics } } : row))
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
}

/** Every tag in use, commonest first, for autocomplete. */
export function tagsOf(rows: readonly RunRow[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}
