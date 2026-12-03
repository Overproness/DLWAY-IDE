"use client";

// Keeps Studio in step with the folders and files it points at on the person's computer: a project
// whose folder was deleted is closed, a dataset whose file was deleted goes to Trash.
//
// Where the browser has FileSystemObserver (Chromium) it reports changes as they happen
// (lib/studio/folderWatch.ts). Everywhere else — and in Chromium too, as a cross-check — the same
// check runs as a probe each time the person switches module or returns to the tab. The probe is
// cheap (one directory listing, one file read per linked dataset), so it is the fallback and the
// backstop in one.

import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { getDiskHandle } from "@/lib/idb/diskHandles";
import { getActiveProjectId, loadSavedProjects, setActiveProjectId, setProjectFolderMissing } from "@/lib/project-store";
import { PROJECT_FOLDER_MISSING_EVENT, probeDirectory, watchHandle, type FolderWatch } from "@/lib/studio/folderWatch";
import { trashDatasetsWithMissingFiles, watchDatasetFiles } from "@/lib/dataHub/sourceWatch";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { DATASET_SOURCES_CHANGED_EVENT } from "@/lib/dataHub/sourceLinks";
import type { StudioView } from "@/lib/studio/views";

/** Closes a project whose folder is gone and says why. The project stays listed, marked, so nothing is lost. */
function closeProjectWithMissingFolder(projectId: string) {
  if (getActiveProjectId() !== projectId) return;
  const name = loadSavedProjects().find((project) => project.id === projectId)?.projectName ?? "This project";
  setProjectFolderMissing(projectId, true);
  // The editor resets like it does for a deleted project; then the project is no longer the open one,
  // which is what locks the modules that need one.
  window.dispatchEvent(new CustomEvent(PROJECT_FOLDER_MISSING_EVENT, { detail: { projectId } }));
  setActiveProjectId(null);
  toast.error(`"${name}" was deleted from your computer`, {
    description: "The project was closed. It's still listed under Projects, where you can open its browser copy or delete it.",
    duration: 10000,
  });
}

function announceTrashedDatasets(names: string[]) {
  if (names.length === 0) return;
  const list = names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
  toast.warning(names.length === 1 ? `"${names[0]}" was deleted from your computer` : `${names.length} datasets were deleted from your computer`, {
    description: `${list} moved to Trash in Data Hub. Restore them from there if you moved the files.`,
    duration: 10000,
  });
}

/** One pass at a time; a change that arrives during one asks for another when it ends. */
let passRunning = false;
let queuedProjectId: string | null = null;

async function checkFolders(projectId: string): Promise<void> {
  if (passRunning) {
    queuedProjectId = projectId;
    return;
  }
  passRunning = true;
  try {
    const folder = await getDiskHandle(projectId).catch(() => null);
    if (folder && (await probeDirectory(folder)) === "missing") {
      closeProjectWithMissingFolder(projectId);
      return;
    }
    const trashed = await trashDatasetsWithMissingFiles(projectId);
    announceTrashedDatasets(trashed.map((dataset) => dataset.name));
  } catch (error) {
    console.warn("Folder check failed:", error);
  } finally {
    passRunning = false;
    if (queuedProjectId) {
      const next = queuedProjectId;
      queuedProjectId = null;
      void checkFolders(next);
    }
  }
}

export function useFolderWatch({ projectId, activeView, enabled }: { projectId: string | null; activeView: StudioView; enabled: boolean }) {
  const check = useCallback(() => {
    if (enabled && projectId) void checkFolders(projectId);
  }, [enabled, projectId]);

  // The probe: every module switch, and whenever the tab comes back into view.
  useEffect(() => {
    check();
  }, [check, activeView]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check]);

  // Datasets load after the project does; check again once they are there.
  useEffect(
    () =>
      useDatasetStore.subscribe((state, previous) => {
        if (state.ready && !previous.ready) check();
      }),
    [check],
  );

  // The observers, where the browser has them. Re-made when the project changes or a dataset gains a source file.
  useEffect(() => {
    if (!enabled || !projectId) return;
    let cancelled = false;
    let stopDatasets: (() => void) | null = null;
    let folderWatch: FolderWatch | null = null;

    const start = async () => {
      stopDatasets?.();
      stopDatasets = null;
      const datasets = await watchDatasetFiles(projectId, () => check());
      if (cancelled) datasets();
      else stopDatasets = datasets;
    };

    void (async () => {
      const folder = await getDiskHandle(projectId).catch(() => null);
      if (cancelled) return;
      // Watching the folder itself (not recursively) is enough to hear it being deleted.
      if (folder) folderWatch = await watchHandle(folder, () => check());
      if (cancelled) folderWatch?.stop();
      await start();
    })();

    const onSourcesChanged = () => void start();
    window.addEventListener(DATASET_SOURCES_CHANGED_EVENT, onSourcesChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(DATASET_SOURCES_CHANGED_EVENT, onSourcesChanged);
      folderWatch?.stop();
      stopDatasets?.();
    };
  }, [enabled, projectId, check]);
}
