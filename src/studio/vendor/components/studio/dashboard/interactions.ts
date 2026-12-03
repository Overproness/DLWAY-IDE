// What a click, a bookmark or a story step does to the state of a dashboard, as plain functions over that state (Dashboard.tsx holds the state and calls these). Kept apart from the
// component so the same steps can be run, and checked, without a screen.
import { DEFAULT_MARKS, type DashboardWidget } from "./types";
import { coerceParameterValue, dateToMillis } from "./parameters";
import type { ClearBehavior, CrossFilterState, DashboardBookmark, DashboardPage, DashboardParameter, DashboardStory, DrillthroughContext, FilterCondition, InteractionMode } from "./types";

/** A click on a mark, as the chart frame reports it. */
export interface MarkClick {
  field: string;
  value: string | number;
  widgetId: string;
  /** Ctrl or Cmd was held: the mark is added to (or taken off) what is already picked in that visual. */
  multi?: boolean;
}

const sameValue = (a: string | number, b: string | number): boolean => String(a) === String(b);

/** Every value a cross-filter keeps: the first and those added with Ctrl. */
export function crossFilterValues(cf: Pick<CrossFilterState, "value" | "values">): (string | number)[] {
  return [cf.value, ...(cf.values ?? [])];
}

/** The cross-filter after a click: the clicked mark filters the other visuals, and clicking the same mark again clears it (as `clear` says: show everything, leave the filter, or show nothing).
 *  With Ctrl held the mark is added to the ones already picked in that visual, or taken off if it is one of them. */
export function nextCrossFilter(current: CrossFilterState | null, click: MarkClick, clear: ClearBehavior = "show-all"): CrossFilterState | null {
  const sameSource = !!current && current.field === click.field && current.sourceWidgetId === click.widgetId;
  if (click.multi && current && sameSource && !current.empty) {
    const picked = crossFilterValues(current);
    const has = picked.some((v) => sameValue(v, click.value));
    const next = has ? picked.filter((v) => !sameValue(v, click.value)) : [...picked, click.value];
    if (next.length === 0) return clear === "show-all" ? null : clear === "keep" ? current : { ...current, values: undefined, empty: true };
    return { field: click.field, sourceWidgetId: click.widgetId, value: next[0], values: next.length > 1 ? next.slice(1) : undefined };
  }
  const same = sameSource && !current!.empty && sameValue(current!.value, click.value) && !(current!.values?.length);
  if (!same) return { field: click.field, value: click.value, sourceWidgetId: click.widgetId };
  // clicking the only picked mark again: the selection is cleared
  return clear === "show-all" ? null : clear === "keep" ? current : { ...current!, empty: true };
}

/** What the page's cross-filter does to one visual: filter it, highlight in it, or nothing. A visual's own setting for the source wins over the page's. */
export function crossFilterEffect(target: Pick<DashboardWidget, "id" | "interactions">, cf: Pick<CrossFilterState, "sourceWidgetId"> | null, pageDefault: InteractionMode = "filter"): InteractionMode {
  if (!cf || cf.sourceWidgetId === target.id) return "none";
  return target.interactions?.[cf.sourceWidgetId] ?? pageDefault;
}

/** The filters a drill-through puts on its target page: the clicked value and, when that page keeps filters, the page filters and the selection of the page it came from. The ids are
 *  made from `makeId` so going back can take exactly these off. */
export function drillthroughConditions(source: Pick<DashboardPage, "filterConditions" | "crossFilter">, target: Pick<DashboardPage, "drillthroughKeepFilters">, field: string, value: string | number, makeId: () => string): FilterCondition[] {
  const out: FilterCondition[] = [drillthroughCondition(makeId(), field, value)];
  if (!target.drillthroughKeepFilters) return out;
  for (const c of source.filterConditions) if (c.scope === "page") out.push({ ...c, id: makeId() });
  const cf = source.crossFilter;
  if (cf && !cf.empty && !(cf.field === field && sameValue(cf.value, value) && !cf.values?.length)) {
    out.push({ id: makeId(), field: cf.field, fieldType: "dimension", op: "in", values: crossFilterValues(cf), scope: "page" });
  }
  return out;
}

// ── what is selected now ───────────────────────────────────────────────────────────────────

export interface SelectionItem {
  /** What clears it: the page's selection, a slicer, a filter, a visual's drill. */
  kind: "cross-filter" | "slicer" | "filter" | "drill";
  id: string;
  label: string;
}

