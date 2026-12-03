// dashboard/formatPainter.ts
// The format painter: copy how one visual looks (colours, fonts, labels, number format, outlines) and paste it onto another, leaving what each one shows (its
// fields, sort, filters, reference lines, title text) alone.
import type { MarksConfig } from "./types";

/** The settings that are looks rather than content. */
export const FORMAT_KEYS = [
  "opacity", "barSize", "smoothing", "fontSize", "titleColor", "axisLabelColor", "paletteId", "colorVisionMode",
  "showLabels", "showSecondaryLabel", "showLegend", "showTooltip", "showCenterTotal", "showTotals",
  "displayUnit", "numberFormat", "valueFormat", "conditionalFormat", "sparklines",
  "markBorder", "markHalo", "autoHideLabels", "animate", "showNullBadge",
  "matrixStyle", "bandedRows", "bandedColumns",
] as const satisfies readonly (keyof MarksConfig)[];

export interface PaintedFormat {
  marks: Partial<MarksConfig>;
  /** The chart's own colours, which live on the visual rather than in its marks. */
  customPalette?: string[];
}

/** What a visual's looks are, to be pasted on another. */
export function copyFormat(marks: MarksConfig, customPalette?: string[]): PaintedFormat {
  const picked: Record<string, unknown> = {};
  for (const key of FORMAT_KEYS) if (marks[key] !== undefined) picked[key] = structuredCloneOf(marks[key]);
  return { marks: picked as Partial<MarksConfig>, customPalette: customPalette ? [...customPalette] : undefined };
}

/** The marks of a visual with a copied format put on: every look the copy sets replaces the visual's own, and a look the copy leaves unset is cleared (so the two end
 *  up looking alike); the visual's content settings are untouched. */
export function pasteFormat(target: MarksConfig, painted: PaintedFormat): MarksConfig {
  const next: Record<string, unknown> = { ...target };
  for (const key of FORMAT_KEYS) {
    if (painted.marks[key] === undefined) delete next[key];
    else next[key] = structuredCloneOf(painted.marks[key]);
  }
  return next as unknown as MarksConfig;
}

const structuredCloneOf = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

// ── the one format being carried ─────────────────────────────────────────────────

let carried: PaintedFormat | null = null;
const listeners = new Set<() => void>();

export const getPaintedFormat = (): PaintedFormat | null => carried;
export function setPaintedFormat(format: PaintedFormat | null): void {
  carried = format;
  listeners.forEach((l) => l());
}
export function subscribePaintedFormat(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
