// The tables behind a dashboard's charts as they would be drawn NOW, worked out without the dashboard having the data on the page you are looking at.
//
// The refresh banner sets what a pipeline stored against what the dashboard computes from the rows it has loaded. That needs the page to have loaded the dataset, which a page that
// draws something else has not. This reads the same data itself — the dataset's newest version (or the one the dashboard is pinned to) through the engine, and the totals of any chart
// that reads a database table from the database — and runs the dashboard's own computation on it, so the comparison does not depend on which page is open.

import { createEngine } from "@/lib/dataHub/engine";
import { loadDatasetPins } from "@/lib/dashboard-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { ensureDatasetStoreLoaded } from "../assets/ensureDatasetStoreLoaded";
import { frameToRecords, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { computeResultsForDataset, type DashboardChartResults, type ResultsDocument } from "./chartResults";
import { computeDatabaseResults, databaseAggregateFor, liveDatabaseSources, mergeResults, type DatabaseAggregate } from "./databaseResults";

export interface LiveResultsOptions {
  /** Work out the tables of charts that read the refreshed dataset itself (off when the page already has them). */
  includeSlot?: boolean;
  getToken?: () => Promise<string | null>;
  aggregate?: DatabaseAggregate;
  /** Reads the rows of an in-browser dataset's version: the engine by default. Injectable for tests. */
  readRows?: (projectId: string, datasetId: string, versionId: string) => Promise<{ ok: true; headers: string[]; records: Record<string, unknown>[] } | { ok: false; message: string }>;
}

export interface LiveResults {
  results: DashboardChartResults | null;
  /** Why some of it is missing, in words. */
  notes: string[];
}

async function defaultToken(): Promise<string | null> {
  const { useAccountStore } = await import("@/lib/account-store");
  return useAccountStore.getState().getValidToken();
}

async function readRowsWithEngine(projectId: string, datasetId: string, versionId: string): ReturnType<NonNullable<LiveResultsOptions["readRows"]>> {
  const engine = await createEngine();
  try {
    const loaded = await loadVersionFrame({
      projectId,
      ref: { kind: "Dataset", projectId, assetId: datasetId, versionId, producedByOperationId: "dashboard.compare", completeness: "full" },
      engine,
      tableName: `dash-live-${datasetId}-${versionId}`,
      label: "The dashboard's data",
    });
    if (!loaded.ok) return { ok: false, message: loaded.message };
    if (loaded.df.rowCount > ML_MAX_ROWS) return { ok: false, message: `It has ${loaded.df.rowCount.toLocaleString()} rows; comparing here is limited to ${ML_MAX_ROWS.toLocaleString()}.` };
    return { ok: true, headers: loaded.df.columns.map((c) => c.name), records: frameToRecords(loaded.df) };
  } finally {
    await engine.close().catch(() => {});
  }
}

export async function computeLiveResultsWithoutPage(projectId: string, doc: ResultsDocument, slotDatasetId: string | undefined, options: LiveResultsOptions = {}): Promise<LiveResults> {
  const notes: string[] = [];
  let results: DashboardChartResults | null = null;
  await ensureDatasetStoreLoaded(projectId);
  const state = useDatasetStore.getState();

  if (slotDatasetId && options.includeSlot !== false) {
    const dataset = state.datasets[slotDatasetId];
    const versionId = loadDatasetPins(projectId)[slotDatasetId] ?? dataset?.currentVersionId;
    if (!dataset || !versionId) {
      notes.push("The dataset the refresh fed no longer exists.");
    } else if (state.versions[versionId]?.databaseRef && state.versions[versionId]?.databaseRef?.mode !== "snapshot") {
      // A table kept in a database: handled below, with the others.
    } else {
      const read = await (options.readRows ?? readRowsWithEngine)(projectId, slotDatasetId, versionId);
      if (read.ok) results = computeResultsForDataset(doc, slotDatasetId, { name: dataset.name, headers: read.headers, rows: [], records: read.records as never });
      else notes.push(`"${dataset.name}": ${read.message}`);
    }
  }

  const getToken = options.getToken ?? defaultToken;
  const aggregate = options.aggregate ?? databaseAggregateFor(getToken);
  const live = await liveDatabaseSources(projectId, doc, getToken);
  for (const problem of live.problems) notes.push(`"${problem.name}": ${problem.reason}`);
  for (const source of live.sources) {
    const more = await computeDatabaseResults(doc, source, aggregate);
    results = results ? mergeResults(results, more) : more;
  }
  return { results, notes };
}
