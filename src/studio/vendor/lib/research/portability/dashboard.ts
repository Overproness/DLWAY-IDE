import { currentDashboardDocument, loadDatasetPins, DASHBOARD_ASSET_ID, acceptExternalDashboard } from '@/lib/dashboard-store';
import { computeTreeId } from '@/lib/dataHub/model/types';
import { getAsset, loadProject, commitProjectBatch, flushPendingProjectWrites } from '@/lib/project-store';
import { useDatasetStore } from '@/lib/dataHub/store/datasetStore';
import { getBlobByHash, putBlob } from '@/lib/dataHub/storage/opfs';
import { sha256, newId } from '../hash';
import type { DashboardDocument } from '@/lib/dashboard-store';
import type { Dataset, DatasetVersion, DatasetAsset } from '@/lib/dataHub/model/types';
import { strToU8, strFromU8 } from 'fflate';
type Entry = { dataset: Dataset; version: DatasetVersion; assets: (DatasetAsset & { portableBlob?: string; rawHash?: string })[] };
export async function exportDashboard(projectId: string, files: Record<string, Uint8Array>) {
  const document = currentDashboardDocument(projectId); if (!document) return;
  await useDatasetStore.getState().load(projectId);
  const store = useDatasetStore.getState(), entries: Entry[] = [];
  for (const datasetId of new Set(document.pages.flatMap(page => page.widgets.map(widget => widget.datasetId).filter((id): id is string => !!id)))) {
    const dataset = store.datasets[datasetId]; if (!dataset) throw new Error('Chart dataset is unavailable for export: ' + datasetId);
    const versions = await store.loadVersionHistory(datasetId), version = versions.find(version => version.id === (loadDatasetPins(projectId)[datasetId] ?? dataset.currentVersionId)); if (!version) throw new Error('Pinned chart dataset version is unavailable: ' + datasetId);
    const assets: Entry['assets'] = [];
    for (const asset of await store.listAllAssets(version.treeId)) {
      if (asset.remote || asset.parquet || asset.rowIndex) throw new Error('Export requires materialized local chart datasets: ' + dataset.name);
      if (!asset.blob) { assets.push(asset); continue; }
      const blob = await getBlobByHash(projectId, asset.blob.hash); if (!blob) throw new Error('Chart dataset bytes are unavailable: ' + dataset.name);
      const bytes = new Uint8Array(await blob.arrayBuffer()), rawHash = await sha256(bytes), path = 'research/chart-data/' + rawHash + '.bin';
      files[path] = bytes; assets.push({ ...asset, portableBlob: path, rawHash });
    }
    entries.push({ dataset, version, assets });
  }
  files['research/dashboard.json'] = strToU8(JSON.stringify({ schemaVersion: 1, document, suppressedPages: getAsset(DASHBOARD_ASSET_ID, projectId)?.metadata.researchSuppressedPages ?? [], suppressedWidgets: getAsset(DASHBOARD_ASSET_ID, projectId)?.metadata.researchSuppressedWidgets ?? [], entries }));
}
export async function validateDashboardArchive(files: Record<string, Uint8Array>): Promise<void> {
  if (!files['research/dashboard.json']) return;
  const data = JSON.parse(strFromU8(files['research/dashboard.json']));
  if (data.schemaVersion !== 1 || !Array.isArray(data.document?.pages) || !Array.isArray(data.entries) || data.entries.length > 1000) throw new Error('Invalid portable Dashboard.');
  for (const entry of data.entries as Entry[]) {
    if (!entry.dataset.id || entry.version.datasetId !== entry.dataset.id || !Array.isArray(entry.assets) || entry.assets.some(asset => asset.treeId !== entry.version.treeId)) throw new Error('Invalid portable dataset identity.');
    for (const asset of entry.assets) if (asset.blob && (!asset.portableBlob || !files[asset.portableBlob] || await sha256(files[asset.portableBlob]) !== asset.rawHash || files[asset.portableBlob].length !== asset.blob.size)) throw new Error('Chart dataset checksum mismatch.');
  }
}
export async function importDashboard(projectId: string, files: Record<string, Uint8Array>, runIds: Map<string, string>, specHashes: Map<string, string>, sessionId: string) {
  if (!files['research/dashboard.json']) return;
  await validateDashboardArchive(files);
  const data = JSON.parse(strFromU8(files['research/dashboard.json'])), datasets = new Map<string, string>();
  const store = useDatasetStore.getState();
  for (const entry of data.entries as Entry[]) {
    const id = newId('research-data'), versionId = newId('version');
    datasets.set(entry.dataset.id, id);
    const assets: DatasetAsset[] = [];
    for (const original of entry.assets) {
      const { portableBlob, ...asset } = original; delete asset.rawHash;
      const blob = portableBlob ? await putBlob(projectId, new Blob([new Uint8Array(files[portableBlob]).buffer], { type: asset.blob?.contentType })) : null;
      assets.push({ ...asset, blob: blob ? { hash: blob.hash, size: blob.size, contentType: asset.blob?.contentType } : null });
    }
    const treeId = computeTreeId(assets.filter(asset => asset.blob).map(asset => ({ path: asset.path, blobHash: asset.blob!.hash })));
    assets.forEach(asset => { asset.treeId = treeId; });
    await store.importDatasetRecords({ dataset: { ...entry.dataset, id, projectId, currentVersionId: versionId, pinnedVersionId: versionId, versionCount: 1 }, versions: [{ ...entry.version, id: versionId, datasetId: id, projectId, treeId, parentVersionId: null }], assets });
  }
  const remap = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (datasets.has(value)) return datasets.get(value);
      if (specHashes.has(value)) return specHashes.get(value);
      for (const [old, next] of runIds) if (value.includes(old)) return value.replaceAll(old, next);
      return value;
    }
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, key === 'sessionId' ? sessionId : remap(child)]));
    return value;
  };
  const restored = remap(data.document) as DashboardDocument;
  const baseline = currentDashboardDocument(projectId);
  const document = baseline ? { ...baseline, pages: [...baseline.pages, ...restored.pages.map(page => ({ ...page, id: page.id.startsWith('research-results-') ? page.id : newId('page') }))] } : restored;
  await flushPendingProjectWrites(); const project = loadProject(projectId); if (!project) throw new Error('Destination project was removed.');
  await commitProjectBatch(projectId, project.updatedAt, [{ id: DASHBOARD_ASSET_ID, type: 'visualReport', name: 'Dashboard', module: 'visuals', status: 'ready', metadata: { document, researchSuppressedPages: remap(data.suppressedPages), researchSuppressedWidgets: remap(data.suppressedWidgets) } }]);
  acceptExternalDashboard(projectId, document, baseline);
}
