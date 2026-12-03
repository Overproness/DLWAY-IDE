// dashboard/perfRecorder.ts
// A performance recording: for each visual of the page, how long its rows took to work out in this browser (the query) and how long its own frame took to draw them (the render, reported by the frame
// itself), with the number of rows, so the slow visuals can be found and the page's cost seen as a whole. Plain functions: the panel and the tests give them the clock.
import type { DashboardWidget } from "./types";

export interface PerfEntry {
  widgetId: string;
  label: string;
  chartType: string;
  rows: number;
  /** Milliseconds to work the rows out; null when it was not measured. */
  queryMs: number | null;
  /** Milliseconds from the frame starting to the chart being drawn; null until the frame reports. */
  renderMs: number | null;
}

export const roundMs = (ms: number): number => Math.round(ms * 10) / 10;

/** What the visual is called in the recording: its title, else its type and place on the page. */
export const perfLabel = (widget: Pick<DashboardWidget, "chartType" | "marks">, index: number): string => widget.marks.title?.trim() || `${widget.chartType} (${index + 1})`;

/** Works the rows of each visual out (without any cached result: `compute` runs the whole calculation) and times it. */
export function measureQueries(
  widgets: readonly DashboardWidget[],
  compute: (widget: DashboardWidget) => { chartData: readonly unknown[] },
  now: () => number = () => performance.now(),
): PerfEntry[] {
  return widgets.map((widget, index) => {
    const started = now();
    let rows = 0;
    try {
      rows = compute(widget).chartData.length;
    } catch {
      rows = 0;
    }
    return { widgetId: widget.id, label: perfLabel(widget, index), chartType: widget.chartType, rows, queryMs: roundMs(now() - started), renderMs: null };
  });
}

/** The recording with the render times the frames have reported so far. */
export function withRenderTimes(entries: readonly PerfEntry[], renders: Readonly<Record<string, number>>): PerfEntry[] {
  return entries.map((e) => (e.widgetId in renders ? { ...e, renderMs: roundMs(renders[e.widgetId]) } : e));
}

export interface PerfTotals {
  queryMs: number;
  renderMs: number;
  rows: number;
  /** The visual that took longest to query and draw together, when anything was measured. */
  slowest: PerfEntry | null;
  /** Visuals whose frame has not reported yet. */
  waiting: number;
}

const costOf = (e: PerfEntry): number => (e.queryMs ?? 0) + (e.renderMs ?? 0);

export function perfTotals(entries: readonly PerfEntry[]): PerfTotals {
  let slowest: PerfEntry | null = null;
  for (const e of entries) if (!slowest || costOf(e) > costOf(slowest)) slowest = e;
  return {
    queryMs: roundMs(entries.reduce((s, e) => s + (e.queryMs ?? 0), 0)),
    renderMs: roundMs(entries.reduce((s, e) => s + (e.renderMs ?? 0), 0)),
    rows: entries.reduce((s, e) => s + e.rows, 0),
    slowest: slowest && costOf(slowest) > 0 ? slowest : null,
    waiting: entries.filter((e) => e.renderMs === null).length,
  };
}

/** The recording as a CSV file, slowest first. */
export function perfCsv(entries: readonly PerfEntry[]): string {
  const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["visual,type,rows,query_ms,render_ms,total_ms"];
  for (const e of [...entries].sort((a, b) => costOf(b) - costOf(a))) {
    lines.push([quote(e.label), e.chartType, e.rows, e.queryMs ?? "", e.renderMs ?? "", roundMs(costOf(e))].join(","));
  }
  return lines.join("\n");
}

// ── The timeline ───────────────────────────────────────────────────────────────────────────────────

export type PerfEventKind = "layout" | "query" | "render";

/** One thing that took time on the page, placed on the recording's clock (milliseconds since it started). */
export interface PerfEvent {
  kind: PerfEventKind;
  widgetId?: string;
  label: string;
  startMs: number;
  endMs: number;
}

/** The page's layout worked out (the visuals placed, containers reflowed), timed. */
export function measureLayout(layout: () => unknown, origin: number, now: () => number = () => performance.now()): PerfEvent {
  const startMs = now() - origin;
  layout();
  return { kind: "layout", label: "Page layout", startMs: roundMs(startMs), endMs: roundMs(now() - origin) };
}

