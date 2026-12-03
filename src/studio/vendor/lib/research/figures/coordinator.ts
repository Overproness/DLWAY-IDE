import { figureMeasurements } from './measurements';
import { assertResearchOwner, listSpecs } from '../repository';
import { fingerprint } from '../hash';
import type { ResearchRun, ResearchSpec } from '../types';
import { currentDashboardDocument, acceptExternalDashboard, writeDashboardToDisk, DASHBOARD_ASSET_ID } from '@/lib/dashboard-store';
import { createDashboardPage, createShelfState, DEFAULT_MARKS, type DashboardWidget } from '@/components/studio/dashboard/types';
import { useDatasetStore } from '@/lib/dataHub/store/datasetStore';
import { computeTreeId } from '@/lib/dataHub/model/types';
import { putBlob } from '@/lib/dataHub/storage/opfs';
import { openStudioDb } from '@/lib/idb/schema';
import { get, put } from '@/lib/idb/db';
import { commitProjectBatch, loadProject, flushPendingProjectWrites, getAsset } from '@/lib/project-store';
import { widgetBaseline, mergeResearchWidget } from './widgetMerge';

export interface FigurePublication { status: 'pending' | 'completed'; statuses?: { figureId: string; status: string; reason?: string; datasetId?: string }[] }
/** The recorded Dashboard publication of a run's figures; absent until publication has started. */
export async function figurePublication(projectId: string, runId: string): Promise<FigurePublication | undefined> { return get<FigurePublication>(await openStudioDb(), 'kv', 'research:figures:' + projectId + ':' + runId); }

