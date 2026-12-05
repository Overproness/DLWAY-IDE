// Desktop override of lib/repro/capsule/git.ts (docs/mvs/modules/22-code-search-git.md M-CD-1). The web reads its
// own repository in IndexedDB; on the desktop a run records the project folder's real git state: the commit, the
// branch and whether anything outside DLWAY's own `.dlway/` is uncommitted (Rust: domain/vcs/git.rs). Null when the
// folder is not a repository; never a reason to fail a run.

import { invoke } from "@tauri-apps/api/core";
import type { Capsule } from "@/lib/repro/capsule/schema";
import { hostIde } from "../../../../bridge";

export async function readProjectGit(): Promise<Capsule["project"]["git"]> {
  const root = hostIde()?.getWorkspaceRoot();
  if (!root) return null;
  try {
    const state = await invoke<{ head: string; branch: string | null; dirty: boolean } | null>("git_project_state", { path: root });
    return state ? { head: state.head, dirty: state.dirty, branch: state.branch } : null;
  } catch {
    return null;
  }
}