/** The selections on a page, as the bar that lists them shows them: the picked marks, each slicer with picks, each filter the viewer can see, each visual drilled into. */
export function selectionSummary(page: Pick<DashboardPage, "crossFilter" | "filterConditions" | "widgets">, describe: (c: FilterCondition) => string = (c) => `${c.field}`): SelectionItem[] {
  const items: SelectionItem[] = [];
  const cf = page.crossFilter;
  if (cf && !cf.empty) items.push({ kind: "cross-filter", id: "cross-filter", label: `${cf.field}: ${crossFilterValues(cf).join(", ")}` });
  else if (cf?.empty) items.push({ kind: "cross-filter", id: "cross-filter", label: `${cf.field}: nothing` });
  for (const w of page.widgets) {
    if (w.chartType === "slicer") {
      const name = w.shelves.columns[0]?.name ?? w.marks.title ?? "Slicer";
      if (w.sliceRange) items.push({ kind: "slicer", id: w.id, label: `${name}: ${new Date(w.sliceRange[0] * 864e5).toISOString().slice(0, 10)} to ${new Date(w.sliceRange[1] * 864e5).toISOString().slice(0, 10)}` });
      else if (w.sliceRelative) items.push({ kind: "slicer", id: w.id, label: `${name}: ${w.sliceRelative.mode.replace("_", " ")} ${w.sliceRelative.unit}` });
      else if ((w.sliceSelection ?? []).length > 0) items.push({ kind: "slicer", id: w.id, label: `${name}: ${(w.sliceSelection ?? []).slice(0, 3).join(", ")}${(w.sliceSelection ?? []).length > 3 ? ` +${(w.sliceSelection ?? []).length - 3}` : ""}` });
    } else if ((w.drillPath ?? []).length > 0) items.push({ kind: "drill", id: w.id, label: `${w.marks.title || w.chartType}: ${(w.drillPath ?? []).join(" › ")}` });
  }
  for (const c of page.filterConditions) if (c.scope === "page" && !c.hidden) items.push({ kind: "filter", id: c.id, label: describe(c) });
  return items;
}

/** The page with one selection cleared (or all of them). */
export function clearSelection(page: DashboardPage, item: SelectionItem | "all"): DashboardPage {
  const clearOne = (p: DashboardPage, it: SelectionItem): DashboardPage => {
    if (it.kind === "cross-filter") return { ...p, crossFilter: null };
    if (it.kind === "filter") return { ...p, filterConditions: p.filterConditions.filter((c) => c.id !== it.id) };
    if (it.kind === "slicer") return { ...p, widgets: p.widgets.map((w) => (w.id === it.id ? { ...w, sliceSelection: [], sliceRange: undefined, sliceRelative: undefined } : w)) };
    return { ...p, widgets: p.widgets.map((w) => (w.id === it.id ? { ...w, drillPath: [] } : w)) };
  };
  if (item !== "all") return clearOne(page, item);
  // a locked filter stays: it is not the viewer's to clear
  const cleared = selectionSummary(page).filter((i) => i.kind !== "filter" || !page.filterConditions.find((c) => c.id === i.id)?.locked);
  return cleared.reduce(clearOne, page);
}

/** Whether an address from a chart may be opened: only a web address is (a chart's code cannot send the page anywhere else). */
export const isWebAddress = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url);

/** The parameters after a click on a mark: every parameter set by clicking in that visual takes the mark's value. A number parameter takes a number inside its range (a click
 *  on something that is not a number leaves it alone) and a list parameter a value its list has. */
export function applyParameterActions(parameters: DashboardParameter[], click: MarkClick): DashboardParameter[] {
  let changed = false;
  const next = parameters.map((p) => {
    if (p.setByMarkIn !== click.widgetId) return p;
    if (p.kind === "set") {
      // a set action: a click makes the set that mark (a second click on it empties the set); with Ctrl held the mark is added to the set or taken off it
      const value = String(click.value);
      const members = p.members ?? [];
      const has = members.includes(value);
      const next = click.multi ? (has ? members.filter((m) => m !== value) : [...members, value]) : has && members.length === 1 ? [] : [value];
      changed = true;
      return { ...p, members: next };
    }
    if (p.kind === "text") {
      if (String(click.value) === p.currentValue) return p;
      changed = true;
      return { ...p, currentValue: String(click.value) };
    }
    if (p.kind === "date" || p.kind === "datetime") {
      const ms = dateToMillis(click.value);
      if (ms === null || ms === p.currentValue) return p;
      changed = true;
      return { ...p, currentValue: coerceParameterValue(p, ms) };
    }
    if (p.kind !== "number" && p.kind !== "list") return p;
    if (p.kind === "number") {
      const n = Number(click.value);
      if (!Number.isFinite(n)) return p;
      const value = coerceParameterValue(p, n) as number;
      if (value === p.currentValue) return p;
      changed = true;
      return { ...p, currentValue: value };
    }
    const text = String(click.value);
    if (!(p.listValues ?? []).includes(text) || text === p.currentValue) return p;
    changed = true;
    return { ...p, currentValue: text };
  });
  return changed ? next : parameters;
}

