// dashboard/layout.ts
// How the visuals sit on a page, as plain functions over their boxes: aligning and spreading a selection, snapping to a grid, tiling the page, putting one above or below another, grouping,
// containers that lay their visuals out in a row or a column and reflow, a page that follows the window, a phone layout, and which visuals show now (a hidden one, one that shows only
// when a parameter or a number says so). Dashboard.tsx holds the state and calls these.
import type { DashboardPage, DashboardParameter, DashboardWidget, VisibilityCondition } from "./types";
import type { CanvasSize } from "./canvasView";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const box = (w: Box): Box => ({ x: w.x, y: w.y, width: w.width, height: w.height });
const round = (n: number) => Math.round(n);

/** The smallest box that holds all of these. */
export function boundsOf(boxes: readonly Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...boxes.map((b) => b.x)), top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width)), bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// ── align and distribute ─────────────────────────────────────────────────────────────────

export type AlignHow = "left" | "center" | "right" | "top" | "middle" | "bottom";

/** The widgets with those in `ids` lined up with the edge or the middle of the group they make; one visual on its own is lined up with the page. */
export function alignWidgets(widgets: DashboardWidget[], ids: readonly string[], how: AlignHow, page?: CanvasSize): DashboardWidget[] {
  const picked = widgets.filter((w) => ids.includes(w.id));
  if (picked.length === 0) return widgets;
  const frame = picked.length === 1 && page ? { x: 0, y: 0, width: page.width, height: page.height } : boundsOf(picked);
  return widgets.map((w) => {
    if (!ids.includes(w.id)) return w;
    switch (how) {
      case "left": return { ...w, x: frame.x };
      case "center": return { ...w, x: round(frame.x + (frame.width - w.width) / 2) };
      case "right": return { ...w, x: frame.x + frame.width - w.width };
      case "top": return { ...w, y: frame.y };
      case "middle": return { ...w, y: round(frame.y + (frame.height - w.height) / 2) };
      default: return { ...w, y: frame.y + frame.height - w.height };
    }
  });
}

/** The widgets with those in `ids` spread so the gaps between them are equal, the first and last staying where they are (three or more are needed). */
export function distributeWidgets(widgets: DashboardWidget[], ids: readonly string[], axis: "horizontal" | "vertical"): DashboardWidget[] {
  const picked = widgets.filter((w) => ids.includes(w.id));
  if (picked.length < 3) return widgets;
  const horizontal = axis === "horizontal";
  const sorted = [...picked].sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y));
  const size = (w: Box) => (horizontal ? w.width : w.height);
  const start = horizontal ? sorted[0].x : sorted[0].y;
  const last = sorted[sorted.length - 1];
  const end = (horizontal ? last.x : last.y) + size(last);
  const gap = (end - start - sorted.reduce((s, w) => s + size(w), 0)) / (sorted.length - 1);
  const place = new Map<string, number>();
  let cursor = start;
  for (const w of sorted) {
    place.set(w.id, round(cursor));
    cursor += size(w) + gap;
  }
  return widgets.map((w) => (place.has(w.id) ? (horizontal ? { ...w, x: place.get(w.id)! } : { ...w, y: place.get(w.id)! }) : w));
}

// ── grid and tiles ─────────────────────────────────────────────────────────────────────────

/** A box with its corner and its size moved to the nearest line of a grid of `grid` pixels (a size is never less than one cell). */
export function snapToGrid(b: Box, grid: number): Box {
  if (!(grid > 1)) return box(b);
  const snap = (n: number) => Math.round(n / grid) * grid;
  return { x: snap(b.x), y: snap(b.y), width: Math.max(grid, snap(b.width)), height: Math.max(grid, snap(b.height)) };
}

