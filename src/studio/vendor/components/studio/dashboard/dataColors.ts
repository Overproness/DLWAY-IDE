// dashboard/dataColors.ts
// The colours a person picks for particular categories or series of a chart (MarksConfig.categoryColors), put where the chart generators read colours:
// series colours into the palette, at the series' own places; category colours as a lookup by name. Both go through the colour-vision preview, so what a
// person picks is what the preview simulates.
import { simulateColorVision } from "./chartGenerators/shared/colorVision";
import { resolvePalette, resolveSequentialColors } from "./chartGenerators/shared/palettes";
import { getColorMode, getColorTarget } from "./colorModes";
import type { ColorVisionMode, MarksConfig } from "./types";

/** The colour chosen for `name`, if one was (a name like "constructor" is a name, not a property of the lookup). */
export function chosenColor(chosen: Record<string, string> | undefined, name: string): string | undefined {
  return chosen && Object.prototype.hasOwnProperty.call(chosen, name) && chosen[name] ? chosen[name] : undefined;
}

/** The palette with the chosen series colours at the series' own places. A chart colours its i-th series with the palette's i-th colour, so series i takes
 *  the colour chosen for `seriesKeys[i]`. With more series than the palette has colours the palette is as long as the series, so none of the chosen colours is
 *  lost to the wrap-around. The same palette when nothing was chosen. */
export function overrideSeriesColors(palette: string[], seriesKeys: readonly string[], chosen: Record<string, string> | undefined): string[] {
  if (palette.length === 0 || !seriesKeys.some((key) => chosenColor(chosen, key))) return palette;
  const length = Math.max(palette.length, seriesKeys.length);
  return Array.from({ length }, (_, i) => (i < seriesKeys.length ? chosenColor(chosen, seriesKeys[i]) : undefined) ?? palette[i % palette.length]);
}

/** The chosen category colours as the colour-vision preview shows them; undefined when nothing was chosen. */
export function simulateChosenColors(chosen: Record<string, string> | undefined, mode: ColorVisionMode | undefined): Record<string, string> | undefined {
  const names = Object.keys(chosen ?? {}).filter((name) => chosenColor(chosen, name));
  if (!chosen || names.length === 0) return undefined;
  const simulated = simulateColorVision(names.map((name) => chosen[name]), mode);
  return Object.fromEntries(names.map((name, i) => [name, simulated[i]]));
}

/** The colours a chart is drawn in: its palette (with the colours picked for particular series at their places, and the colour picked for a chart of one colour), and
 *  the colours picked for particular categories. All of it as the colour-vision preview shows it. */
export function resolveChartColors(input: {
  chartType: string;
  measureKeys: readonly string[];
  marks: Pick<MarksConfig, "paletteId" | "categoryColors" | "colorVisionMode">;
  customPalette?: string[];
}): { palette: string[]; categoryColors: Record<string, string> | undefined } {
  const { chartType, measureKeys, marks, customPalette } = input;
  const colorMode = getColorMode(chartType, measureKeys.length);
  const colorTarget = getColorTarget(chartType, measureKeys.length);
  const named = colorMode === "sequential" ? resolveSequentialColors(marks.paletteId) : resolvePalette(marks.paletteId, customPalette);
  // A chart of one colour takes the colour picked for it (the swatch under Color), whichever palette is named.
  const ownColor = colorMode === "single" && marks.paletteId !== "custom" ? customPalette?.[0] : undefined;
  const base = ownColor ? [ownColor, ...named.slice(1)] : named;
  // Colours picked for particular series go at the series' own places in the palette; colours picked for categories are read by name.
  const withSeriesColors = colorTarget === "series" ? overrideSeriesColors(base, measureKeys, marks.categoryColors) : base;
  return {
    palette: simulateColorVision(withSeriesColors, marks.colorVisionMode),
    categoryColors: colorTarget === "categories" ? simulateChosenColors(marks.categoryColors, marks.colorVisionMode) : undefined,
  };
}
