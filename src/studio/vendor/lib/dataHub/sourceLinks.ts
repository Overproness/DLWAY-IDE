// The file on the person's computer a dataset was imported from, when the browser handed over a
// handle to it (the "Open files" picker in Chromium). Browser-only imports — drag and drop, the
// plain file input — carry no handle, so there is nothing to watch for those; the dataset is a
// copy, and the copy is all there is.
//
// The handle is kept in the same IndexedDB `kv` store as project folder handles
// (lib/idb/diskHandles.ts). Holding one grants nothing: reading it after a restart still needs the
// person's permission, so checks here only ever *query* permission and never prompt.

import { del as idbDel, get as idbGet, getAll as idbGetAll, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";

/** Fired on `window` when a dataset gains a source file, so the folder watcher can start observing it. */
export const DATASET_SOURCES_CHANGED_EVENT = "studio:datasetSourcesChanged";

interface SourceLinkRow {
  key: string;
  projectId: string;
  datasetId: string;
  value: FileSystemFileHandle;
}

const PREFIX = "datasetSource:";

function key(projectId: string, datasetId: string): string {
  return `${PREFIX}${projectId}:${datasetId}`;
}

export async function linkDatasetSource(projectId: string, datasetId: string, handle: FileSystemFileHandle): Promise<void> {
  if (!projectId || !datasetId) return;
  const row: SourceLinkRow = { key: key(projectId, datasetId), projectId, datasetId, value: handle };
  await idbPut(await openStudioDb(), "kv", row);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(DATASET_SOURCES_CHANGED_EVENT));
}

export async function getDatasetSource(projectId: string, datasetId: string): Promise<FileSystemFileHandle | null> {
  const row = await idbGet<SourceLinkRow>(await openStudioDb(), "kv", key(projectId, datasetId));
  return row?.value ?? null;
}

export async function unlinkDatasetSource(projectId: string, datasetId: string): Promise<void> {
  await idbDel(await openStudioDb(), "kv", key(projectId, datasetId));
}

/** Every dataset in the project that has a source file handle, by dataset id. */
export async function listDatasetSources(projectId: string): Promise<Map<string, FileSystemFileHandle>> {
  const prefix = `${PREFIX}${projectId}:`;
  const rows = await idbGetAll<SourceLinkRow>(await openStudioDb(), "kv", IDBKeyRange.bound(prefix, `${prefix}￿`));
  return new Map(rows.map((row) => [row.datasetId, row.value]));
}

/** Forgets every source file handle a project holds — used when the project itself is deleted. */
export async function unlinkAllDatasetSources(projectId: string): Promise<void> {
  const db = await openStudioDb();
  const prefix = `${PREFIX}${projectId}:`;
  const rows = await idbGetAll<SourceLinkRow>(db, "kv", IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  for (const row of rows) await idbDel(db, "kv", row.key);
}