/** The widgets laid out as tiles that fill the page without overlapping: in rows of the same height, as many to a row as fit a roughly 16:9 cell, in the order they have now. */
export function tileLayout(widgets: DashboardWidget[], page: CanvasSize, options: { gap?: number; columns?: number } = {}): DashboardWidget[] {
  const gap = options.gap ?? 12;
  const tiled = widgets.filter((w) => !w.hidden && !w.containerId);
  if (tiled.length === 0) return widgets;
  const columns = Math.max(1, Math.min(tiled.length, options.columns ?? Math.round(Math.sqrt((tiled.length * page.width) / page.height * (9 / 16)) + 0.3) ));
  const rows = Math.ceil(tiled.length / columns);
  const cellW = (page.width - gap * (columns + 1)) / columns, cellH = (page.height - gap * (rows + 1)) / rows;
  const place = new Map<string, Box>();
  tiled.forEach((w, i) => place.set(w.id, { x: round(gap + (i % columns) * (cellW + gap)), y: round(gap + Math.floor(i / columns) * (cellH + gap)), width: round(cellW), height: round(cellH) }));
  return widgets.map((w) => (place.has(w.id) ? { ...w, ...place.get(w.id)! } : w));
}

// ── z-order ───────────────────────────────────────────────────────────────────────────────────

/** The widgets with one moved in the stacking order: the order of the list is the order they are painted in, the last on top. */
export function zOrder(widgets: DashboardWidget[], id: string, how: "front" | "back" | "forward" | "backward"): DashboardWidget[] {
  const i = widgets.findIndex((w) => w.id === id);
  if (i < 0) return widgets;
  const next = [...widgets];
  const [w] = next.splice(i, 1);
  const to = how === "front" ? next.length : how === "back" ? 0 : how === "forward" ? Math.min(next.length, i + 1) : Math.max(0, i - 1);
  next.splice(to, 0, w);
  return next;
}

// ── groups ───────────────────────────────────────────────────────────────────────────────────

export function groupWidgets(widgets: DashboardWidget[], ids: readonly string[], groupId: string): DashboardWidget[] {
  return ids.length < 2 ? widgets : widgets.map((w) => (ids.includes(w.id) ? { ...w, groupId } : w));
}

export function ungroupWidgets(widgets: DashboardWidget[], groupId: string): DashboardWidget[] {
  return widgets.map((w) => (w.groupId === groupId ? { ...w, groupId: undefined } : w));
}

/** The ids that move together when this one is picked: its whole group. */
export function groupMembers(widgets: readonly DashboardWidget[], id: string): string[] {
  const group = widgets.find((w) => w.id === id)?.groupId;
  return group ? widgets.filter((w) => w.groupId === group).map((w) => w.id) : [id];
}

/** The widgets after one is moved to a place: its group (and a container's visuals) move by the same distance. */
export function moveWidget(widgets: DashboardWidget[], id: string, to: { x: number; y: number }): DashboardWidget[] {
  const moved = widgets.find((w) => w.id === id);
  if (!moved) return widgets;
  const dx = to.x - moved.x, dy = to.y - moved.y;
  const together = new Set(groupMembers(widgets, id));
  if (moved.chartType === "container") for (const w of widgets) if (w.containerId === id) together.add(w.id);
  return widgets.map((w) => (together.has(w.id) ? { ...w, x: w.x + dx, y: w.y + dy } : w));
}

// ── containers ───────────────────────────────────────────────────────────────────────────────

/** The boxes of the visuals in a container: in a row or a column, each the same share of the room, with the gap and the padding the container asks for. */
export function layoutContainer(container: Box & { marks: { containerDirection?: "horizontal" | "vertical"; containerGap?: number; containerPadding?: number } }, count: number): Box[] {
  if (count === 0) return [];
  const gap = container.marks.containerGap ?? 8, pad = container.marks.containerPadding ?? 8;
  const horizontal = (container.marks.containerDirection ?? "horizontal") === "horizontal";
  const innerW = Math.max(0, container.width - 2 * pad), innerH = Math.max(0, container.height - 2 * pad);
  const share = ((horizontal ? innerW : innerH) - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) =>
    horizontal
      ? { x: round(container.x + pad + i * (share + gap)), y: container.y + pad, width: round(share), height: innerH }
      : { x: container.x + pad, y: round(container.y + pad + i * (share + gap)), width: innerW, height: round(share) },
  );
}

