// The tables pipelines keep up to date: every dataset a pipeline step writes to as its own output, with what a person wants to know
// about a table that is refreshed by something else — how big it is, its key, which pipeline and step feed it, when it was last
// refreshed by a run that SUCCEEDED, whether that is recent enough for the schedule the pipeline has, and whether the latest
// attempt failed (the data stays readable either way: a failed refresh never removes what was there).

import { getAsset, getProjectAssets } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { ensureDatasetStoreLoaded } from "../assets/ensureDatasetStoreLoaded";
import { cronGapMs } from "../cron";
import { listDefinitionsByProject } from "../definitions/revisionStore";
import { operationLabel } from "../operations/operationInfo";
import { queryRunsByProject } from "../runs/store";
import { describeTrigger } from "../triggers";
import type { PipelineRun, PipelineRunStatus, PipelineTriggerConfig } from "../types";

export type TableState = "fresh" | "stale" | "failed" | "never" | "ok";

export interface PipelineTable {
  datasetId: string;
  name: string;
  definitionId: string;
  /** Null when the pipeline that made the table has since been deleted. */
  definitionName: string | null;
  nodeId: string;
  stepLabel: string;
  keyColumns: string[];
  rows: number | null;
  columns: number | null;
  bytes: number | null;
  /** Versions that hold data (the empty first version a new dataset starts with is not counted). */
  versions: number;
  lastRefreshedAt: number | null;
  /** How often the pipeline is set to run, in words; null when it has no schedule. */
  schedule: string | null;
  state: TableState;
  detail: string;
}

const COMPLETED: ReadonlySet<PipelineRunStatus> = new Set(["succeeded", "succeeded_with_warnings"]);
const FAILED: ReadonlySet<PipelineRunStatus> = new Set(["failed", "interrupted"]);

/** How long the schedule leaves between runs, in milliseconds; null when there is no timed schedule. */
export function scheduleGapMs(trigger: PipelineTriggerConfig | undefined, now = Date.now()): number | null {
  if (!trigger || !trigger.enabled) return null;
  if (trigger.kind === "interval") return trigger.everyMinutes * 60_000;
  if (trigger.kind === "daily") return 24 * 60 * 60_000;
  if (trigger.kind === "cron") return cronGapMs(trigger.expression, now);
  return null;
}

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Whether a table is up to date. A table with a schedule is stale once it has missed two of its runs' worth of time; one without
 *  a schedule is only ever "ok" (there is nothing to be late for). A refresh that failed after the last good one says so. */
export function assessFreshness(input: { now: number; hasData: boolean; lastRefreshedAt: number | null; gapMs: number | null; lastAttempt?: { status: PipelineRunStatus; at: number } }): { state: TableState; detail: string } {
  const { now, lastRefreshedAt, gapMs, lastAttempt } = input;
  if (!input.hasData || lastRefreshedAt === null) return { state: "never", detail: "No refresh has completed yet." };
  const age = now - lastRefreshedAt;
  if (lastAttempt && FAILED.has(lastAttempt.status) && lastAttempt.at > lastRefreshedAt) {
    return { state: "failed", detail: `The latest refresh failed; the data is from ${ago(age)}.` };
  }
  if (gapMs !== null) {
    return age > 2 * gapMs ? { state: "stale", detail: `Refreshed ${ago(age)}, more than two scheduled runs ago.` } : { state: "fresh", detail: `Refreshed ${ago(age)}.` };
  }
  return { state: "ok", detail: `Refreshed ${ago(age)}.` };
}

export async function listPipelineTables(projectId: string, now = Date.now()): Promise<PipelineTable[]> {
  await ensureDatasetStoreLoaded(projectId);
  const store = useDatasetStore.getState();
  const [definitions, runs] = await Promise.all([listDefinitionsByProject(projectId), queryRunsByProject(projectId)]);
  const runById = new Map<string, PipelineRun>(runs.map((r) => [r.id, r]));
  const tables: PipelineTable[] = [];

  for (const asset of getProjectAssets(projectId)) {
    const tag = asset.type === "dataSource" ? (asset.metadata?.pipelineOutput as { definitionId?: string; nodeId?: string } | undefined) : undefined;
    if (!tag?.definitionId || !tag.nodeId) continue;
    const dataset = store.datasets[asset.id];
    if (!dataset || dataset.deletedAt) continue;

    const definition = definitions.find((d) => d.id === tag.definitionId);
    const node = definition?.draft?.nodes.find((n) => n.id === tag.nodeId);
    const history = (await store.loadVersionHistory(dataset.id)).filter((v) => v.status === "ready" && !!v.primaryAssetPath);
    const newest = history[0];

    // The last refresh that counts is one written by a run that went on to succeed. A version whose run is no longer recorded (its
    // history was cleaned up, or it was written before runs were stamped on what they write) still says when the data was written.
    let lastRefreshedAt: number | null = null;
    let unrecordedAt: number | null = null;
    for (const version of history) {
      const run = runById.get(String(getAsset(version.id, projectId)?.metadata?.pipelineRunId ?? ""));
      if (run && COMPLETED.has(run.status)) {
        lastRefreshedAt = version.createdAt;
        break;
      }
      if (!run && unrecordedAt === null) unrecordedAt = version.createdAt;
    }
    const recorded = lastRefreshedAt !== null;
    if (lastRefreshedAt === null) lastRefreshedAt = unrecordedAt;
    const latestRun = runs.filter((r) => r.definitionId === tag.definitionId).sort((a, b) => b.createdAt - a.createdAt)[0];
    const gapMs = scheduleGapMs(definition?.trigger, now);
    const verdict = assessFreshness({ now, hasData: history.length > 0, lastRefreshedAt, gapMs, lastAttempt: latestRun ? { status: latestRun.status, at: latestRun.createdAt } : undefined });

    const keys = (node?.config as { keyColumns?: unknown } | undefined)?.keyColumns;
    tables.push({
      datasetId: dataset.id,
      name: dataset.name,
      definitionId: tag.definitionId,
      definitionName: definition?.name ?? null,
      nodeId: tag.nodeId,
      stepLabel: node ? operationLabel(node.operationId) : "a step that has since been removed",
      keyColumns: Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : [],
      rows: newest?.stats.rowCount ?? null,
      columns: newest?.stats.columnCount ?? null,
      bytes: newest?.stats.totalBytes ?? null,
      versions: history.length,
      lastRefreshedAt,
      schedule: describeTrigger(definition?.trigger),
      state: verdict.state,
      detail: lastRefreshedAt !== null && !recorded ? `${verdict.detail} The run that wrote it is no longer recorded.` : verdict.detail,
    });
  }
  return tables.sort((a, b) => a.name.localeCompare(b.name));
}
