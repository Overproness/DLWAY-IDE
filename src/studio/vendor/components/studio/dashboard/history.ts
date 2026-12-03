// dashboard/history.ts
// Undo and redo for what is built on the canvas, and the named versions of a dashboard. An edit is a change to the design of the pages — a visual added, moved, resized or set up differently,
// a filter added — not what a viewer sets by looking (a mark picked, a slicer moved, a level drilled into, a row opened), which is never undone here. A run of changes close together (dragging a
// visual) is one step.
import type { DashboardBookmark, DashboardPage, DashboardParameter, DashboardStory, FilterCondition } from "./types";

export interface DesignHistory {
  /** The pages as they were before each edit, oldest first. */
  past: DashboardPage[][];
  /** The pages undone, most recently undone last. */
  future: DashboardPage[][];
}

export const emptyHistory: DesignHistory = { past: [], future: [] };
/** How many steps are kept. */
export const HISTORY_LIMIT = 100;
/** Changes closer together than this (milliseconds) are one step. */
export const BURST_MS = 500;

/** The design of the pages as text: equal while only what a viewer sets by looking changes. */
export function designOf(pages: readonly DashboardPage[]): string {
  return JSON.stringify(
    pages.map((p) => ({
      ...p,
      crossFilter: null,
      widgets: p.widgets.map((w) => ({ ...w, sliceSelection: undefined, sliceRange: undefined, sliceRelative: undefined, drillPath: undefined, expandedRows: undefined })),
    })),
  );
}

/** The history after an edit: the pages as they were before it become a step to go back to — unless the last edit was moments ago, when the step already there covers this one too. */
export function recordEdit(history: DesignHistory, before: DashboardPage[], lastEditAt: number | null, now: number): DesignHistory {
  if (lastEditAt !== null && now - lastEditAt < BURST_MS && history.past.length > 0) return { past: history.past, future: [] };
  return { past: [...history.past, before].slice(-HISTORY_LIMIT), future: [] };
}

export const canUndo = (h: DesignHistory): boolean => h.past.length > 0;
export const canRedo = (h: DesignHistory): boolean => h.future.length > 0;

/** One step back: the pages as they were, and the history that remembers where to come forward to. Null when there is nothing to undo. */
export function undoEdit(history: DesignHistory, current: DashboardPage[]): { pages: DashboardPage[]; history: DesignHistory } | null {
  if (history.past.length === 0) return null;
  const pages = history.past[history.past.length - 1];
  return { pages, history: { past: history.past.slice(0, -1), future: [...history.future, current] } };
}

/** One step forward again. */
export function redoEdit(history: DesignHistory, current: DashboardPage[]): { pages: DashboardPage[]; history: DesignHistory } | null {
  if (history.future.length === 0) return null;
  const pages = history.future[history.future.length - 1];
  return { pages, history: { past: [...history.past, current].slice(-HISTORY_LIMIT), future: history.future.slice(0, -1) } };
}

// ── named versions ────────────────────────────────────────────────────────────────────────────

/** What a version keeps of the dashboard: the pages, and what belongs to the dashboard rather than to a viewer. */
export interface VersionSnapshot {
  pages: DashboardPage[];
  activePageId: string;
  globalFilters: FilterCondition[];
  bookmarks: DashboardBookmark[];
  stories: DashboardStory[];
  parameters: DashboardParameter[];
}

export interface DashboardVersion {
  id: string;
  name: string;
  /** When it was taken (milliseconds since 1970). */
  at: number;
  /** Taken by the dashboard itself (before a restore), not named by a person. */
  auto?: boolean;
  snapshot: VersionSnapshot;
  /** A branch: the name it was started under, and the dashboard it was started from, which is what a merge back is measured against. */
  branch?: string;
  base?: VersionSnapshot;
}

/** What a branch is merged against: the dashboard it started from, the one now, and the branch. The page that is open is not part of the design, so it is left out. */
export function snapshotsToMerge(base: VersionSnapshot, current: VersionSnapshot, branch: VersionSnapshot): [Omit<VersionSnapshot, "activePageId">, Omit<VersionSnapshot, "activePageId">, Omit<VersionSnapshot, "activePageId">] {
  const strip = ({ activePageId: _a, ...rest }: VersionSnapshot) => (void _a, rest);
  return [strip(base), strip(current), strip(branch)];
}

/** How many versions are kept in the dashboard. */
export const VERSION_LIMIT = 20;

/** The versions with a new one first. Over the limit, the oldest of the automatic ones go first, then the oldest of all. */
export function addVersion(versions: readonly DashboardVersion[], version: DashboardVersion): DashboardVersion[] {
  const next = [version, ...versions];
  while (next.length > VERSION_LIMIT) {
    const autoAt = [...next].reverse().findIndex((v) => v.auto);
    next.splice(autoAt >= 0 ? next.length - 1 - autoAt : next.length - 1, 1);
  }
  return next;
}

export const removeVersion = (versions: readonly DashboardVersion[], id: string): DashboardVersion[] => versions.filter((v) => v.id !== id);
