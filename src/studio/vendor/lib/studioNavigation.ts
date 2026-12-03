// A small hand-off for "open this other Studio view" from inside one view (a pipeline's finished
// package opening Deployment, say). The target view may not be mounted yet — Studio mounts views on
// first visit — so the request is kept here until that view reads it on mount, and an event covers
// the already-mounted case. Same shape as the "open the job centre" request in lib/jobs/notify.ts.

import { getActiveProjectId } from "@/lib/project-store";

export const OPEN_VIEW_EVENT = "dlway:open-view";

export interface OpenViewRequest {
  /** A sidebar view id, e.g. "deploy". */
  view: string;
  /** Which tab inside that view to show. */
  tab?: string;
  /** What inside that view to open, as the view defines it (Pipelines: `definitionId`, optionally `runId`; Data Hub: `datasetId`). */
  target?: Record<string, string>;
  /** Anything else the view needs to act on the request (Pipelines: a step to add). Typed by whoever sends and reads it. */
  payload?: unknown;
  /** Search requests are scoped so a lazy view cannot consume a previous project's destination. */
  projectId?: string;
  requestToken?: number;
}

let pending: OpenViewRequest | null = null;

export function requestOpenView(request: OpenViewRequest): void {
  pending = request;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<OpenViewRequest>(OPEN_VIEW_EVENT, { detail: request }));
}

/** The pending request for `view`, once; null when there is none or it is for another view. */
export function consumeOpenViewRequest(view: string): OpenViewRequest | null {
  if (pending?.projectId && pending.projectId !== getActiveProjectId()) pending = null;
  if (pending?.view !== view) return null;
  const request = pending;
  pending = null;
  return request;
}

/** The pending request for `view`, left in place. For a view that reads it while rendering: a render can
 *  be thrown away and made again (a view that loads lazily is), and taking the request then would lose
 *  it. The view clears it with `consumeOpenViewRequest` once it has mounted. */
export function peekOpenViewRequest(view: string): OpenViewRequest | null {
  if (pending?.projectId && pending.projectId !== getActiveProjectId()) pending = null;
  return pending?.view === view ? pending : null;
}
