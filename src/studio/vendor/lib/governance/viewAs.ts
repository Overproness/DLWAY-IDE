// lib/governance/viewAs.ts
// "View as": the role a person is looking at the data as. The owner (no role) sees everything; looking as a role shows the data the way that role sees it, masked where a rule hides a column from it.
// The choice is kept in this browser, for the project, and announced so every view can follow it.
export const VIEW_AS_EVENT = "studio:viewAsChanged";
export const OTHERS_ROLE = "Everyone else";

const key = (projectId: string): string => `dlway:view-as:${projectId}`;

export function getViewAs(projectId: string | null | undefined): string | null {
  if (!projectId || typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key(projectId)) || null;
  } catch {
    return null;
  }
}

export function setViewAs(projectId: string | null | undefined, role: string | null): void {
  if (!projectId || typeof localStorage === "undefined") return;
  try {
    if (role) localStorage.setItem(key(projectId), role);
    else localStorage.removeItem(key(projectId));
  } catch {
    /* storage that cannot be written leaves the view as it was */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(VIEW_AS_EVENT, { detail: { projectId, role } }));
}
