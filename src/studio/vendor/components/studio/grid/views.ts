// components/studio/grid/views.ts
// Views of a table that are the viewer's own: a sort and a filter, and slicers (a column's values to tick), laid over the grid without changing the recipe — what a person does to look at the data,
// not what the data becomes. Kept in this browser, by table. Pure apart from the storage it is given.
import type { CellValue, GridColumn, GridDataSource, GridPredicate, GridSortKey } from "./types";

export interface GridView {
  id: string;
  name: string;
  sort: GridSortKey[];
  filters: GridPredicate[];
}

export interface GridSlicer {
  column: string;
  /** The values ticked; none ticked shows every row. */
  selected: string[];
}

/** The predicates a set of slicers makes: for each slicer with ticks, the rows whose value is one of them. A tick on the empty value keeps the empty cells. */
export function slicerPredicates(slicers: readonly GridSlicer[]): GridPredicate[] {
  return slicers
    .filter((s) => s.selected.length > 0)
    .map((s) => ({ column: s.column, op: "in" as const, values: s.selected.filter((v) => v !== BLANK), ...(s.selected.includes(BLANK) ? { includeBlank: true } : {}) }));
}

/** The label of the empty value in a slicer's list. */
export const BLANK = "(empty)";

export interface SlicerValue {
  value: string;
  count: number;
}

/** The values of a column for a slicer, most frequent first, the empty value last; `limit` cuts the list. */
export function slicerValues(values: readonly CellValue[], limit = 200): SlicerValue[] {
  const counts = new Map<string, number>();
  for (const v of values) {
    const key = v === null || v === undefined || v === "" ? BLANK : String(v);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => (a.value === BLANK ? 1 : b.value === BLANK ? -1 : b.count - a.count || a.value.localeCompare(b.value)))
    .slice(0, limit);
}

export interface AppliedView {
  source: GridDataSource;
  /** Whether anything changed what the grid shows. */
  active: boolean;
  /** What the source could not do (a source that cannot sort or filter). */
  skipped: string[];
}

/** The source with the view's filters and sort laid over it. */
export function applyGridView(source: GridDataSource, view: { sort?: readonly GridSortKey[]; filters?: readonly GridPredicate[] }): AppliedView {
  let current = source;
  const skipped: string[] = [];
  for (const filter of view.filters ?? []) {
    const next = current.filter(filter);
    if (next) current = next;
    else skipped.push(`filter on ${filter.column}`);
  }
  if ((view.sort ?? []).length > 0) {
    const next = current.sort([...(view.sort ?? [])]);
    if (next) current = next;
    else skipped.push("sort");
  }
  return { source: current, active: current !== source, skipped };
}

export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const keyOf = (table: string) => `dlway:grid-views:${table}`;

export function loadViews(table: string, storage: ViewStorage | null): GridView[] {
  try {
    const parsed = JSON.parse(storage?.getItem(keyOf(table)) ?? "[]") as GridView[];
    return Array.isArray(parsed) ? parsed.filter((v) => v && typeof v.id === "string" && typeof v.name === "string") : [];
  } catch {
    return [];
  }
}

export function saveViews(table: string, views: readonly GridView[], storage: ViewStorage | null): boolean {
  try {
    storage?.setItem(keyOf(table), JSON.stringify(views));
    return !!storage;
  } catch {
    return false;
  }
}

/** The views with this one added, or replacing the one of the same name. */
export function withSavedView(views: readonly GridView[], view: GridView): GridView[] {
  return [...views.filter((v) => v.name.toLowerCase() !== view.name.toLowerCase()), view];
}

export type { GridColumn };
