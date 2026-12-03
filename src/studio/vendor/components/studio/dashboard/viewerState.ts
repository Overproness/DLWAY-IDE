// dashboard/viewerState.ts
// What belongs to the person looking at a dashboard rather than to the dashboard: the filters, picks, slicer selections and parameter values they set, the bookmarks they keep for
// themselves, the chart types they switched visuals to, and the filters a link carries (?Region=East). It is kept in this browser (there are no accounts), beside the project, and put back
// on top of the dashboard when it is opened. The functions are plain; the store takes the storage to use.
import type { CrossFilterState, DashboardBookmark, DashboardPage, DashboardParameter, DashboardWidget, FilterCondition } from "./types";
import { coerceParameterValue } from "./parameters";

export interface SlicerView {
  selection?: (string | number)[];
  range?: [number, number];
  relative?: DashboardWidget["sliceRelative"];
}

export interface ViewerState {
  version: 1;
  /** The conditions of each page, the cross-filter picked, and the slicers' picks. */
  pages: Record<string, { conditions: FilterCondition[]; crossFilter: CrossFilterState | null; slicers: Record<string, SlicerView> }>;
  /** The conditions that apply to every page or to a dataset. */
  global: FilterCondition[];
  /** Parameter values (a set by its members). */
  parameters: Record<string, number | string | string[]>;
  /** The chart type a viewer switched a visual to. */
  chartTypes: Record<string, string>;
  /** Bookmarks the viewer keeps for themselves. */
  bookmarks: DashboardBookmark[];
}

export const emptyViewerState = (): ViewerState => ({ version: 1, pages: {}, global: [], parameters: {}, chartTypes: {}, bookmarks: [] });

/** What the viewer has set, taken from the dashboard as it is now. */
export function captureViewerState(pages: readonly DashboardPage[], globalFilters: readonly FilterCondition[], parameters: readonly DashboardParameter[], extras: Pick<ViewerState, "chartTypes" | "bookmarks">): ViewerState {
  const state = emptyViewerState();
  for (const p of pages) {
    const slicers: Record<string, SlicerView> = {};
    for (const w of p.widgets) {
      if (w.chartType !== "slicer") continue;
      if ((w.sliceSelection ?? []).length > 0 || w.sliceRange || w.sliceRelative) slicers[w.id] = { selection: w.sliceSelection, range: w.sliceRange, relative: w.sliceRelative };
    }
    state.pages[p.id] = { conditions: p.filterConditions, crossFilter: p.crossFilter, slicers };
  }
  state.global = [...globalFilters];
  for (const p of parameters) state.parameters[p.id] = p.kind === "set" ? [...(p.members ?? [])] : p.currentValue;
  state.chartTypes = { ...extras.chartTypes };
  state.bookmarks = [...extras.bookmarks];
  return state;
}

/** The conditions a viewer ends up with: the author's locked ones stay as the author set them, the rest are the viewer's. A filter the viewer added is kept; one the author added since is not lost. */
export function mergeConditions(author: readonly FilterCondition[], viewer: readonly FilterCondition[] | undefined): FilterCondition[] {
  if (!viewer) return [...author];
  const locked = author.filter((c) => c.locked);
  const lockedIds = new Set(locked.map((c) => c.id));
  return [...locked, ...viewer.filter((c) => !lockedIds.has(c.id))];
}

/** The dashboard with the viewer's state put back on top of it. A page, slicer or parameter the viewer's state does not know is left as the author made it. */
export function applyViewerState(
  pages: readonly DashboardPage[],
  globalFilters: readonly FilterCondition[],
  parameters: readonly DashboardParameter[],
  state: ViewerState | null,
): { pages: DashboardPage[]; globalFilters: FilterCondition[]; parameters: DashboardParameter[] } {
  if (!state) return { pages: [...pages], globalFilters: [...globalFilters], parameters: [...parameters] };
  return {
    pages: pages.map((p) => {
      const saved = state.pages[p.id];
      if (!saved) return p;
      return {
        ...p,
        filterConditions: mergeConditions(p.filterConditions, saved.conditions),
        crossFilter: saved.crossFilter,
        widgets: p.widgets.map((w) => {
          if (w.chartType !== "slicer") return w;
          const s = saved.slicers[w.id];
          return s ? { ...w, sliceSelection: s.selection ?? [], sliceRange: s.range, sliceRelative: s.relative } : { ...w, sliceSelection: [], sliceRange: undefined, sliceRelative: undefined };
        }),
      };
    }),
    globalFilters: mergeConditions(globalFilters, state.global),
    parameters: parameters.map((p) => {
      const v = state.parameters[p.id];
      if (v === undefined) return p;
      if (p.kind === "set") return Array.isArray(v) ? { ...p, members: v } : p;
      return Array.isArray(v) ? p : { ...p, currentValue: coerceParameterValue(p, v) };
    }),
  };
}

