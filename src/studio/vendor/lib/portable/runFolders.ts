// What the last look at a project folder's `dlway/runs/` found that is not a finished run: runs prepared by an export and not started, runs still going
// somewhere else, runs that stopped halfway, folders that cannot be read. The Runs tab reads this; lib/portable/importRuns.ts (loaded only when a look is
// made) writes it. Kept apart so the tab does not load the code that reads the folder.

import { useSyncExternalStore } from "react";
import type { WaitingRun } from "./read";

export interface RunFoldersState {
  /** When the folder was last looked at, or null. */
  checkedAt: number | null;
  checking: boolean;
  /** Runs that are not finished: prepared, running somewhere, incomplete, or broken. */
  waiting: WaitingRun[];
  /** Finished runs in the folder that were removed from the project, and so were not imported again. */
  dismissed: number;
  /** Why the last look found nothing to read, when it did not. */
  message: string | null;
}

const EMPTY: RunFoldersState = { checkedAt: null, checking: false, waiting: [], dismissed: 0, message: null };
const states = new Map<string, RunFoldersState>();
const listeners = new Set<() => void>();

export function setRunFolders(projectId: string, next: Partial<RunFoldersState>): void {
  states.set(projectId, { ...(states.get(projectId) ?? EMPTY), ...next });
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getRunFolders = (projectId: string | null): RunFoldersState => (projectId ? (states.get(projectId) ?? EMPTY) : EMPTY);

/** What the last look at a project's run folders found, for the Runs tab. */
export function useRunFolders(projectId: string | null): RunFoldersState {
  return useSyncExternalStore(subscribe, () => getRunFolders(projectId), () => EMPTY);
}
