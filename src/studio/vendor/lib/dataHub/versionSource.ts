// Reading a dataset at a version other than its current one, for the readers of the flat
// DataSource shape (Model Builder's training).
//
// The Studio's data registry (model/legacyDataRegistry.ts) holds ONE source per dataset: its current
// version. Anything that wants "the dataset as it was at v2" — to train a model on it, say, without
// promoting v2 and changing it for the whole project — reads that version here instead. Reads only;
// nothing in the dataset, its versions or the project is changed.

import { createEngine } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataSource } from "@/lib/dataHub/types";
import type { DatasetVersion } from "./model/types";
import { datasetToDataSource } from "./model/toLegacyDataSource";
import { syncedRowsCache } from "./model/legacyDataRegistry";
import { useDatasetStore } from "./store/datasetStore";

export interface DatasetVersionChoice {
  id: string;
  versionNumber: number;
  label?: string;
  createdAt: number;
  createdBy: DatasetVersion["createdBy"];
  rows: number | null;
  columns: number | null;
  /** The version the rest of the Studio sees for this dataset. */
  current: boolean;
  /** Pinned for training in Data Hub (a fact Data Hub stores; choosing a version here doesn't depend on it). */
  pinned: boolean;
}

/** Every version of a dataset that can be read, newest first. Empty when the dataset store is not on that project. */
export async function listDatasetVersions(projectId: string, datasetId: string): Promise<DatasetVersionChoice[]> {
  const store = useDatasetStore.getState();
  if (store.projectId !== projectId) return [];
  const dataset = store.datasets[datasetId];
  if (!dataset) return [];
  const history = await store.loadVersionHistory(datasetId);
  return history
    .filter((version) => version.status === "ready")
    .map((version) => ({
      id: version.id,
      versionNumber: version.versionNumber,
      label: version.label,
      createdAt: version.createdAt,
      createdBy: version.createdBy,
      rows: version.stats.rowCount,
      columns: version.stats.columnCount,
      current: version.id === dataset.currentVersionId,
      pinned: version.id === dataset.pinnedVersionId,
    }));
}

/** The dataset as it was at `versionId`, as the flat DataSource the training code reads. Null when the
 *  version cannot be read (gone, still building, too large to hold as rows, its bytes missing).
 *  `using` is an engine the caller already has open: it is read with and left open. */
export async function readDatasetVersionSource(projectId: string, datasetId: string, versionId: string, using?: EngineHandle): Promise<DataSource | null> {
  const store = useDatasetStore.getState();
  if (store.projectId !== projectId) return null;
  const dataset = store.datasets[datasetId];
  if (!dataset || dataset.deletedAt || dataset.archive) return null;
  const version = (await store.loadVersionHistory(datasetId)).find((candidate) => candidate.id === versionId);
  if (!version || version.status !== "ready") return null;

  let engine: EngineHandle | null = null;
  let failed = false;
  // Created only if the version's bytes need parsing, and closed as soon as the read is done.
  const getEngine = async (): Promise<EngineHandle | null> => {
    if (using) return using;
    if (engine) return engine;
    if (failed) return null;
    try {
      engine = await createEngine();
      return engine;
    } catch {
      failed = true;
      return null;
    }
  };
  try {
    // A version the Data Hub already read (the current one, usually) is not parsed again: on a wide table that took seconds. A caller that
    // brings its own engine reads with it.
    return await datasetToDataSource(dataset, version, getEngine, using ? undefined : syncedRowsCache(projectId));
  } finally {
    await (engine as EngineHandle | null)?.close().catch(() => {});
  }
}