/** The visuals with the chart type each viewer chose, where the author allows that type (or the one the visual has). */
export function applyPersonalization(widgets: DashboardWidget[], chartTypes: Readonly<Record<string, string>>): DashboardWidget[] {
  if (Object.keys(chartTypes).length === 0) return widgets;
  return widgets.map((w) => {
    const chosen = chartTypes[w.id];
    return chosen && chosen !== w.chartType && (w.personalizeTypes ?? []).includes(chosen) ? { ...w, chartType: chosen, personalizedFrom: w.chartType } : w;
  });
}

// ── a link that carries filters ───────────────────────────────────────────────────────────────

/** The filters a link asks for: ?Region=East,West, ?filter.Region=East or ?param.Discount=0.1 — fields matched without regard to case, among the fields the data has. The parameters named are returned by name. */
export function filtersFromQuery(search: string, fieldNames: readonly string[], makeId: () => string): { conditions: FilterCondition[]; parameters: Record<string, string> } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const conditions: FilterCondition[] = [];
  const parameters: Record<string, string> = {};
  for (const [rawKey, rawValue] of params) {
    if (rawValue === "") continue;
    const lower = rawKey.toLowerCase();
    if (lower.startsWith("param.")) {
      parameters[rawKey.slice(6)] = rawValue;
      continue;
    }
    const wanted = lower.startsWith("filter.") ? rawKey.slice(7) : rawKey;
    const field = fieldNames.find((f) => f.toLowerCase() === wanted.toLowerCase());
    if (!field) continue;
    conditions.push({ id: makeId(), field, fieldType: "dimension", op: "in", values: rawValue.split(",").map((v) => v.trim()).filter(Boolean), scope: "all_pages" });
  }
  return { conditions, parameters };
}

/** The query string that carries the in-list filters of a dashboard and its parameter values, to put on a link. */
export function queryFromView(conditions: readonly FilterCondition[], parameters: readonly DashboardParameter[]): string {
  const q = new URLSearchParams();
  for (const c of conditions) if (c.op === "in" && (c.values ?? []).length > 0 && !c.hidden) q.set(c.field, (c.values ?? []).join(","));
  for (const p of parameters) if (p.kind !== "set") q.set(`param.${p.name}`, String(p.currentValue));
  return q.toString();
}

/** A parameter set from a link: the value is read the way the parameter reads a typed one. */
export function applyQueryParameters(parameters: readonly DashboardParameter[], values: Readonly<Record<string, string>>): DashboardParameter[] {
  return parameters.map((p) => {
    const raw = Object.entries(values).find(([name]) => name.toLowerCase() === p.name.toLowerCase())?.[1];
    if (raw === undefined) return p;
    if (p.kind === "set") return { ...p, members: raw.split(",").map((v) => v.trim()).filter(Boolean) };
    return { ...p, currentValue: coerceParameterValue(p, raw) };
  });
}

// ── where it is kept ──────────────────────────────────────────────────────────────────────────

export interface ViewerStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const keyOf = (projectId: string) => `dlway:dashboard-view:${projectId}`;
const flagOf = (projectId: string) => `dlway:dashboard-view-on:${projectId}`;

/** The browser's storage when there is one (and it can be used: a private window or blocked site data throws). */
export function browserStorage(): ViewerStorage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    localStorage.getItem("dlway:probe");
    return localStorage;
  } catch {
    return null;
  }
}

export function loadViewerState(projectId: string, storage: ViewerStorage | null = browserStorage()): ViewerState | null {
  try {
    const raw = storage?.getItem(keyOf(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ViewerState;
    return parsed && parsed.version === 1 ? { ...emptyViewerState(), ...parsed } : null;
  } catch {
    return null;
  }
}

export function saveViewerState(projectId: string, state: ViewerState, storage: ViewerStorage | null = browserStorage()): boolean {
  try {
    storage?.setItem(keyOf(projectId), JSON.stringify(state));
    return !!storage;
  } catch {
    return false;
  }
}

export const isViewRemembered = (projectId: string, storage: ViewerStorage | null = browserStorage()): boolean => {
  try {
    return storage?.getItem(flagOf(projectId)) === "1";
  } catch {
    return false;
  }
};

export function setViewRemembered(projectId: string, on: boolean, storage: ViewerStorage | null = browserStorage()): void {
  try {
    if (on) storage?.setItem(flagOf(projectId), "1");
    else {
      storage?.removeItem(flagOf(projectId));
      storage?.removeItem(keyOf(projectId));
    }
  } catch {
    // storage that cannot be written is the same as none
  }
}
