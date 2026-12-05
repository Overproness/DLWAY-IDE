// A project asked for from outside the Code editor: a new one from a template, a saved one, or the one
// in a folder, from the Projects view. The editor is what creates and opens projects, and it is loaded on first need,
// so it may not be there to hear the request. The request waits here until the editor takes it, and
// an event covers the editor that is already mounted (the same shape as lib/studioNavigation.ts).
//
// The Studio shell watches this store too: to have the editor mounted, and to leave the person on
// the view they were sent to while the project is on its way — a new project can wait on the
// browser's folder prompt for as long as the person takes to answer it.

import { useSyncExternalStore } from "react";

export const PROJECT_REQUEST_EVENT = "studio:projectRequest";

/** A folder is already picked when it is asked for: the browser only shows its picker from the click itself. */
export type ProjectRequest = { kind: "new"; template: string; projectName: string } | { kind: "open"; projectId: string; filePath?: string } | { kind: "folder"; directory: FileSystemDirectoryHandle };

/** A request nobody takes is dropped after this long, so the shell is not left waiting on it. */
const UNHEARD_AFTER_MS = 30_000;

let waiting: ProjectRequest | null = null;
/** Requests the editor has taken and not finished with. */
let underway = 0;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

export function requestProject(request: ProjectRequest): void {
  waiting = request;
  changed();
  window.dispatchEvent(new CustomEvent(PROJECT_REQUEST_EVENT));
  window.setTimeout(() => {
    if (waiting !== request) return;
    waiting = null;
    changed();
  }, UNHEARD_AFTER_MS);
}

/** The waiting request, handed over once. Whoever takes it calls `done` when the project is open,
 *  or could not be opened. */
export function takeProjectRequest(): { request: ProjectRequest; done: () => void } | null {
  if (!waiting) return null;
  const request = waiting;
  waiting = null;
  underway++;
  changed();
  let finished = false;
  return {
    request,
    done: () => {
      if (finished) return;
      finished = true;
      underway--;
      changed();
    },
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isActive = (): boolean => waiting !== null || underway > 0;
const never = (): boolean => false;

/** A project has been asked for and is not open yet. */
export function useProjectRequestActive(): boolean {
  return useSyncExternalStore(subscribe, isActive, never);
}