/** The widgets with every container's visuals laid out again in it: in the order they have in the list, so a visual added to a container joins the end and one taken out closes the gap. */
export function reflowContainers(widgets: DashboardWidget[]): DashboardWidget[] {
  if (!widgets.some((w) => w.chartType === "container")) return widgets;
  const place = new Map<string, Box>();
  for (const c of widgets.filter((w) => w.chartType === "container")) {
    const kids = widgets.filter((w) => w.containerId === c.id);
    layoutContainer(c, kids.length).forEach((b, i) => place.set(kids[i].id, b));
  }
  return widgets.map((w) => (place.has(w.id) ? { ...w, ...place.get(w.id)! } : w));
}

/** The widgets with a new container round the picked visuals (placed where they are, in a row or a column) and the visuals put in it. */
export function wrapInContainer(widgets: DashboardWidget[], ids: readonly string[], containerId: string, direction: "horizontal" | "vertical", template: Pick<DashboardWidget, "marks" | "datasetId">): DashboardWidget[] {
  const picked = widgets.filter((w) => ids.includes(w.id) && w.chartType !== "container");
  if (picked.length === 0) return widgets;
  const frame = boundsOf(picked);
  const pad = 8;
  const container: DashboardWidget = {
    id: containerId,
    chartType: "container",
    datasetId: template.datasetId,
    shelves: { columns: [], rows: [], color: [], size: [], shape: [], detail: [], tooltip: [], playAxis: [] },
    marks: { ...template.marks, containerDirection: direction, containerGap: 8, containerPadding: pad },
    x: frame.x - pad, y: frame.y - pad, width: frame.width + 2 * pad, height: frame.height + 2 * pad,
  };
  const inside = widgets.map((w) => (ids.includes(w.id) && w.chartType !== "container" ? { ...w, containerId } : w));
  // the container is painted under what it holds
  const first = inside.findIndex((w) => w.containerId === containerId);
  return reflowContainers([...inside.slice(0, first), container, ...inside.slice(first)]);
}

/** The widgets with a visual taken out of its container, or dropped into the one whose box it sits mostly inside. */
export function settleInContainers(widgets: DashboardWidget[], id: string): DashboardWidget[] {
  const w = widgets.find((x) => x.id === id);
  if (!w || w.chartType === "container") return widgets;
  const centre = { x: w.x + w.width / 2, y: w.y + w.height / 2 };
  const home = widgets.find((c) => c.chartType === "container" && centre.x >= c.x && centre.x <= c.x + c.width && centre.y >= c.y && centre.y <= c.y + c.height);
  if ((home?.id ?? undefined) === w.containerId) {
    if (!home) return widgets;
    // dropped back in the container it was in: it takes the place along the container its new position says, and the visuals are laid out again
    const horizontal = (home.marks.containerDirection ?? "horizontal") === "horizontal";
    const kids = widgets.filter((x) => x.containerId === home.id).sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y));
    const reordered = [...widgets.filter((x) => x.containerId !== home.id)];
    const at = reordered.findIndex((x) => x.id === home.id) + 1;
    reordered.splice(at, 0, ...kids);
    return reflowContainers(reordered);
  }
  return reflowContainers(widgets.map((x) => (x.id === id ? { ...x, containerId: home?.id } : x)));
}

// ── a page that follows the window ──────────────────────────────────────────────────────────

/** The size the page is drawn at: the size it was given, the window (automatic), or the window held between a smallest and a largest size (range). */
export function resolvePageSize(page: Pick<DashboardPage, "pageSize" | "canvas">, fixed: CanvasSize, window: CanvasSize): CanvasSize {
  const mode = page.pageSize?.mode ?? "fixed";
  if (mode === "fixed") return fixed;
  const min = page.pageSize?.min ?? { width: 480, height: 320 }, max = page.pageSize?.max ?? { width: 4000, height: 4000 };
  const lo = mode === "auto" ? { width: 320, height: 240 } : min;
  const hi = mode === "auto" ? { width: 4000, height: 4000 } : max;
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, Math.round(v)));
  return { width: clamp(window.width, lo.width, hi.width), height: clamp(window.height, lo.height, hi.height) };
}

