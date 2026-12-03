// The runs a person removed from a project, so that looking in the project folder again does not bring them back.
//
// The folder is the source of truth for runs made elsewhere: a run that is in `dlway/runs/` and not in the Studio is a run to import. Removing the Studio's
// record of one is therefore not enough, the next look would import it again. So removing a record of a run that came from the folder remembers its id here,
// and the import skips it. The Runs tab offers to bring them back. Kept in the browser next to the project's other records; it has no dependencies so the
// project store can call it.

/** The id of the run a record came from in the project folder: kept as `portableRunId`, or, on a record from before that was kept, the folder's name. */
export function portableRunIdOf(metadata: Record<string, unknown> | null | undefined): string | null {
  if (typeof metadata?.portableRunId === "string") return metadata.portableRunId;
  const path = metadata?.portableRunPath;
  return typeof path === "string" ? (path.split("/").filter(Boolean).pop() ?? null) : null;
}

const key = (projectId: string) => `studio:dismissedRuns:${projectId}`;

export function dismissedRunIds(projectId: string): Set<string> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(key(projectId));
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function write(projectId: string, ids: Set<string>): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (ids.size === 0) localStorage.removeItem(key(projectId));
    else localStorage.setItem(key(projectId), JSON.stringify([...ids].sort()));
  } catch {
    // Storage can be unavailable (a private window): the run may come back, which is the safe way to be wrong.
  }
}

export function dismissRun(projectId: string, runId: string): void {
  const ids = dismissedRunIds(projectId);
  ids.add(runId);
  write(projectId, ids);
}

/** Forgets every removed run, so the next look imports them again. Returns how many there were. */
export function undismissRuns(projectId: string): number {
  const ids = dismissedRunIds(projectId);
  write(projectId, new Set());
  return ids.size;
}