/** Retry-safe publication: deterministic datasets/widgets; immutable run pages are never restyled. */
export async function publishRunFigures(spec: ResearchSpec, run: ResearchRun, signal?: AbortSignal) {
  assertResearchOwner(run.projectId);
  if (run.sessionId !== spec.sessionId || run.projectId !== spec.projectId) throw new Error('Result/spec identity mismatch.');
  if (run.specHash !== spec.hash) {
    const frozen = (await listSpecs(run.projectId)).find(item => item.hash === run.specHash);
    if (!frozen || await fingerprint(frozen.experiments) !== await fingerprint(spec.experiments)) throw new Error('The model/configuration changed after this run. Select its frozen specification; figure-only revisions may use existing artifacts.');
  }
  const key = 'research:figures:' + run.projectId + ':' + run.id;
  const db = await openStudioDb();
  const statuses: { figureId: string; status: string; reason?: string; datasetId?: string }[] = [];
  await put(db, 'kv', { key, projectId: run.projectId, runId: run.id, status: 'pending' });
  await useDatasetStore.getState().load(run.projectId);
  const widgets: DashboardWidget[] = [];
  for (const figure of spec.figures.filter(f => f.included)) {
    signal?.throwIfAborted();
    assertResearchOwner(run.projectId);
    const data = figureMeasurements(figure, run);
    if (data.status !== 'ready') { statuses.push({ figureId: figure.id, status: data.status, reason: data.reason }); continue; }
    const dataHash = await fingerprint({ rows: data.rows, columns: data.columns, metric: figure.metric });
    const datasetId = 'research-data-' + run.id + '-' + figure.id + '-' + dataHash.slice(0,16);
    const versionId = datasetId + '-v1', now = Date.now();
    const records = data.rows;
    const blob = new Blob([JSON.stringify(records)], { type: 'application/json' });
    const existing = useDatasetStore.getState().datasets[datasetId];
    if (!existing) {
      const reference = await putBlob(run.projectId, blob);
      const treeId = computeTreeId([{ path: 'measurements.json', blobHash: reference.hash }]);
      await useDatasetStore.getState().importDatasetRecords({
      dataset: { id: datasetId, projectId: run.projectId, name: figure.title + ' · ' + run.id, kind: 'tabular', origin: 'transform', currentVersionId: versionId, versionCount: 1, createdAt: now, updatedAt: now, tags: ['research', 'immutable-run'] },
      versions: [{ id: versionId, datasetId, projectId: run.projectId, versionNumber: 1, createdAt: now, createdBy: 'manual', parentVersionId: null, treeId, primaryAssetPath: 'measurements.json', stats: { fileCount: 1, totalBytes: blob.size, rowCount: records.length, columnCount: data.columns.length }, status: 'ready' }],
      assets: [{ treeId, path: 'measurements.json', parentPath: '', name: 'measurements.json', nameLower: 'measurements.json', kind: 'file', role: 'primary', formatId: 'json', blob: { hash: reference.hash, size: blob.size, contentType: 'application/json' }, headers: data.columns, rowCount: records.length, addedAt: now }],
      });
    }
    const shelves = createShelfState();
    shelves.columns = [{ id: data.columns[0], name: data.columns[0], type: 'dimension' }];
    shelves.rows = data.measures.map(name => ({ id: name, name, type: 'measure', agg: 'avg' }));
    widgets.push({ id: 'research-widget-' + run.id + '-' + figure.id, datasetId, chartType: data.chartType, shelves,
      marks: { ...DEFAULT_MARKS, title: figure.label + ' · ' + figure.title + ' (' + run.mode + ')', xAxisTitle: figure.xLabel, yAxisTitle: figure.yLabel, smoothing: 0, showLabels: data.chartType === 'heatmap', yAxisMin: data.yDomain?.[0], yAxisMax: data.yDomain?.[1], scientific: data.chartType === 'column' ? undefined : { numericX: data.chartType !== 'heatmap', sharedDomain: data.domain, normalization: figure.normalization, classLabels: data.labels, xDomain: data.xDomain, step: data.step } },
      x: widgets.length % 2 * 470, y: Math.floor(widgets.length / 2) * 330, width: 450, height: 310,
      research: { sessionId: spec.sessionId, runId: run.id, figureId: figure.id, specHash: run.specHash, figureSpecHash: spec.hash, dataHash, generatedAt: now },
    });
    widgets.at(-1)!.research!.baseline = widgetBaseline(widgets.at(-1)!);
    statuses.push({ figureId: figure.id, status: 'ready', datasetId });
  }
  await flushPendingProjectWrites(); assertResearchOwner(run.projectId);
  const project = loadProject(run.projectId); if (!project) throw new Error('Project was removed.');
  const current = currentDashboardDocument(run.projectId);
  const pageId = 'research-results-' + run.id;
  const suppressed = getAsset(DASHBOARD_ASSET_ID, run.projectId)?.metadata?.researchSuppressedPages as string[] | undefined;
  const suppressedWidgets = getAsset(DASHBOARD_ASSET_ID, run.projectId)?.metadata?.researchSuppressedWidgets as string[] | undefined;
  const page = { ...createDashboardPage('Research · ' + run.mode + ' · ' + run.id.slice(-8)), id: pageId, widgets };
  const doc = current ?? { pages: [], activePageId: pageId, globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
  if (widgets.length && !suppressed?.includes(pageId)) {
    const existing = doc.pages.find(page => page.id === pageId);
    const generated = widgets.filter(widget => !suppressedWidgets?.includes(widget.id));
    const updated = existing ? { ...existing, widgets: [...existing.widgets.map(widget => { const next = generated.find(item => item.id === widget.id); return next ? mergeResearchWidget(widget, next) : widget; }), ...generated.filter(widget => !existing.widgets.some(item => item.id === widget.id))] } : { ...page, widgets: generated };
    const next = { ...doc, pages: existing ? doc.pages.map(page => page.id === pageId ? updated : page) : [...doc.pages, updated] };
    await commitProjectBatch(run.projectId, project.updatedAt, [
      { id: DASHBOARD_ASSET_ID, type: 'visualReport', name: 'Dashboard', module: 'visuals', status: 'ready', inputs: [run.generationId], metadata: { ...getAsset(DASHBOARD_ASSET_ID, run.projectId)?.metadata, document: next } },
      ...widgets.map(widget => ({ id: widget.id, type: 'researchFigure' as const, name: widget.marks.title || 'Research figure', module: 'research' as const, status: 'ready' as const, inputs: [run.generationId, widget.datasetId!], metadata: { ...widget.research, datasetId: widget.datasetId } })),
    ]);
    const reconciled = acceptExternalDashboard(run.projectId, next, current);
    if (reconciled !== next) {
      const latestProject = loadProject(run.projectId)!;
      await commitProjectBatch(run.projectId, latestProject.updatedAt, [{ id: DASHBOARD_ASSET_ID, type: 'visualReport', name: 'Dashboard', module: 'visuals', status: 'ready', metadata: { ...getAsset(DASHBOARD_ASSET_ID, run.projectId)?.metadata, document: reconciled } }]);
    }
  }
  signal?.throwIfAborted();
  await writeDashboardToDisk(run.projectId);
  await put(db, 'kv', { key, projectId: run.projectId, runId: run.id, status: 'completed', statuses });
  return statuses;
}

async function restoreRunFiguresOnce(spec: ResearchSpec, run: ResearchRun) {
  assertResearchOwner(run.projectId); await flushPendingProjectWrites();
  const project = loadProject(run.projectId), asset = getAsset(DASHBOARD_ASSET_ID, run.projectId);
  if (project && asset) await commitProjectBatch(run.projectId, project.updatedAt, [{ ...asset, metadata: { ...asset.metadata, researchSuppressedPages: ((asset.metadata.researchSuppressedPages ?? []) as string[]).filter(id => id !== 'research-results-' + run.id), researchSuppressedWidgets: ((asset.metadata.researchSuppressedWidgets ?? []) as string[]).filter(id => !id.startsWith('research-widget-' + run.id + '-')) } }]);
  return publishRunFigures(spec, run);
}

export async function restoreRunFigures(spec: ResearchSpec, run: ResearchRun) {
  // Re-read on a bounded retry if a Dashboard autosave races this local write.
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await restoreRunFiguresOnce(spec, run); }
    catch (error) { if (attempt === 2 || !(error instanceof Error) || !error.message.startsWith('FILE_CONFLICT:')) throw error; }
  }
  throw new Error('Figure restoration could not acquire the current project revision.');
}
