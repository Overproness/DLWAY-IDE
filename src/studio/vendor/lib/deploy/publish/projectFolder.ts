// Writing a bundle into the project's own folder, at deploy/<name>/, so the person's source control and CI see it. The Explorer's editor owns the folder
// handle (and is the only writer), so this asks it, the way dataset mirrors and the project manifest are written (components/studio/CodeEditor.tsx, the
// "studio:writeDeployment" case). The destination replaces the folder: what it holds afterwards is exactly the release.

import { getWorkspace } from "@/lib/workspace-store";
import type { BundleFile } from "../bundle/files";
import { safeFileName } from "../targets/html";

export const DEPLOY_FOLDER = "deploy";

/** The folder name a deployment is written under. */
export const folderNameOf = (name: string): string => safeFileName(name);

/** Whether there is a project folder to write into: the editor says so when it has one open. */
export function projectFolderOpen(): boolean {
  return getWorkspace().hasDiskAccess;
}

export interface WrittenFolder {
  /** The path inside the project: "deploy/churn-net". */
  path: string;
}

/** Writes the files into `deploy/<name>/` and says where. Rejects with what went wrong in words. */
export function writeBundleToProjectFolder(projectId: string, name: string, files: BundleFile[], timeoutMs = 60_000): Promise<WrittenFolder> {
  return new Promise<WrittenFolder>((resolve, reject) => {
    if (!projectFolderOpen()) return reject(new Error("No project folder is open. Open one in the Explorer to write the files into it."));
    const timer = setTimeout(() => reject(new Error("The project folder did not answer. Open the Explorer and try again.")), timeoutMs);
    window.dispatchEvent(
      new CustomEvent("studio:writeDeployment", {
        detail: {
          projectId,
          folder: folderNameOf(name),
          files: files.map((f) => ({ path: f.path, blob: new Blob([f.bytes as BlobPart], { type: f.contentType }) })),
          acknowledge: (error?: string, wrote?: string) => {
            clearTimeout(timer);
            if (error) reject(new Error(error));
            else resolve({ path: wrote ?? `${DEPLOY_FOLDER}/${folderNameOf(name)}` });
          },
        },
      }),
    );
  });
}
