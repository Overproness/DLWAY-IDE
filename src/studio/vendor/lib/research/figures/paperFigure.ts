// "Paper vs. ours" on the Dashboard (M9, §4.3): grouped bars, the paper's number beside what the runs measured, only for the numbers that can be compared. The error bar is the
// dashboard's own, from the rows behind each bar: our seeded runs give one, a single run or the paper's single number does not. The rows are a frozen dataset, so a later run
// makes a new figure rather than changing this one.

import { createDashboardPage, createShelfState, DEFAULT_MARKS, type DashboardPage, type DashboardWidget } from "@/components/studio/dashboard/types";
import { acceptExternalDashboard, currentDashboardDocument, saveDashboardDocument, type DashboardDocument } from "@/lib/dashboard-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { computeTreeId } from "@/lib/dataHub/model/types";
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { fingerprint } from "../hash";
import { assertResearchOwner } from "../repository";
import { comparisonRuns, runMetric, type PaperRow } from "../paper/compare";
import type { ResearchRun, ResearchSpec } from "../types";

export interface PaperFigureRow {
  metric: string;
  source: string;
  value: number;
  run: string;
}

/** The comparable numbers only: the paper's, then one row per run measured. Empty when nothing can be compared. */
export function paperFigureRows(rows: PaperRow[], runs: ResearchRun[]): PaperFigureRow[] {
  const out: PaperFigureRow[] = [];
  for (const { entry, comparison, runIds } of rows) {
    if (comparison.difference === null) continue;
    const metric = `${comparison.paper.name} (${entry.split}${entry.variant ? `, ${entry.variant}` : ""})`;
    out.push({ metric, source: "paper", value: comparison.paper.value, run: "paper" });
    for (const id of runIds) {
      const run = runs.find((r) => r.id === id);
      const measured = run ? runMetric(run, entry) : null;
      if (measured) out.push({ metric, source: "ours", value: measured.value, run: id.slice(-8) });
    }
  }
  return out;
}

const COLUMNS = ["metric", "source", "value", "run"];

export async function publishPaperFigure(spec: ResearchSpec, experimentId: string, rows: PaperFigureRow[], runs: ResearchRun[]): Promise<string> {
  assertResearchOwner(spec.projectId);
  if (!rows.length) throw new Error("No confirmed number can be compared with a run yet, so there is nothing to put side by side.");
  const experiment = spec.experiments.find((e) => e.id === experimentId);
  const group = comparisonRuns(spec, runs, experimentId);
  const hash = (await fingerprint({ rows })).slice(0, 16);
  const datasetId = `research-data-paper-${experimentId}-${hash}`;
  const pageId = `research-paper-${experimentId}-${hash}`;
  await useDatasetStore.getState().load(spec.projectId);
  if (!useDatasetStore.getState().datasets[datasetId]) {
    const versionId = `${datasetId}-v1`, now = Date.now();
    const blob = new Blob([JSON.stringify(rows)], { type: "application/json" });
    const reference = await putBlob(spec.projectId, blob);
    const treeId = computeTreeId([{ path: "measurements.json", blobHash: reference.hash }]);
    await useDatasetStore.getState().importDatasetRecords({
      dataset: { id: datasetId, projectId: spec.projectId, name: `Paper vs. ours · ${experiment?.title ?? experimentId}`, kind: "tabular", origin: "transform", currentVersionId: versionId, versionCount: 1, createdAt: now, updatedAt: now, tags: ["research", "immutable-run"] },
      versions: [{ id: versionId, datasetId, projectId: spec.projectId, versionNumber: 1, createdAt: now, createdBy: "manual", parentVersionId: null, treeId, primaryAssetPath: "measurements.json", stats: { fileCount: 1, totalBytes: blob.size, rowCount: rows.length, columnCount: COLUMNS.length }, status: "ready" }],
      assets: [{ treeId, path: "measurements.json", parentPath: "", name: "measurements.json", nameLower: "measurements.json", kind: "file", role: "primary", formatId: "json", blob: { hash: reference.hash, size: blob.size, contentType: "application/json" }, headers: COLUMNS, rowCount: rows.length, addedAt: now }],
    });
  }
  const shelves = createShelfState();
  shelves.columns = [{ id: "metric", name: "metric", type: "dimension" }];
  shelves.rows = [{ id: "value", name: "value", type: "measure", agg: "avg" }];
  shelves.color = [{ id: "source", name: "source", type: "dimension" }];
  const widget: DashboardWidget = {
    id: `${pageId}-bars`, datasetId, chartType: "column", shelves,
    marks: { ...DEFAULT_MARKS, title: `Paper vs. ours: ${experiment?.title ?? experimentId} (${group.length} run${group.length === 1 ? "" : "s"}; error bars only from repeated runs)`, showLabels: true, showLegend: true, errorBars: { kind: "ci", confidence: 0.95 } },
    x: 0, y: 0, width: 720, height: 380,
  };
  const current = currentDashboardDocument(spec.projectId);
  const doc: DashboardDocument = current ?? { pages: [], activePageId: pageId, globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
  const page: DashboardPage = { ...createDashboardPage(`Paper vs. ours · ${experiment?.title ?? experimentId}`.slice(0, 80)), id: pageId, widgets: [widget] };
  const next = { ...doc, pages: doc.pages.some((p) => p.id === pageId) ? doc.pages : [...doc.pages, page], activePageId: pageId };
  saveDashboardDocument(acceptExternalDashboard(spec.projectId, next, current), spec.projectId);
  return pageId;
}
