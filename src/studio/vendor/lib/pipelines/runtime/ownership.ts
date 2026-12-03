// Fencing-token-based run ownership, built ON TOP OF (zero modifications to) lib/tabLock.ts and
// lib/project-store.ts's existing exports — tabLock.ts has no fencing/generation concept today
// (confirmed: just a 3-value leader/blocked/acquiring state), so this layer adds the increasing
// token plan §9.6 calls for ("add durable run ownership with an increasing fencing token. A late
// result from an expired owner must not commit"). The token is stored in the existing generic `kv`
// store — no new IDB store needed, one row per project.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getActiveProjectId, getProjectLockState, subscribeProjectLock } from "@/lib/project-store";

interface FencingRow {
  key: string;
  value: number;
}

let sessionId: string | null = null;

/** This tab's identity for PipelineRun.leaseOwner — stable for the life of the module, i.e. the
 *  tab/session, not persisted (a reload is a new session by design). */
export function getSessionId(): string {
  if (!sessionId) {
    sessionId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `sess_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
  return sessionId;
}

let cachedToken: { projectId: string; token: number } | null = null;

export type GetRunOwnerTokenResult = { ok: true; token: number } | { ok: false; reason: "project-not-active" | "not-leader" };

/** Mints (once per leadership term, then cached) or returns the current fencing token for
 *  `projectId`. Fails unless this tab both has `projectId` as its active project AND holds
 *  project leadership — a fencing token identifies a leadership *term*, not a per-run nonce, so
 *  admitting a second run under the same still-held leadership reuses the same token. */
export async function getRunOwnerToken(projectId: string): Promise<GetRunOwnerTokenResult> {
  if (getActiveProjectId() !== projectId) return { ok: false, reason: "project-not-active" };
  if (getProjectLockState() !== "leader") return { ok: false, reason: "not-leader" };

  if (cachedToken && cachedToken.projectId === projectId) {
    return { ok: true, token: cachedToken.token };
  }

  const db = await openStudioDb();
  const key = `pipelineFencing:${projectId}`;
  const row = await idbGet<FencingRow>(db, "kv", key);
  const next = (row?.value ?? 0) + 1;
  await idbPut(db, "kv", { key, value: next });
  cachedToken = { projectId, token: next };
  return { ok: true, token: next };
}

/** Fires `onLost` the moment this tab no longer both owns `projectId` as active AND holds
 *  leadership for it — a takeover by another tab, or switching away from `projectId` entirely,
 *  both count. Invalidates the cached token first so the *next* getRunOwnerToken() call re-mints
 *  rather than handing out a token for a leadership term that's already over. */
export function subscribeLeadershipLoss(projectId: string, onLost: () => void): () => void {
  return subscribeProjectLock((state) => {
    const stillOwns = getActiveProjectId() === projectId && state === "leader";
    if (!stillOwns && cachedToken?.projectId === projectId) {
      cachedToken = null;
      onLost();
    }
  });
}

/** Test-only: clears the cached token and this tab's session id so each test starts fresh. */
export function resetRunOwnershipForTests(): void {
  cachedToken = null;
  sessionId = null;
}
