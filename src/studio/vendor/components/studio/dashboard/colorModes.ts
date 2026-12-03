// dashboard/colorModes.ts
// Classifies each chart type's color needs so the Marks panel only shows the
// palette UI that actually does something — a single-measure column chart
// doesn't need 8 swatches, a heatmap needs a gradient rather than discrete
// colors, and everything else gets the full categorical palette picker.
export type ColorMode = "single" | "categorical" | "sequential" | "fixed";

// Always exactly one color regardless of how many measures are on the shelf
// (the extra measures become axis/size roles, not separate series colors).
const ALWAYS_SINGLE = new Set([
  "column", "bar", "histogram", "boxplot", "violin",
  "gauge", "card", "kpi", "waterfall", "gantt", "symbol-map", "ribbon", "funnel",
  "calendar-heatmap", "contour", "surface", "density-map",
]);
// Colours that mean something (up is green, down is red) and so are not the palette's to change.
const FIXED_COLORS = new Set(["candlestick", "ohlc", "slope"]);
// scatter/scatter-plot/packed-bubble default to "single" (via the seriesCount
// fallback below) but switch to "categorical" the moment a Color field is
// bound — Dashboard.tsx reports seriesCount=2 whenever shelves.color[0] is set.

// Always a real multi-color palette — these encode categories (or fixed
// dual roles like combo's bar+line) regardless of measure count.
const ALWAYS_CATEGORICAL = new Set([
  "donut", "treemap", "packed-bubble", "decomposition-tree",
  "multi-row-card", "table", "matrix", "dual-line", "combo",
  "dumbbell", "butterfly", "bump", "marimekko", "sunburst", "sankey", "chord",
]);

// Intensity/value-encoded — needs a gradient, not discrete swatches.
const SEQUENTIAL = new Set(["heatmap", "highlight-table", "choropleth", "shape-map"]);

/** What a person can pick colours for on a chart: its categories (each bar of a column chart, each slice of a donut) or its series (each line, each stack
 *  segment, as in the legend). Null where colour is not a choice of names (a gradient, a single value). */
export type ColorTarget = "categories" | "series";

// One mark per category, each of which can have its own colour.
const CATEGORY_COLORED = new Set(["column", "bar", "funnel", "donut", "treemap"]);
// One colour per series: the measures on the chart, or the values of its Color field.
const SERIES_COLORED = new Set([
  "clustered-column", "clustered-bar", "stacked-column", "stacked-bar-100", "stacked-column-100",
  "stacked-area", "line", "dual-line", "combo",
]);

export function getColorTarget(chartType: string, seriesCount: number): ColorTarget | null {
  if (CATEGORY_COLORED.has(chartType)) return "categories";
  if (SERIES_COLORED.has(chartType) && seriesCount > 0) return "series";
  return null;
}

/** Charts whose bars can each take a palette colour of their own, not just the ones the person picked. */
export const VARY_COLOR_TYPES = new Set(["column", "bar", "funnel"]);

/** `seriesCount` = number of active series (measures, or color-shelf values post-pivot). */
export function getColorMode(chartType: string, seriesCount: number): ColorMode {
  if (SEQUENTIAL.has(chartType)) return "sequential";
  if (FIXED_COLORS.has(chartType)) return "fixed";
  if (ALWAYS_CATEGORICAL.has(chartType)) return "categorical";
  if (ALWAYS_SINGLE.has(chartType)) return "single";
  // clustered-*/stacked-*/line: single color when there's only one series,
  // otherwise a full palette so each series reads distinctly.
  return seriesCount > 1 ? "categorical" : "single";
}