// ── a chart from a pivot table ──────────────────────────────────────────────────────

/** The chart that suits a pivot's fields: its column pivot (Color) becomes stacked series, several values clustered series, one value plain columns. */
export function pivotChartType(shelves: Pick<DashboardWidget["shelves"], "color" | "rows">): string {
  return shelves.color.length > 0 ? "stacked-column" : shelves.rows.length > 1 ? "clustered-column" : "column";
}

/** A new chart over the fields of a pivot table, placed to the right of it. It keeps the pivot's title and number format, and leaves out what only a table has (totals, conditional colours, sparklines). */
export function chartFromPivot(matrix: DashboardWidget, id: string): DashboardWidget {
  const { conditionalFormat: _conditionalFormat, sparklines: _sparklines, showTotals: _showTotals, columnSortOrder: _columnSortOrder, customColumnSortValues: _customColumnSortValues, matrixLayout: _matrixLayout, repeatLabels: _repeatLabels, blankRows: _blankRows, subtotals: _subtotals, matrixStyle: _matrixStyle, bandedRows: _bandedRows, bandedColumns: _bandedColumns, ...marks } = matrix.marks;
  void _conditionalFormat; void _sparklines; void _showTotals; void _columnSortOrder; void _customColumnSortValues; void _matrixLayout; void _repeatLabels; void _blankRows; void _subtotals; void _matrixStyle; void _bandedRows; void _bandedColumns;
  return {
    ...matrix,
    id,
    chartType: pivotChartType(matrix.shelves),
    marks: { ...DEFAULT_MARKS, ...marks },
    pivotSource: matrix.id,
    drillPath: undefined,
    sliceSelection: undefined,
    x: matrix.x + matrix.width + 16,
    y: matrix.y,
  };
}

/** The widgets with every pivot chart reading its pivot's fields now (a chart whose pivot has been deleted keeps the fields it last had). */
export function linkPivotCharts(widgets: DashboardWidget[]): DashboardWidget[] {
  if (!widgets.some((w) => w.pivotSource)) return widgets;
  const byId = new Map(widgets.map((w) => [w.id, w]));
  return widgets.map((w) => {
    const pivot = w.pivotSource ? byId.get(w.pivotSource) : undefined;
    if (!pivot || pivot.chartType !== "matrix") return w;
    return { ...w, datasetId: pivot.datasetId, shelves: pivot.shelves, chartType: pivotChartType(pivot.shelves), drillPath: pivot.drillPath };
  });
}

/** The widgets with one pivot chart cut loose from its pivot: it keeps the fields it has now and stops following. */
export function unlinkPivotChart(widgets: DashboardWidget[], id: string): DashboardWidget[] {
  const linked = linkPivotCharts(widgets);
  return widgets.map((w) => (w.id === id && w.pivotSource ? { ...(linked.find((l) => l.id === id) ?? w), pivotSource: undefined } : w));
}

/** The filter a drill-through puts on its target page: the one value that was clicked. */
export function drillthroughCondition(id: string, field: string, value: string | number): FilterCondition {
  return { id, field, fieldType: "dimension", op: "in", values: [value], scope: "page" };
}

/** The page's filters without the one a drill-through added (going back from the detail page). */
export function withoutDrillthrough(conditions: FilterCondition[], context: Pick<DrillthroughContext, "field" | "value"> & Partial<Pick<DrillthroughContext, "addedConditionIds">>): FilterCondition[] {
  // the filters this drill-through added are taken off by their ids; one that carried only the clicked value is found by what it says
  if (context.addedConditionIds?.length) return conditions.filter((c) => !context.addedConditionIds!.includes(c.id));
  return conditions.filter((c) => !(c.field === context.field && c.op === "in" && String(c.values?.[0]) === String(context.value)));
}

