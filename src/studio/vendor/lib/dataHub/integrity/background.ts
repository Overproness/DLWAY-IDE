// The cheap integrity check on its own (M8, §4.5): when a dataset with a target gets a new version, or its roles change, it is queued as a background job. The Health tab and the score pill
// then show a result without anyone asking. Only fresh changes count, so opening a project does not check everything in it again.

import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { enqueueJobAndAwait } from "@/lib/jobs/enqueueAndAwait";
import { registerJobHandler } from "@/lib/jobs/runner";
import type { JobContext } from "@/lib/jobs/types";
import { useJobStore } from "@/lib/jobs/jobStore";
import { currentDataRows } from "@/lib/repro/verify/data";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT, integrityInputForVersion, keepScan, runScan, scanKey, storedScan } from "./versionScan";

export interface IntegrityJobInput {
  datasetId: string;
  versionId: string;
}

/** Larger tables are checked from the Health tab, when someone asks. */
export const BACKGROUND_ROW_LIMIT = 1_000_000;
/** A version or role change older than this was not made just now. */
const FRESH_MS = 5 * 60_000;

export async function integrityJob(ctx: JobContext): Promise<{ score: number } | { skipped: string }> {
  const { datasetId, versionId } = ctx.job.input as IntegrityJobInput;
  const state = useDatasetStore.getState();
  const dataset = state.datasets[datasetId];
  const version: DatasetVersion | undefined = state.versions[versionId];
  if (!dataset || !version) return { skipped: "That version is gone." };
  const projectId = ctx.job.projectId;
  const mlSchema = dataset.mlSchema;
  ctx.report({ unit: "steps", done: 0, total: 1, stage: "Checking the data…" });
  let scan;
  if ((version.stats?.rowCount ?? 0) > IN_PAGE_ROW_LIMIT) {
    const { scanLargeVersion } = await import("./largeVersion");
    scan = await scanLargeVersion(projectId, version, mlSchema, false);
  } else {
    const read = await currentDataRows(projectId, datasetId, versionId);
    if (!read.ok) return { skipped: read.reason };
    const input = integrityInputForVersion(read.headers, read.records, mlSchema);
    const deep = read.records.length <= DEEP_ROW_LIMIT;
    const key = await scanKey(versionId, input, deep);
    const kept = await storedScan(projectId, versionId).catch(() => null);
    if (kept?.key === key) return { score: kept.report.score };
    scan = { key, report: await runScan(input, deep), at: Date.now() };
  }
  ctx.signal.throwIfAborted();
  await keepScan(projectId, versionId, scan);
  ctx.report({ done: 1, stage: `Score ${scan.report.score} of 100` });
  return { score: scan.report.score };
}

export function registerIntegrityJob(): void {
  registerJobHandler("integrity", integrityJob);
}

/** What of a dataset decides its check, or null when it has nothing to check (no target). */
function watched(datasetId: string, state: ReturnType<typeof useDatasetStore.getState>, now: number): string | null {
  const dataset = state.datasets[datasetId];
  const roles = dataset?.mlSchema?.roles;
  if (!dataset || dataset.deletedAt || !roles?.some((r) => r.role === "target")) return null;
  const version = state.versions[dataset.currentVersionId];
  if (!version || (version.stats?.rowCount ?? 0) > BACKGROUND_ROW_LIMIT) return null;
  const fresh = now - version.createdAt < FRESH_MS || now - (dataset.mlSchema?.updatedAt ?? 0) < FRESH_MS;
  return fresh ? `${dataset.currentVersionId}|${JSON.stringify(roles)}` : null;
}

/** Queues a check for what just changed. Returns how to stop watching. */
export function watchIntegrity(projectId: string, queue: (title: string, input: IntegrityJobInput) => void = (title, input) => void enqueueJobAndAwait({ projectId, kind: "integrity", title, input }).catch(() => {})): () => void {
  const done = new Set<string>();
  const look = (state: ReturnType<typeof useDatasetStore.getState>) => {
    const now = Date.now();
    for (const datasetId of Object.keys(state.datasets)) {
      const key = watched(datasetId, state, now);
      if (!key || done.has(key)) continue;
      done.add(key);
      const dataset = state.datasets[datasetId];
      const waiting = Object.values(useJobStore.getState().jobs).some((job) => job.kind === "integrity" && (job.input as IntegrityJobInput | undefined)?.versionId === dataset.currentVersionId && (job.state === "queued" || job.state === "running"));
      if (!waiting) queue(`Check ${dataset.name}`, { datasetId, versionId: dataset.currentVersionId });
    }
  };
  look(useDatasetStore.getState());
  return useDatasetStore.subscribe((state, previous) => {
    if (state.datasets !== previous.datasets || state.versions !== previous.versions) look(state);
  });
}