/** The visuals of a page that follows the window, scaled with it from the size they were laid out at, so what was in the corner stays in the corner. */
export function scaleToPage(widgets: DashboardWidget[], from: CanvasSize, to: CanvasSize): DashboardWidget[] {
  if (from.width === to.width && from.height === to.height) return widgets;
  const sx = to.width / from.width, sy = to.height / from.height;
  return widgets.map((w) => ({ ...w, x: round(w.x * sx), y: round(w.y * sy), width: Math.max(40, round(w.width * sx)), height: Math.max(40, round(w.height * sy)) }));
}

// ── a phone layout ──────────────────────────────────────────────────────────────────────────────

export const PHONE_WIDTH = 390;

/** The visuals marked for the phone, one under another at the width of a phone, in the order they have on the page (top to bottom, then left to right); each keeps its height. */
export function phoneLayout(widgets: DashboardWidget[], width: number = PHONE_WIDTH, gap = 10): { widgets: DashboardWidget[]; height: number } {
  const chosen = widgets.filter((w) => w.onPhone && !w.hidden && w.chartType !== "container").sort((a, b) => a.y - b.y || a.x - b.x);
  let cursor = gap;
  const laid = chosen.map((w) => {
    const height = Math.min(Math.max(120, w.height), 360);
    const next = { ...w, x: gap, y: cursor, width: width - 2 * gap, height };
    cursor += height + gap;
    return next;
  });
  return { widgets: laid, height: Math.max(cursor, 480) };
}

// ── what shows ───────────────────────────────────────────────────────────────────────────────

/** Whether a number or text satisfies a condition's comparison. */
function compare(actual: unknown, c: Pick<VisibilityCondition, "op" | "value">): boolean {
  const a = actual, b = c.value;
  const na = Number(a), nb = Number(b);
  const numeric = Number.isFinite(na) && Number.isFinite(nb) && a !== "" && b !== "";
  switch (c.op) {
    case "eq": return numeric ? na === nb : String(a).toLowerCase() === String(b).toLowerCase();
    case "neq": return numeric ? na !== nb : String(a).toLowerCase() !== String(b).toLowerCase();
    case "gt": return numeric && na > nb;
    case "gte": return numeric && na >= nb;
    case "lt": return numeric && na < nb;
    case "lte": return numeric && na <= nb;
    case "contains": return String(a).toLowerCase().includes(String(b).toLowerCase());
    case "empty": return a === null || a === undefined || a === "" || (Array.isArray(a) && a.length === 0);
    default: return !(a === null || a === undefined || a === "" || (Array.isArray(a) && a.length === 0));
  }
}

/** Whether a visual shows now: not hidden, and — when it has a condition — the condition holds. A condition reads a parameter (a set by its members), or a number worked out from the data
 *  (`measureValue` is given the formula and the dataset). A condition that cannot be read leaves the visual shown. */
export function isShown(widget: Pick<DashboardWidget, "hidden" | "visibleWhen">, parameters: readonly DashboardParameter[], measureValue?: (formula: string, datasetId: string | null) => number | null): boolean {
  if (widget.hidden) return false;
  const c = widget.visibleWhen;
  if (!c) return true;
  if (c.kind === "parameter") {
    const p = parameters.find((x) => x.id === c.parameterId);
    if (!p) return true;
    return compare(p.kind === "set" ? (p.members ?? []).join(", ") : p.currentValue, c);
  }
  const value = measureValue?.(c.expression ?? "", c.datasetId ?? null);
  return value === null || value === undefined ? true : compare(value, c);
}

/** The widgets that show now. A container that does not show takes its visuals with it. */
export function shownWidgets(widgets: DashboardWidget[], parameters: readonly DashboardParameter[], measureValue?: (formula: string, datasetId: string | null) => number | null): DashboardWidget[] {
  const hiddenContainers = new Set(widgets.filter((w) => w.chartType === "container" && !isShown(w, parameters, measureValue)).map((w) => w.id));
  return widgets.filter((w) => isShown(w, parameters, measureValue) && !(w.containerId && hiddenContainers.has(w.containerId)));
}

/** The parameter after a button flips it: true becomes false and back (anything else counts as false). */
export function flipBooleanParameter(p: DashboardParameter): DashboardParameter {
  return { ...p, currentValue: Number(p.currentValue) ? 0 : 1 };
}
