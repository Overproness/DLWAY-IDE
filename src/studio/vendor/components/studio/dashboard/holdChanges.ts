// dashboard/holdChanges.ts
// Query reduction: a page can hold the changes made to its filters, slicers and parameters until the viewer presses Apply, so a run of picks asks the data one question instead of one per pick. The
// visuals are drawn from the state at the last Apply (the "basis"); the filter pane, the slicers and the parameters show what is picked now. A mark picked in a visual is not held — that is
// an interaction, not a change to a filter — and applies at once (the page can switch those off too: its interaction mode).
import type { CrossFilterState, DashboardPage, DashboardParameter, DashboardWidget, FilterCondition } from "./types";
import { applyViewerState, captureViewerState, type ViewerState } from "./viewerState";

/** The page's filters, slicers and parameters as they are now: what Apply takes as the new basis. */
export function basisOf(page: DashboardPage, globalFilters: readonly FilterCondition[], parameters: readonly DashboardParameter[]): ViewerState {
  return captureViewerState([page], globalFilters, parameters, { chartTypes: {}, bookmarks: [] });
}

export interface HeldView {
  widgets: DashboardWidget[];
  filterConditions: FilterCondition[];
  crossFilter: CrossFilterState | null;
  globalFilters: FilterCondition[];
  parameters: DashboardParameter[];
}

/** The page as the visuals' data should see it: filters, slicer picks and parameters as they were at the last Apply; the visual picked in is as it is now. */
export function heldView(
  widgets: readonly DashboardWidget[],
  page: DashboardPage,
  globalFilters: readonly FilterCondition[],
  parameters: readonly DashboardParameter[],
  basis: ViewerState,
): HeldView {
  const applied = applyViewerState([page], globalFilters, parameters, basis);
  const slicers = new Map(applied.pages[0].widgets.filter((w) => w.chartType === "slicer").map((w) => [w.id, w]));
  return {
    widgets: widgets.map((w) => {
      const held = w.chartType === "slicer" ? slicers.get(w.id) : undefined;
      return held ? { ...w, sliceSelection: held.sliceSelection, sliceRange: held.sliceRange, sliceRelative: held.sliceRelative } : w;
    }),
    filterConditions: applied.pages[0].filterConditions,
    crossFilter: page.crossFilter,
    globalFilters: applied.globalFilters,
    parameters: applied.parameters,
  };
}

export interface PendingChanges {
  filters: number;
  slicers: number;
  parameters: number;
  total: number;
}

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** How many things were changed since the basis: filters added, removed or edited, slicers whose pick moved, parameters whose value moved. */
export function pendingChanges(page: DashboardPage, globalFilters: readonly FilterCondition[], parameters: readonly DashboardParameter[], basis: ViewerState): PendingChanges {
  const now = basisOf(page, globalFilters, parameters);
  const was = basis.pages[page.id] ?? { conditions: [], slicers: {} };
  const conditions = (list: readonly FilterCondition[]) => new Map(list.map((c) => [c.id, JSON.stringify(c)]));
  const countFilters = (a: readonly FilterCondition[], b: readonly FilterCondition[]) => {
    const before = conditions(a), after = conditions(b);
    let n = 0;
    for (const [id, json] of after) if (before.get(id) !== json) n++;
    for (const id of before.keys()) if (!after.has(id)) n++;
    return n;
  };
  const filters = countFilters(was.conditions, now.pages[page.id].conditions) + countFilters(basis.global, now.global);
  const slicerIds = new Set([...Object.keys(was.slicers), ...Object.keys(now.pages[page.id].slicers)]);
  let slicers = 0;
  for (const id of slicerIds) if (differs(was.slicers[id], now.pages[page.id].slicers[id])) slicers++;
  const parameterIds = new Set([...Object.keys(basis.parameters), ...Object.keys(now.parameters)]);
  let changed = 0;
  for (const id of parameterIds) if (differs(basis.parameters[id], now.parameters[id])) changed++;
  return { filters, slicers, parameters: changed, total: filters + slicers + changed };
}

/** What the Apply button says: "Apply (3)". */
export function applyLabel(pending: PendingChanges): string {
  return pending.total > 0 ? `Apply (${pending.total})` : "Apply";
}