/** Each visual's rows worked out and timed, as the recorder always did, with where each query sat on the clock and the SQL of what it asked. */
export function measureTimed(
  widgets: readonly DashboardWidget[],
  compute: (widget: DashboardWidget) => { chartData: readonly unknown[] },
  origin: number,
  sqlOf?: (widget: DashboardWidget) => string | undefined,
  now: () => number = () => performance.now(),
): { entries: (PerfEntry & { sql?: string })[]; events: PerfEvent[] } {
  const events: PerfEvent[] = [];
  const entries = widgets.map((widget, index) => {
    const started = now();
    let rows = 0;
    try {
      rows = compute(widget).chartData.length;
    } catch {
      rows = 0;
    }
    const ended = now();
    const label = perfLabel(widget, index);
    events.push({ kind: "query", widgetId: widget.id, label, startMs: roundMs(started - origin), endMs: roundMs(ended - origin) });
    return { widgetId: widget.id, label, chartType: widget.chartType, rows, queryMs: roundMs(ended - started), renderMs: null, sql: sqlOf?.(widget) } as PerfEntry & { sql?: string };
  });
  return { entries, events };
}

/** The queries and layout together with the renders the frames reported (each by when it finished and how long it took), in the order they began. */
export function timelineOf(events: readonly PerfEvent[], renders: Readonly<Record<string, { ms: number; at: number }>>, origin: number, labels: Readonly<Record<string, string>> = {}): PerfEvent[] {
  const drawn: PerfEvent[] = Object.entries(renders).map(([widgetId, r]) => ({ kind: "render", widgetId, label: labels[widgetId] ?? widgetId, startMs: roundMs(r.at - origin - r.ms), endMs: roundMs(r.at - origin) }));
  return [...events, ...drawn].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

export interface TimelineTotals {
  /** From the first thing starting to the last thing ending. */
  spanMs: number;
  /** Milliseconds spent on each kind of thing (what overlaps counts for each). */
  byKind: Record<PerfEventKind, number>;
  /** Of the span, the time when nothing at all was going on. */
  idleMs: number;
}

export function timelineTotals(events: readonly PerfEvent[]): TimelineTotals {
  const byKind: Record<PerfEventKind, number> = { layout: 0, query: 0, render: 0 };
  for (const e of events) byKind[e.kind] += e.endMs - e.startMs;
  if (events.length === 0) return { spanMs: 0, byKind, idleMs: 0 };
  const sorted = [...events].sort((a, b) => a.startMs - b.startMs);
  const start = sorted[0].startMs;
  let reach = start;
  let busy = 0;
  for (const e of sorted) {
    if (e.endMs > reach) {
      busy += e.endMs - Math.max(reach, e.startMs);
      reach = e.endMs;
    }
  }
  const spanMs = reach - start;
  return { spanMs: roundMs(spanMs), byKind: { layout: roundMs(byKind.layout), query: roundMs(byKind.query), render: roundMs(byKind.render) }, idleMs: roundMs(spanMs - busy) };
}

/** What one visual cost: the query, the drawing, and the rest — the time between its numbers being ready and its drawing starting (waiting for a turn, for the frame). */
export function analyzeVisual(widgetId: string, events: readonly PerfEvent[]): { queryMs: number; renderMs: number | null; otherMs: number | null } | null {
  const query = events.find((e) => e.kind === "query" && e.widgetId === widgetId);
  if (!query) return null;
  const render = events.find((e) => e.kind === "render" && e.widgetId === widgetId);
  return { queryMs: roundMs(query.endMs - query.startMs), renderMs: render ? roundMs(render.endMs - render.startMs) : null, otherMs: render ? roundMs(Math.max(0, render.startMs - query.endMs)) : null };
}

/** The timeline as a CSV file, in the order things began. */
export function timelineCsv(events: readonly PerfEvent[]): string {
  const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return ["event,visual,start_ms,end_ms,duration_ms", ...events.map((e) => [e.kind, quote(e.label), e.startMs, e.endMs, roundMs(e.endMs - e.startMs)].join(","))].join("\n");
}
