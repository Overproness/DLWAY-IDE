// dashboard/pagesPerValue.ts
// Show report filter pages, as Excel's PivotTable does: one page for each value of a field, each a copy of the page with a filter on that value — a page for every region, to hand each regional
// manager their own. The copies are made once; they do not follow later changes to the page they were made from (make them again, or remove them, as the data changes).
import type { DashboardPage, DashboardWidget, FilterCondition } from "./types";

export interface PagesPerValueOptions {
  /** Makes an id for a page, a visual and a filter; crypto.randomUUID in the app. */
  newId?: () => string;
  /** The name of a page: "Sales: East" by default. */
  nameOf?: (page: DashboardPage, value: string) => string;
  /** Viewers cannot take the filter off (a regional manager keeps to their region). On by default. */
  lockFilter?: boolean;
}

/** The ids a visual points to on its page, put to the ids the copies were given: a pivot's chart, a tooltip visual, a slicer's exclusions, a group. */
function remapWidget(widget: DashboardWidget, ids: Map<string, string>, groups: Map<string, string>, newId: () => string): DashboardWidget {
  const to = (id: string | undefined): string | undefined => (id === undefined ? undefined : ids.get(id) ?? id);
  const group = widget.groupId === undefined ? undefined : (groups.get(widget.groupId) ?? (groups.set(widget.groupId, newId()), groups.get(widget.groupId)));
  return {
    ...widget,
    id: ids.get(widget.id) ?? widget.id,
    research: undefined,
    pivotSource: to(widget.pivotSource),
    slicerExclusions: widget.slicerExclusions?.map((id) => ids.get(id) ?? id),
    groupId: group,
    tooltipWidgetId: to(widget.tooltipWidgetId),
  };
}

/** The values of a field a page can be split by: the distinct ones, in the order they come, without the empty ones. */
export function valuesToSplitBy(records: readonly Record<string, unknown>[], field: string, limit = 50): { values: string[]; total: number } {
  const seen = new Set<string>();
  for (const row of records) {
    const raw = row[field];
    if (raw === null || raw === undefined || raw === "") continue;
    seen.add(String(raw));
  }
  const all = [...seen];
  return { values: all.slice(0, limit), total: all.length };
}

/** A copy of the page for each value, in that order, with a filter that keeps the rows of the value. The visuals of every copy have ids of their own, and the filters made for a visual of the page follow it. */
export function pagesPerValue(page: DashboardPage, field: string, values: readonly string[], options: PagesPerValueOptions = {}): DashboardPage[] {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const nameOf = options.nameOf ?? ((p, value) => `${p.name}: ${value}`);
  return values.map((value) => {
    const ids = new Map(page.widgets.map((w) => [w.id, newId()]));
    const groups = new Map<string, string>();
    const carried = page.filterConditions.map((c): FilterCondition => ({
      ...c,
      id: newId(),
      ...(c.widgetId ? { widgetId: ids.get(c.widgetId) ?? c.widgetId } : {}),
      ...(c.widgetIds ? { widgetIds: c.widgetIds.map((id) => ids.get(id) ?? id) } : {}),
    }));
    const filter: FilterCondition = { id: newId(), field, fieldType: "dimension", op: "in", values: [value], scope: "page", ...(options.lockFilter === false ? {} : { locked: true }) };
    return {
      ...page,
      id: newId(),
      name: nameOf(page, value),
      widgets: page.widgets.map((w) => remapWidget(w, ids, groups, newId)),
      filterConditions: [...carried, filter],
      crossFilter: null,
    };
  });
}

/** Where the new pages go: right after the page they were made from, in order. */
export function insertAfter<T extends { id: string }>(pages: readonly T[], afterId: string, added: readonly T[]): T[] {
  const at = pages.findIndex((p) => p.id === afterId);
  const next = [...pages];
  next.splice(at < 0 ? next.length : at + 1, 0, ...added);
  return next;
}
