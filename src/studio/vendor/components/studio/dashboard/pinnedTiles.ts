// dashboard/pinnedTiles.ts
// A shared dashboard: a page that pins tiles from several of the other pages. A pinned tile is not a copy — it shows its source visual as that page shows it (its data, its filters and its picked marks), follows the
// source when it is changed, keeps its own place and size on the shared page, and takes you to the source page on request. Only what the author put on the shared page's own filters never reaches it. A Q&A box
// can sit on the same page, as on any other.
import { createDashboardPage, type DashboardPage, type DashboardWidget, type FilterCondition } from "./types";

export const SHARED_PAGE_NAME = "Shared dashboard";
const TILE_WIDTH = 420;
const TILE_HEIGHT = 280;
const GAP = 16;

export interface PinSource {
  pageId: string;
  widgetId: string;
}

/** The tile a visual becomes on a shared page: it remembers where it came from and nothing else (the rest is read from the source each time). */
function tileOf(source: DashboardWidget, from: PinSource, id: string, at: { x: number; y: number }): DashboardWidget {
  return { ...source, id, pinnedFrom: from, pinnedConditions: undefined, pivotSource: undefined, sliceSelection: undefined, drillPath: undefined, x: at.x, y: at.y, width: TILE_WIDTH, height: TILE_HEIGHT };
}

/** Where the next tile goes on a page: in a grid, row after row, under what is there. */
export function nextTilePlace(widgets: readonly DashboardWidget[], pageWidth = 1280): { x: number; y: number } {
  const perRow = Math.max(1, Math.floor((pageWidth - GAP) / (TILE_WIDTH + GAP)));
  const n = widgets.length;
  return { x: GAP + (n % perRow) * (TILE_WIDTH + GAP), y: GAP + Math.floor(n / perRow) * (TILE_HEIGHT + GAP) };
}

/** The pages with a visual pinned to the shared page (made, with its name, when there is none yet). A visual of the shared page itself, or a tile, isn't pinned again. */
export function pinTile(pages: readonly DashboardPage[], from: PinSource, ids: { tile: string; page: string }): { pages: DashboardPage[]; ok: boolean; message: string } {
  const sourcePage = pages.find((p) => p.id === from.pageId);
  const source = sourcePage?.widgets.find((w) => w.id === from.widgetId);
  if (!sourcePage || !source) return { pages: [...pages], ok: false, message: "That visual is not on the dashboard any more." };
  if (sourcePage.shared) return { pages: [...pages], ok: false, message: "This is the shared page; pin a visual from another page." };
  if (source.pinnedFrom) return { pages: [...pages], ok: false, message: "That is already a pinned tile." };
  let shared = pages.find((p) => p.shared);
  const made: DashboardPage | null = shared ? null : { ...createDashboardPage(SHARED_PAGE_NAME), id: ids.page, shared: true };
  shared = shared ?? made!;
  if (shared.widgets.some((w) => w.pinnedFrom?.pageId === from.pageId && w.pinnedFrom.widgetId === from.widgetId)) return { pages: [...pages], ok: false, message: `Already pinned to “${shared.name}”.` };
  const tile = tileOf(source, from, ids.tile, nextTilePlace(shared.widgets, shared.canvas?.width));
  const withTile: DashboardPage = { ...shared, widgets: [...shared.widgets, tile] };
  return { pages: made ? [...pages, withTile] : pages.map((p) => (p.id === shared!.id ? withTile : p)), ok: true, message: `Pinned to “${shared.name}”.` };
}

/** The conditions a tile is drawn with: those its source is drawn with on its own page. */
export type ConditionsOf = (source: DashboardWidget, page: DashboardPage) => FilterCondition[];

/** The widgets with every pinned tile reading its source now. A tile whose source has been removed says so instead of showing nothing. */
export function resolvePinnedTiles(widgets: readonly DashboardWidget[], pages: readonly DashboardPage[], conditionsOf?: ConditionsOf): DashboardWidget[] {
  if (!widgets.some((w) => w.pinnedFrom)) return widgets as DashboardWidget[];
  return widgets.map((tile) => {
    const from = tile.pinnedFrom;
    if (!from) return tile;
    const page = pages.find((p) => p.id === from.pageId);
    const source = page?.widgets.find((w) => w.id === from.widgetId);
    if (!page || !source) {
      return { ...tile, chartType: "textbox" as DashboardWidget["chartType"], datasetId: null, pinnedMissing: true, marks: { ...tile.marks, text: "The visual this tile showed has been removed from its page." } };
    }
    return {
      ...source,
      id: tile.id,
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      pinnedFrom: from,
      pinnedMissing: undefined,
      pinnedConditions: conditionsOf ? conditionsOf(source, page) : page.filterConditions,
      pivotSource: undefined,
      visibleWhen: tile.visibleWhen,
      marks: { ...source.marks, ...(tile.marks.title ? { title: tile.marks.title } : {}) },
    };
  });
}

/** One tile cut loose from its source: it keeps what it shows now, with the filters its source had made its own filters on this page, and stops following. */
export function unpinTile(page: DashboardPage, resolved: readonly DashboardWidget[], tileId: string, newId: () => string): DashboardPage {
  const now = resolved.find((w) => w.id === tileId);
  const tile = page.widgets.find((w) => w.id === tileId);
  if (!now || !tile?.pinnedFrom) return page;
  const own: FilterCondition[] = (now.pinnedConditions ?? []).map((c) => ({ ...c, id: newId(), scope: "visual", widgetId: tileId }));
  return {
    ...page,
    widgets: page.widgets.map((w) => (w.id === tileId ? { ...now, pinnedFrom: undefined, pinnedConditions: undefined, pinnedMissing: undefined } : w)),
    filterConditions: [...page.filterConditions, ...own],
  };
}

/** The shared page's tiles that point at a page (to warn before that page is deleted). */
export function tilesPointingAt(pages: readonly DashboardPage[], pageId: string): number {
  return pages.reduce((n, p) => n + p.widgets.filter((w) => w.pinnedFrom?.pageId === pageId).length, 0);
}
