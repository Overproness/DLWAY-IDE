// Dashboard page canvas: a fixed-size page (like a Power BI report page) that the user can zoom in
// and out of. The page has a bounded size, unlike the node canvases in other modules, so a chart
// can never be dragged off into empty space and the exported PNG is always exactly the page.

import type { DashboardWidget } from "./types";

export interface CanvasSize {
  width: number;
  height: number;
}

export const CANVAS_MIN: CanvasSize = { width: 320, height: 240 };
export const CANVAS_MAX: CanvasSize = { width: 4000, height: 4000 };
export const DEFAULT_CANVAS: CanvasSize = { width: 1280, height: 720 };

export const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2] as const;
export const ZOOM_MIN = ZOOM_LEVELS[0];
export const ZOOM_MAX = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

/** Empty space kept around the page inside the scrolling viewport. */
export const CANVAS_PADDING = 24;

export interface CanvasPreset {
  id: string;
  label: string;
  size: CanvasSize;
}

export const CANVAS_PRESETS: CanvasPreset[] = [
  { id: "16:9", label: "16:9 (1280 x 720)", size: { width: 1280, height: 720 } },
  { id: "hd", label: "Full HD (1920 x 1080)", size: { width: 1920, height: 1080 } },
  { id: "4:3", label: "4:3 (960 x 720)", size: { width: 960, height: 720 } },
  { id: "letter", label: "Letter, portrait (816 x 1056)", size: { width: 816, height: 1056 } },
  { id: "square", label: "Square (1080 x 1080)", size: { width: 1080, height: 1080 } },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function clampDimension(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? clamp(Math.round(value), min, max) : fallback;
}

export function clampCanvasSize(size: Partial<CanvasSize>): CanvasSize {
  return {
    width: clampDimension(size.width ?? NaN, CANVAS_MIN.width, CANVAS_MAX.width, DEFAULT_CANVAS.width),
    height: clampDimension(size.height ?? NaN, CANVAS_MIN.height, CANVAS_MAX.height, DEFAULT_CANVAS.height),
  };
}

/** The preset id matching this size, or "custom". */
export function presetIdFor(size: CanvasSize): string {
  return CANVAS_PRESETS.find((p) => p.size.width === size.width && p.size.height === size.height)?.id ?? "custom";
}

/** A page saved before page sizes existed has none. Give it the default size, grown if needed so
 *  that every chart already on it stays inside the page. */
export function canvasSizeFor(saved: CanvasSize | undefined, widgets: Pick<DashboardWidget, "x" | "y" | "width" | "height">[]): CanvasSize {
  if (saved) return clampCanvasSize(saved);
  let width: number = DEFAULT_CANVAS.width;
  let height: number = DEFAULT_CANVAS.height;
  for (const w of widgets) {
    width = Math.max(width, w.x + w.width + 24);
    height = Math.max(height, w.y + w.height + 24);
  }
  return clampCanvasSize({ width, height });
}

/** Gives a page that predates page sizes one, so the size is saved with the dashboard from then on. */
export function withCanvasSize<T extends { canvas?: CanvasSize; widgets: Pick<DashboardWidget, "x" | "y" | "width" | "height">[] }>(page: T): T & { canvas: CanvasSize } {
  return page.canvas ? (page as T & { canvas: CanvasSize }) : { ...page, canvas: canvasSizeFor(undefined, page.widgets) };
}

/** Pulls every chart back inside a page of this size, shrinking it if it is larger than the page.
 *  Returns the same array when nothing needed to move. */
export function fitWidgetsToCanvas<T extends Pick<DashboardWidget, "x" | "y" | "width" | "height">>(
  widgets: T[],
  size: CanvasSize,
): { widgets: T[]; moved: number } {
  let moved = 0;
  const next = widgets.map((w) => {
    const width = Math.min(w.width, size.width);
    const height = Math.min(w.height, size.height);
    const x = clamp(w.x, 0, size.width - width);
    const y = clamp(w.y, 0, size.height - height);
    if (width === w.width && height === w.height && x === w.x && y === w.y) return w;
    moved++;
    return { ...w, x, y, width, height };
  });
  return { widgets: moved === 0 ? widgets : next, moved };
}

export function clampZoom(zoom: number): number {
  return Number.isFinite(zoom) ? clamp(zoom, ZOOM_MIN, ZOOM_MAX) : 1;
}

/** The next preset zoom level above or below the current one. */
export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction === 1) return ZOOM_LEVELS.find((level) => level > current + 0.001) ?? ZOOM_MAX;
  for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) if (ZOOM_LEVELS[i] < current - 0.001) return ZOOM_LEVELS[i];
  return ZOOM_MIN;
}

/** The zoom at which the whole page fits the viewport, never above 100% so a small page is not blown up. */
export function fitZoom(viewport: { width: number; height: number }, size: CanvasSize): number {
  if (viewport.width <= 0 || viewport.height <= 0) return 1;
  const fit = Math.min((viewport.width - CANVAS_PADDING * 2) / size.width, (viewport.height - CANVAS_PADDING * 2) / size.height);
  return clamp(fit, ZOOM_MIN, 1);
}
