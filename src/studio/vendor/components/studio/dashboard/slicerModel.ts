// dashboard/slicerModel.ts
// What a slicer offers and how its picks turn into filters, as plain functions over values: the states of each value (selected, possible, alternative, excluded), a custom list,
// wildcard search, single-select, the relative-date presets, the bars of a timeline and the slicers that stay in step across pages.
import type { DashboardPage, DashboardWidget, RelativeDate } from "./types";
import { wildcardTest } from "./filterEngine";
import { dayNumber, isoDay } from "./chartGenerators/shared/dates";

export type SlicerStyle = "list" | "tile" | "dropdown" | "timeline" | "relative" | "hierarchy";

export const SLICER_STYLES: { id: SlicerStyle; label: string; hint: string }[] = [
  { id: "list", label: "List", hint: "A checkbox for each value" },
  { id: "tile", label: "Tiles", hint: "A button for each value" },
  { id: "dropdown", label: "Dropdown", hint: "One field that opens a list" },
  { id: "timeline", label: "Timeline", hint: "Drag over a time bar to pick a date range" },
  { id: "relative", label: "Relative date", hint: "Last 30 days, this year, year to date …" },
  { id: "hierarchy", label: "Hierarchy", hint: "Outer values with their inner ones (put two fields on Columns)" },
];

/** What a value is, given the other filters and what is picked here, the way an associative model shows it: selected (picked), possible (the other filters leave it rows and nothing is picked here), alternative (the same, but another value is picked) or excluded (the other filters leave it no rows). */
export type ValueState = "selected" | "possible" | "alternative" | "excluded";

export interface Offered {
  value: string | number;
  state: ValueState;
}

export interface OfferOptions {
  /** Offer only these values, in this order, instead of every value of the field. */
  customList?: readonly string[];
  /** Search text; with `wildcard` it is a pattern (* and ?) that must cover the whole value. */
  query?: string;
  wildcard?: boolean;
  /** Keep the values the other filters leave out, marked "excluded", instead of listing only what is possible. */
  showExcluded?: boolean;
}

const key = (v: string | number): string => String(v);

/** The values of a slicer in the order it shows them, each with its state. `available` is every value the other filters leave. */
export function offeredValues(all: readonly (string | number)[], available: ReadonlySet<string>, selection: readonly (string | number)[], options: OfferOptions = {}): Offered[] {
  const picked = new Set(selection.map(key));
  const pool = options.customList && options.customList.length > 0
    ? options.customList.map((v) => all.find((a) => key(a) === v) ?? v)
    : [...all];
  const q = (options.query ?? "").trim();
  const matches = !q ? () => true : options.wildcard && /[*?]/.test(q) ? (() => { const t = wildcardTest(q); return (v: string | number) => t(key(v)); })() : (v: string | number) => key(v).toLowerCase().includes(q.toLowerCase());
  return pool
    .filter(matches)
    .map((value): Offered => {
      const possible = available.has(key(value));
      // a value that is picked stays selected, so it can be un-picked, even when the other filters leave it no rows
      const state: ValueState = picked.has(key(value)) ? "selected" : !possible ? "excluded" : picked.size > 0 ? "alternative" : "possible";
      return { value, state };
    })
    .filter((o) => options.showExcluded || o.state !== "excluded" || picked.has(key(o.value)));
}

/** A pick: in single-select mode it replaces the selection (and picking the same value again clears it); otherwise it adds or removes the value. */
export function togglePick(selection: readonly (string | number)[], value: string | number, single: boolean): (string | number)[] {
  const has = selection.some((s) => key(s) === key(value));
  if (single) return has ? [] : [value];
  return has ? selection.filter((s) => key(s) !== key(value)) : [...selection, value];
}

/** What "Select all" does: everything offered when something is missing from the selection, and nothing (back to "All") when it is already everything. */
export function selectAllToggle(offered: readonly Offered[], selection: readonly (string | number)[]): (string | number)[] {
  const pickable = offered.filter((o) => o.state !== "excluded").map((o) => o.value);
  const picked = new Set(selection.map(key));
  return pickable.length > 0 && pickable.every((v) => picked.has(key(v))) ? [] : pickable;
}

