// The project's git state for a capsule (M4): the commit the Studio's own repository is at, its branch, and whether anything is uncommitted. Read when a run ends; null when the
// project has no repository, or none can be read (never a reason to fail a run).

import type { Capsule } from "./schema";

export async function readProjectGit(): Promise<Capsule["project"]["git"]> {
  // The repository lives in IndexedDB: nowhere without it (its file system would fail on its own, outside any catch).
  if (typeof indexedDB === "undefined") return null;
  try {
    const { repoExists, getLog, getBranches, getStatuses } = await import("@/lib/git-service");
    if (!(await repoExists())) return null;
    const [log, branches, statuses] = await Promise.all([getLog(1), getBranches(), getStatuses()]);
    if (!log[0]) return null;
    return { head: log[0].oid, dirty: statuses.length > 0, branch: branches.current || null };
  } catch {
    return null;
  }
}
