import { listSessions, updateSession } from "../repository";

/** New text is new evidence: a specification made from the old text no longer describes this source. */
export async function detachAnalyses(projectId: string, documentId: string): Promise<void> {
  for (const listed of await listSessions(projectId)) {
    if (!listed.assignments.some((assignment) => assignment.documentId === documentId)) continue;
    if (!listed.latestSpecId && listed.state === "draft") continue;
    const detach = { latestSpecId: null, state: "draft" } as const;
    try {
      await updateSession(listed, detach);
    } catch {
      // The session was written to since it was listed; take it as it is now, once.
      const current = (await listSessions(projectId)).find((item) => item.id === listed.id);
      if (current) await updateSession(current, detach);
    }
  }
}
