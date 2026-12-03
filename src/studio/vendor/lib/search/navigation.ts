import { getActiveProjectId } from "@/lib/project-store";
import { requestOpenView } from "@/lib/studioNavigation";
import type { SearchDestination } from "./types";

let token = 0;
export const SEARCH_REVEAL_EVENT = "studio:searchReveal";
export interface SearchReveal { destination: SearchDestination; token: number; projectId: string | null }
let pending: SearchReveal | null = null;

/** Reads the active project solely to guard navigation; it never reads or indexes its content. */
export async function revealSearchDestination(destination: SearchDestination): Promise<boolean> {
  if (destination.action === "studio-agent") {
    window.dispatchEvent(new CustomEvent("studio:openAgent", { detail: {} }));
    return true;
  }
  const projectId = getActiveProjectId();
  if (!projectId && !["settings", "projects"].includes(destination.view)) {
    requestOpenView({ view: "projects" });
    throw new Error("Open a project to use this feature.");
  }
  pending = { destination, token: ++token, projectId };
  const target = Object.fromEntries(Object.entries(destination).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  requestOpenView({ view: destination.view, tab: destination.section, target, projectId: projectId ?? undefined, requestToken: token });
  window.dispatchEvent(new CustomEvent(SEARCH_REVEAL_EVENT));
  return true;
}

export function pendingSearchReveal(): SearchReveal | null {
  if (pending && pending.projectId !== getActiveProjectId()) pending = null;
  return pending;
}
export function acknowledgeSearchReveal(request: SearchReveal): void { if (pending?.token === request.token) pending = null; }