// ── relative dates ─────────────────────────────────────────────────────────────────────

export const RELATIVE_PRESETS: { id: string; label: string; relative: RelativeDate }[] = [
  { id: "last-7-days", label: "Last 7 days", relative: { unit: "day", amount: 7, mode: "last" } },
  { id: "last-30-days", label: "Last 30 days", relative: { unit: "day", amount: 30, mode: "last" } },
  { id: "this-week", label: "This week", relative: { unit: "week", amount: 1, mode: "this" } },
  { id: "this-month", label: "This month", relative: { unit: "month", amount: 1, mode: "this" } },
  { id: "last-month", label: "Last month", relative: { unit: "month", amount: 1, mode: "last" } },
  { id: "month-to-date", label: "Month to date", relative: { unit: "month", amount: 1, mode: "to_date" } },
  { id: "last-3-months", label: "Last 3 months", relative: { unit: "month", amount: 3, mode: "last" } },
  { id: "this-quarter", label: "This quarter", relative: { unit: "quarter", amount: 1, mode: "this" } },
  { id: "last-quarter", label: "Last quarter", relative: { unit: "quarter", amount: 1, mode: "last" } },
  { id: "this-year", label: "This year", relative: { unit: "year", amount: 1, mode: "this" } },
  { id: "year-to-date", label: "Year to date", relative: { unit: "year", amount: 1, mode: "to_date" } },
  { id: "last-year", label: "Last year", relative: { unit: "year", amount: 1, mode: "last" } },
];

// ── timeline ────────────────────────────────────────────────────────────────────────

export interface TimelineBar {
  /** First and last day of the bar, as day numbers. */
  from: number;
  to: number;
  label: string;
  count: number;
}

/** The bars of a time bar: a bar for each month when the dates span more than three months, a bar for each day when fewer. Dates that are not dates are left out. */
export function timelineBars(records: readonly Record<string, unknown>[], field: string): TimelineBar[] {
  const days: number[] = [];
  for (const row of records) {
    const d = dayNumber(row[field]);
    if (d !== null && row[field] !== null && row[field] !== "") days.push(d);
  }
  if (days.length === 0) return [];
  const first = Math.min(...days), last = Math.max(...days);
  const monthly = last - first > 92;
  const bars = new Map<number, TimelineBar>();
  for (const d of days) {
    const date = new Date(d * 864e5);
    const from = monthly ? Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 864e5) : d;
    const to = monthly ? Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0) / 864e5) : d;
    const bar = bars.get(from);
    if (bar) bar.count++;
    else bars.set(from, { from, to, label: monthly ? isoDay(from).slice(0, 7) : isoDay(from), count: 1 });
  }
  return [...bars.values()].sort((a, b) => a.from - b.from);
}

/** The day range picked by dragging from one bar to another, either way round. */
export function rangeOfBars(bars: readonly TimelineBar[], fromIndex: number, toIndex: number): [number, number] {
  const lo = Math.max(0, Math.min(fromIndex, toIndex)), hi = Math.min(bars.length - 1, Math.max(fromIndex, toIndex));
  return [bars[lo].from, bars[hi].to];
}

// ── slicers in step across pages ───────────────────────────────────────────────────────────

/** The pages after a slicer changed: every other slicer that is in the same sync group and reads the same field takes its selection, range and relative date, on every page. */
export function syncSlicerSelections(pages: DashboardPage[], source: DashboardWidget): DashboardPage[] {
  const group = source.marks.slicerSyncGroup?.trim();
  if (!group) return pages;
  const field = source.shelves.columns[0]?.id;
  return pages.map((p) => ({
    ...p,
    widgets: p.widgets.map((w) =>
      w.id !== source.id && w.chartType === "slicer" && w.marks.slicerSyncGroup?.trim() === group && w.shelves.columns[0]?.id === field
        ? { ...w, sliceSelection: source.sliceSelection, sliceRange: source.sliceRange, sliceRelative: source.sliceRelative }
        : w,
    ),
  }));
}