/** The pages that offer a drill-through for a field (the pages that list it in their drill-through fields). */
export function drillthroughTargets(pages: DashboardPage[], field: string, fromPageId: string): DashboardPage[] {
  return pages.filter((p) => p.id !== fromPageId && (p.drillthroughFields ?? []).includes(field));
}

/** A bookmark of the page as it is now: its filters, the cross-filter, what each slicer has selected and which visual is selected. */
export function bookmarkOfPage(
  id: string,
  name: string,
  page: Pick<DashboardPage, "id" | "widgets" | "filterConditions" | "crossFilter">,
  selectedWidgetId: string | null,
  extras: { parameters?: readonly DashboardParameter[]; group?: string; personal?: boolean } = {},
): DashboardBookmark {
  const sliceSelections: Record<string, (string | number)[]> = {};
  for (const w of page.widgets) if (w.chartType === "slicer" && w.sliceSelection) sliceSelections[w.id] = w.sliceSelection;
  const parameterValues: Record<string, number | string | string[]> = {};
  for (const p of extras.parameters ?? []) parameterValues[p.id] = p.kind === "set" ? [...(p.members ?? [])] : p.currentValue;
  return {
    id, name, pageId: page.id, filterConditions: page.filterConditions, crossFilter: page.crossFilter, sliceSelections, selectedWidgetId,
    // what was hidden and what the parameters said, so a bookmark brings back the same chart or table, panel open or closed
    hiddenIds: page.widgets.filter((w) => w.hidden).map((w) => w.id),
    ...(extras.parameters ? { parameterValues } : {}),
    ...(extras.group?.trim() ? { group: extras.group.trim() } : {}),
    ...(extras.personal ? { personal: true } : {}),
  };
}

/** The parameters after a bookmark is applied: the values they had when it was taken. A parameter the bookmark does not know is left alone. */
export function applyBookmarkToParameters(parameters: DashboardParameter[], bookmark: Pick<DashboardBookmark, "parameterValues">): DashboardParameter[] {
  const saved = bookmark.parameterValues;
  if (!saved) return parameters;
  return parameters.map((p) => {
    const v = saved[p.id];
    if (v === undefined) return p;
    if (p.kind === "set") return Array.isArray(v) ? { ...p, members: v } : p;
    return Array.isArray(v) ? p : { ...p, currentValue: v };
  });
}

/** The bookmarks as the list shows them: those with no group first, then each group in the order it first appears. */
export function groupBookmarks(bookmarks: readonly DashboardBookmark[]): { group: string; bookmarks: DashboardBookmark[] }[] {
  const groups = new Map<string, DashboardBookmark[]>([["", []]]);
  for (const b of bookmarks) {
    const key = b.group?.trim() ?? "";
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  return [...groups].filter(([, list]) => list.length > 0).map(([group, list]) => ({ group, bookmarks: list }));
}

/** The step a slide show moves to next: the one after, and at the end back to the first when it loops (null when it does not). */
export function nextSlide(story: Pick<DashboardStory, "pointBookmarkIds">, current: number, loop: boolean): number | null {
  const last = story.pointBookmarkIds.length - 1;
  if (last < 0) return null;
  if (current < last) return current + 1;
  return loop ? 0 : null;
}

/** The pages after a bookmark is applied: its page gets the bookmark's filters, cross-filter and slicer selections back. A slicer the bookmark has no selection for was untouched when it was taken, so it is cleared. */
export function applyBookmarkToPages(pages: DashboardPage[], bookmark: DashboardBookmark): DashboardPage[] {
  return pages.map((p) =>
    p.id !== bookmark.pageId
      ? p
      : {
          ...p,
          filterConditions: bookmark.filterConditions,
          crossFilter: bookmark.crossFilter,
          widgets: p.widgets.map((w) => {
            const restored = w.chartType === "slicer" ? { ...w, sliceSelection: bookmark.sliceSelections[w.id] ?? [] } : w;
            // a bookmark that kept what was visible hides and shows the visuals the way they were
            return bookmark.hiddenIds ? { ...restored, hidden: bookmark.hiddenIds.includes(w.id) || undefined } : restored;
          }),
        },
  );
}

/** One step of a story: the bookmark it replays and the step number, kept inside the story. */
export function storyStep(story: DashboardStory, bookmarks: DashboardBookmark[], stepIndex: number): { bookmark: DashboardBookmark | undefined; stepIndex: number } {
  const clamped = Math.max(0, Math.min(stepIndex, story.pointBookmarkIds.length - 1));
  return { bookmark: bookmarks.find((b) => b.id === story.pointBookmarkIds[clamped]), stepIndex: clamped };
}
