// The script files of the project, for importing one into a code step. When the Code editor has this project open, the
// files are read from the editor itself — what is on screen, including edits not saved yet, at most half a second behind —
// and the import says which of them had unsaved changes. Otherwise they come from the persisted session copy, which
// is only as fresh as the last time the editor saved it.

import { getActiveProjectId, loadSavedProjects } from "@/lib/project-store";
import { getWorkspace } from "@/lib/workspace-store";
import type { CodeRuntime } from "../ml/codeRun";

const EXTENSIONS: Record<CodeRuntime, RegExp> = {
  javascript: /\.(?:m?js|cjs|ts)$/i,
  python: /\.py$/i,
};

export interface ProjectFiles {
  /** Every text file of the project, by path. */
  contents: Record<string, string>;
  /** Where they were read: the open Code editor, or the persisted session. */
  source: "editor" | "session";
  /** Files whose content differs from what is saved — only known when read from the editor. */
  unsaved: Set<string>;
}

/** The project's files as they are now. */
export function readProjectFilesNow(projectId: string): ProjectFiles {
  const workspace = getWorkspace();
  if (workspace.projectOpened && getActiveProjectId() === projectId && Object.keys(workspace.files).length > 0) {
    const unsaved = new Set(Object.keys(workspace.files).filter((path) => workspace.originals[path] !== workspace.files[path]));
    return { contents: workspace.files, source: "editor", unsaved };
  }
  const session = loadSavedProjects().find((project) => project.id === projectId);
  return { contents: session?.fileContents ?? {}, source: "session", unsaved: new Set() };
}

/** Every text file of the project, by path — empty when the project has no saved session. */
export function readProjectFiles(projectId: string): Record<string, string> {
  return readProjectFilesNow(projectId).contents;
}

/** The project's scripts a step of this runtime can run, sorted by path. Generated and dependency folders are left out. */
export function listProjectScripts(projectId: string, runtime: CodeRuntime): string[] {
  return Object.keys(readProjectFiles(projectId))
    .filter((path) => EXTENSIONS[runtime].test(path) && !/(^|\/)(node_modules|\.git|\.dlway)\//.test(path))
    .sort();
}
