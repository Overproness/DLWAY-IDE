// Reading a saved model's weights for a view that is not the Code editor. A model kept in the browser
// is read from browser storage right here; one saved in the project folder can only be read by the
// editor, which holds the folder, so it is asked for and waited for (lib/workspace-store.ts).

import { getActiveProjectId } from "@/lib/project-store";
import { isBrowserModelPath, readBrowserModelArtifact } from "./browserModels";
import type { ModelArtifactFile } from "./modelArtifact";
import { requestModelArtifact, subscribeModelArtifact } from "@/lib/workspace-store";

/** The model at `path`, or null when it cannot be read: it is gone, or the editor did not answer in time. */
export async function readSavedModel(path: string, timeoutMs = 15_000): Promise<ModelArtifactFile | null> {
  if (isBrowserModelPath(path)) return readBrowserModelArtifact(getActiveProjectId(), path);
  return new Promise((resolve) => {
    const finish = (file: ModelArtifactFile | null) => {
      clearTimeout(timer);
      stop();
      resolve(file);
    };
    const stop = subscribeModelArtifact((snapshot) => {
      if (snapshot?.path === path) finish(snapshot.file);
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
    requestModelArtifact(path);
  });
}
