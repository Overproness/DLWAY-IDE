// Finding datasets whose files were deleted from the person's computer, and putting them in Trash.
//
// Two kinds of file sit outside the browser:
//   - the file a dataset was imported from, when the browser gave us a handle to it
//     (lib/dataHub/sourceLinks.ts), and
//   - the archive bundle of a dataset archived to disk (lib/dataHub/bundle/archive.ts), which is
//     the only copy of its bytes.
// When either is found gone the dataset goes to Trash, not away: Trash is the soft delete Data Hub
// already has, so nothing is lost if the folder was only moved, and the library and every module
// stop offering a dataset whose data isn't there any more.
//
// Checks never prompt (see lib/studio/folderWatch.ts): a file whose permission isn't granted is
// "unknown" and left alone.

import { getDiskHandle } from "@/lib/idb/diskHandles";
import { probeDirectory, probeFile, probePath, watchHandle, type FolderWatch } from "@/lib/studio/folderWatch";
import { useDatasetStore } from "./store/datasetStore";
import { listDatasetSources } from "./sourceLinks";
import type { Dataset } from "./model/types";

export interface MissingDataset {
  id: string;
  name: string;
  reason: NonNullable<Dataset["deletedReason"]>;
}

/** Datasets the person put back after being told their file was gone; not checked again this session. */
const restoredAnyway = new Set<string>();

export function ignoreMissingFilesFor(datasetId: string): void {
  restoredAnyway.add(datasetId);
}

/** The active project's datasets whose backing file no longer exists. */
export async function findDatasetsWithMissingFiles(projectId: string): Promise<MissingDataset[]> {
  const { datasets, datasetOrder, projectId: loadedFor } = useDatasetStore.getState();
  // The store holds one project's datasets at a time; don't judge another project's by these.
  if (loadedFor !== projectId) return [];
  const live = datasetOrder.map((id) => datasets[id]).filter((d): d is Dataset => !!d && !d.deletedAt && !restoredAnyway.has(d.id));
  if (live.length === 0) return [];

  const missing: MissingDataset[] = [];

  const sources = await listDatasetSources(projectId).catch(() => new Map<string, FileSystemFileHandle>());
  for (const dataset of live) {
    const handle = sources.get(dataset.id);
    if (!handle || dataset.archive) continue;
    if ((await probeFile(handle)) === "missing") missing.push({ id: dataset.id, name: dataset.name, reason: "source-missing" });
  }

  const archived = live.filter((d) => d.archive);
  if (archived.length > 0) {
    const folder = await getDiskHandle(projectId).catch(() => null);
    // A project folder that is itself gone is the project watcher's business, not forty missing bundles.
    if (folder && (await probeDirectory(folder)) === "present") {
      for (const dataset of archived) {
        if ((await probePath(folder, dataset.archive!.bundlePath)) === "missing") {
          missing.push({ id: dataset.id, name: dataset.name, reason: "archive-missing" });
        }
      }
    }
  }
  return missing;
}

/** Moves datasets with missing files to Trash. Returns what it moved. */
export async function trashDatasetsWithMissingFiles(projectId: string): Promise<MissingDataset[]> {
  const missing = await findDatasetsWithMissingFiles(projectId);
  const store = useDatasetStore.getState();
  for (const dataset of missing) {
    if (useDatasetStore.getState().projectId !== projectId) return [];
    await store.trashDataset(dataset.id, dataset.reason);
  }
  return missing;
}

const MAX_OBSERVED_SOURCES = 50;

/**
 * Asks the browser to report changes to this project's dataset files, where it can. Anything past
 * the cap, or in a browser without FileSystemObserver, is only seen by the checks Studio makes on
 * navigation.
 */
export async function watchDatasetFiles(projectId: string, onChange: () => void): Promise<() => void> {
  const watches: FolderWatch[] = [];
  const sources = await listDatasetSources(projectId).catch(() => new Map<string, FileSystemFileHandle>());
  for (const handle of [...sources.values()].slice(0, MAX_OBSERVED_SOURCES)) {
    watches.push(await watchHandle(handle, onChange));
  }
  const folder = await getDiskHandle(projectId).catch(() => null);
  if (folder && (await probeDirectory(folder)) === "present") {
    try {
      // Archive bundles live in one folder; watch it rather than the whole project tree.
      const archiveDir = await (await folder.getDirectoryHandle(".dlway")).getDirectoryHandle("archive");
      watches.push(await watchHandle(archiveDir, onChange));
    } catch {
      /* nothing archived to disk yet */
    }
  }
  return () => watches.forEach((w) => w.stop());
}
