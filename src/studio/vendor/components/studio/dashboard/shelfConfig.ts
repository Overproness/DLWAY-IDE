// dashboard/shelfConfig.ts
// Per-chart-type shelf layout — mirrors how Power BI's Visualizations pane
// relabels/reconfigures its field wells depending on which visual is
// selected (a Matrix shows Rows/Columns/Values; a bar chart shows Axis/
// Legend/Values; a scatter shows X/Y/Size/Legend). Everything here is a UI
// relabeling of the SAME underlying ShelfState roles (columns/rows/color/
// size/shape/detail/tooltip) — Dashboard.tsx's getWidgetChartData always
// reads `columns` for the grouping dimension and concatenates
// `rows`-then-`columns` measures into `measureKeys` in drop order, so a
// chart type that needs two ordered measures (e.g. scatter's X/Y, gantt's
// Start/End, bullet's Actual/Target) gets them by putting both wells on the
// SAME underlying role (multi-field "rows") or by mapping the 2nd measure
// onto the `columns` role with acceptType "measure" — no data-pipeline
// changes are needed, only which slots are shown, what they're called, and
// which field type each accepts.
import type { ShelfRole, ShelfState } from "./types";

export interface ShelfSlot {
  role: ShelfRole;
  label: string;
  acceptType: "dimension" | "measure" | "any";
  hint?: string;
}

// Point/bubble-mark chart types — the only ones with a genuine Size
// encoding (see chartGenerators/scatter and packed-bubble); also drives
// Dashboard.tsx's level-of-detail row grouping for these two.
/** The widget types that are objects on the page rather than charts of fields. */
export const OBJECT_WIDGET_TYPES = new Set(["container", "textbox", "image", "shape", "webpage", "spacer", "download", "navigator", "qa", "writeback", "scorecard"]);

export const SIZE_CHART_TYPES = new Set(["scatter", "scatter-plot", "packed-bubble", "azure-maps", "scatter-matrix", "parallel-coordinates", "contour", "surface", "density-map", "flow-map", "layered-map"]);

// True Rows x Columns cross-tab visuals — reuse the `columns` shelf for the
// row-grouping dimension and the `color` shelf (already a "pivot a second
// dimension into series" mechanism) for the column-pivot dimension. Exported
// so MarksPanel.tsx can show a separate row/column sort control only here —
// every other chart type has just one sortable axis.
export const CROSSTAB_TYPES = new Set(["matrix", "highlight-table", "heatmap"]);
// Flat row-per-record table — dimension(s) group rows, measures become value
// columns; no second-dimension column pivot (that's what Matrix is for).
const FLAT_TABLE_TYPES = new Set(["table"]);

// Two real measures on independent axes, not a dimension+measure pair —
// `rows` supplies X (drop order 1st), `columns` supplies Y (drop order 2nd),
// matching measureKeys = [...rows, ...columns] in Dashboard.tsx.
const XY_SCATTER_TYPES = new Set(["scatter", "scatter-plot"]);

// Single dimension -> slices/segments, single measure -> value. No color/
// size/shape/detail encoding is read by these generators (see chartGenerators
// data-contract survey), so those wells are omitted rather than shown dead.
const CATEGORY_VALUE_TYPES = new Set(["donut", "funnel", "treemap", "waterfall", "ribbon", "decomposition-tree", "smart-narrative", "word-cloud", "choropleth", "calendar-heatmap", "shape-map"]);

// Charts of an edge list: Source on Columns, Target pivoted from Color, Weight as the measure.
const EDGE_LIST_TYPES = new Set(["network-diagram", "sankey", "chord"]);
// Many measures at once, one mark per row: a field for every measure, and a Color or Detail field to tell the rows apart.
const MULTI_MEASURE_ROW_TYPES = new Set(["scatter-matrix", "parallel-coordinates"]);
// X and Y measures with an optional height: the surface is the density of points unless a measure is given for Size.
const GRID_SURFACE_TYPES = new Set(["contour", "surface"]);
// Maps of coordinates: points, routes, the density of points.
const MAP_POINT_TYPES = new Set(["density-map", "flow-map", "layered-map"]);

// No dimension at all — a single aggregate value (+ optional 2nd measure as
// a comparison target), summed across every row regardless of any grouping.
const VALUE_ONLY_TYPES = new Set(["card", "kpi", "gauge"]);

// Per-category quartile/density stats computed straight from rawRecords —
// still need a real Columns dimension to group by (only boxplot also reads
// a genuine secondary grouping dimension via the Color shelf).
const STAT_BY_CATEGORY_TYPES = new Set(["boxplot", "violin"]);

const CHART_LABELS: Record<string, { dimension: string; measure: string; measureHint?: string }> = {
  donut: { dimension: "Legend", measure: "Values" },
  funnel: { dimension: "Stage", measure: "Value" },
  treemap: { dimension: "Group", measure: "Size" },
  waterfall: { dimension: "Category", measure: "Value" },
  ribbon: { dimension: "Stage", measure: "Value" },
  "decomposition-tree": { dimension: "Explain By", measure: "Value" },
  "smart-narrative": { dimension: "Category", measure: "Value" },
  "word-cloud": { dimension: "Word", measure: "Size" },
  choropleth: { dimension: "Region", measure: "Value", measureHint: "Region name must match the basemap (e.g. country or US state name)" },
  "calendar-heatmap": { dimension: "Date", measure: "Value", measureHint: "Dates such as 2024-03-05; every day of the year is drawn" },
  "shape-map": { dimension: "Region", measure: "Value", measureHint: "The region name must match a name in the polygons you load (Marks panel, Map)" },
};

// How many explicit measures each cartesian-family generator reads
// positionally off Rows (in drop order) when NOT using the single-measure +
// Color pivot pattern — see the Default branch below.
const MULTI_MEASURE_HINTS: Record<string, string> = {
  "clustered-column": "Up to 4 measures = separate clustered series",
  "clustered-bar": "Up to 4 measures = separate clustered series",
  "stacked-column": "Up to 6 measures = separate stacked segments",
  "stacked-bar-100": "Up to 6 measures = separate stacked segments",
  "stacked-column-100": "Up to 6 measures = separate stacked segments",
  "stacked-area": "Up to 6 measures = separate stacked layers",
  line: "Up to 4 measures = separate line series",
  "dual-line": "1st = left axis, 2nd = right axis",
  combo: "1st = bars, 2nd = line overlay",
  radar: "Each measure is one shape; each Columns value is a spoke",
  lollipop: "Up to 4 measures = separate stems per category",
  dumbbell: "1st = one end, 2nd = the other end",
  slope: "2 or more measures = the points in time to join",
  bump: "Several measures, or one measure with a Color field = the series ranked in each period",
  butterfly: "1st = left side, 2nd = right side",
  candlestick: "Open, High, Low, Close in that order (or High, Low, Close)",
  ohlc: "Open, High, Low, Close in that order (or High, Low, Close)",
  marimekko: "Segments of each column: several measures, or one measure with a Color field",
  sunburst: "Outer group on Columns, inner level on Color, one measure",
};

/** Whether a value on this chart can be left as it is ("Don't summarize"). A chart that shows one number has to summarize: a card, a KPI, a gauge. */
export function allowsRawValues(chartType: string | undefined): boolean {
  return !chartType || !VALUE_ONLY_TYPES.has(chartType);
}

export function getShelfSlots(chartType: string | undefined): ShelfSlot[] {
  if (!chartType) return [];

  // SlicerWidget.tsx reads widget.shelves.columns[0] directly — a dimension
  // renders a checkbox/tile list, a measure renders a numeric dual-handle
  // range slider (isRange = field.type === "measure" there). Only one field
  // is ever read, so a single "any"-typed well is correct — the previous
  // dimension-only default silently blocked dropping a measure at all,
  // which is why a numeric field like Population couldn't produce a range.
  if (chartType === "slicer") {
    return [{ role: "columns", label: "Field", acceptType: "any", hint: "Dimension → list. Measure → range slider." }];
  }
  // Bound to a bookmark (picked in MarksPanel), not to data — no shelves.
  if (chartType === "button") {
    return [];
  }
  // Objects on the page (a container, a text box, an image …) are not drawn from fields.
  if (OBJECT_WIDGET_TYPES.has(chartType)) return [];

  // Edge list (Source -> Target, weighted) — reuses the exact same generic "single measure +
  // Color-dimension pivot" aggregation every other chart gets from Dashboard.tsx when a
  // dimension is dropped on Color (see the long comment there), just relabeled: Source is the
  // row-grouping dimension, Target is the Color-pivot dimension, and each pivoted cell becomes
  // one edge's weight. No new aggregation path needed.
  if (EDGE_LIST_TYPES.has(chartType)) {
    return [
      { role: "columns", label: "Source", acceptType: "dimension", hint: chartType === "network-diagram" ? "Edge source node" : "Where the flow starts" },
      { role: "color", label: "Target", acceptType: "dimension", hint: chartType === "network-diagram" ? "Edge target node" : "Where the flow ends; a Target that is also a Source continues the flow" },
      { role: "rows", label: "Weight", acceptType: "measure", hint: chartType === "network-diagram" ? "Edge weight / thickness" : "How much flows" },
    ];
  }

  if (MULTI_MEASURE_ROW_TYPES.has(chartType)) {
    return [
      { role: "rows", label: "Measures", acceptType: "measure", hint: "2 to 8 measures, one axis (or one panel) each" },
      { role: "color", label: "Color", acceptType: "dimension", hint: "Colors the rows by group" },
      { role: "detail", label: "Detail", acceptType: "dimension", hint: "One mark per value of this field (default: every row)" },
    ];
  }

  // Points and routes: the coordinates are measures (one row, one point or route), a Weight says how much each counts, Color and Detail tell them apart.
  if (MAP_POINT_TYPES.has(chartType)) {
    const flows = chartType === "flow-map";
    return [
      { role: "rows", label: flows ? "Origin / destination" : "Longitude, latitude", acceptType: "measure", hint: flows ? "In order: origin longitude, origin latitude, destination longitude, destination latitude" : "In order: longitude, latitude (add the destination longitude and latitude for flows)" },
      { role: "size", label: "Weight", acceptType: "measure", hint: "How much each row counts: the width of a flow, the size of a symbol, the weight of a point in the density" },
      { role: "color", label: "Color", acceptType: "dimension", hint: "Colors the symbols and flows by group" },
      { role: "detail", label: "Detail", acceptType: "dimension", hint: "One mark per value of this field (default: every row), and its name" },
    ];
  }

  if (GRID_SURFACE_TYPES.has(chartType)) {
    return [
      { role: "rows", label: "X", acceptType: "measure", hint: "Horizontal axis measure" },
      { role: "columns", label: "Y", acceptType: "measure", hint: "Vertical axis measure" },
      { role: "size", label: "Height", acceptType: "measure", hint: "Optional: the value the surface follows; without it the height is how crowded the points are" },
    ];
  }

  if (CROSSTAB_TYPES.has(chartType)) {
    return [
      { role: "columns", label: "Rows", acceptType: "dimension", hint: "Row grouping" },
      { role: "color", label: "Columns", acceptType: "dimension", hint: "Column pivot" },
      { role: "rows", label: "Values", acceptType: "measure", hint: "Aggregated measure" },
    ];
  }

  if (FLAT_TABLE_TYPES.has(chartType)) {
    return [
      { role: "columns", label: "Columns", acceptType: "dimension", hint: "Group by" },
      { role: "rows", label: "Values", acceptType: "measure" },
    ];
  }

  if (XY_SCATTER_TYPES.has(chartType)) {
    return [
      { role: "rows", label: "X", acceptType: "measure", hint: "Horizontal axis measure" },
      { role: "columns", label: "Y", acceptType: "measure", hint: "Vertical axis measure" },
      { role: "size", label: "Size", acceptType: "measure", hint: "Bubble radius" },
      { role: "color", label: "Color", acceptType: "any", hint: "Category legend, or a measure for a color gradient" },
      { role: "shape", label: "Shape", acceptType: "dimension", hint: "Marker shape by category" },
      { role: "detail", label: "Detail", acceptType: "dimension", hint: "Point label / extra granularity" },
      { role: "tooltip", label: "Tooltip", acceptType: "any" },
      { role: "playAxis", label: "Play Axis", acceptType: "dimension", hint: "Animate over this field's values (e.g. Year), adds a Play button" },
    ];
  }

  if (chartType === "packed-bubble") {
    // No Columns/dimension well: Dashboard.tsx only reads Size/Color/Detail
    // for level-of-detail grouping on its row-level path (no Columns
    // dimension set) — filling Columns instead routes through the plain
    // aggregated path, which ignores Size/Color/Detail entirely and silently
    // breaks bubble sizing/coloring. Rows stays as the size fallback for
    // widgets built before the dedicated Size well existed.
    return [
      { role: "rows", label: "Size", acceptType: "measure", hint: "Bubble size (overridden by the Size well below)" },
      { role: "size", label: "Size", acceptType: "measure" },
      { role: "color", label: "Color", acceptType: "dimension", hint: "Category legend / grouping" },
      { role: "detail", label: "Detail", acceptType: "dimension", hint: "Extra grouping / bubble label" },
    ];
  }

  if (chartType === "bullet") {
    return [
      { role: "columns", label: "Category", acceptType: "dimension" },
      { role: "rows", label: "Value", acceptType: "measure", hint: "1st = actual, 2nd = target (optional)" },
    ];
  }

  if (chartType === "gantt") {
    return [
      { role: "columns", label: "Task", acceptType: "dimension", hint: "Lane / task grouping" },
      { role: "rows", label: "Duration", acceptType: "measure", hint: "1st = start, 2nd = end (optional)" },
    ];
  }

  if (chartType === "multi-row-card") {
    return [
      { role: "columns", label: "Category", acceptType: "dimension", hint: "One tile per value" },
      { role: "rows", label: "Values", acceptType: "measure", hint: "Up to 3 measures shown per tile" },
    ];
  }

  // Real interactive tile basemap (Leaflet) with a Bubble/Heat map layer toggle — Power BI's
  // Azure Map visual. Modeled on XY_SCATTER_TYPES, not symbol-map: Latitude sits on `columns` as
  // a MEASURE (not a dimension), so Dashboard.tsx's hierarchyDims filter (dimension-only) finds
  // nothing there, groupByField stays undefined, and the widget takes the SIZE_CHART_TYPES
  // row-level path above — which is what lets Size/Legend/Detail encode raw points instead of
  // being forced through the generic "one measure + Color pivot" aggregation (that path would
  // pivot categories into wide columns, not usable for a lat/lon pair per point).
  if (chartType === "azure-maps") {
    return [
      { role: "rows", label: "Longitude", acceptType: "measure" },
      { role: "columns", label: "Latitude", acceptType: "measure" },
      { role: "size", label: "Size", acceptType: "measure", hint: "Bubble radius / heat weight" },
      { role: "color", label: "Legend", acceptType: "dimension", hint: "Category color legend (Bubble layer)" },
      { role: "detail", label: "Detail", acceptType: "dimension", hint: "Point label / extra granularity" },
      { role: "tooltip", label: "Tooltip", acceptType: "any" },
    ];
  }

  if (chartType === "symbol-map") {
    return [
      { role: "columns", label: "Label", acceptType: "dimension", hint: "Optional point label" },
      { role: "rows", label: "Location", acceptType: "measure", hint: "1st = longitude, 2nd = latitude" },
      { role: "size", label: "Size", acceptType: "measure", hint: "Marker size" },
    ];
  }

  // Counts rows, so there is no measure well at all: Columns is the category being counted and
  // Split by optionally breaks each category's count down by a second field.
  if (chartType === "count-plot") {
    return [
      { role: "columns", label: "Category", acceptType: "dimension", hint: "Counts the rows in each value of this field" },
      { role: "color", label: "Split by", acceptType: "dimension", hint: "Optional: draw a bar per value of this field in each category" },
    ];
  }

  if (chartType === "histogram") {
    return [{ role: "rows", label: "Value", acceptType: "measure", hint: "Binned into cfg.bins buckets" }];
  }

  if (VALUE_ONLY_TYPES.has(chartType)) {
    return [
      {
        role: "rows",
        label: "Value",
        acceptType: "measure",
        hint: chartType === "card" ? "Single aggregate value" : "1st = value, 2nd = target (optional)",
      },
    ];
  }

  if (STAT_BY_CATEGORY_TYPES.has(chartType)) {
    const slots: ShelfSlot[] = [
      { role: "columns", label: "Category", acceptType: "dimension" },
      { role: "rows", label: "Value", acceptType: "measure" },
    ];
    if (chartType === "boxplot") {
      slots.push({ role: "color", label: "Sub-Category", acceptType: "dimension", hint: "Secondary grouping (not a color encoding)" });
    }
    return slots;
  }

  if (CATEGORY_VALUE_TYPES.has(chartType)) {
    const labels = CHART_LABELS[chartType];
    return [
      { role: "columns", label: labels.dimension, acceptType: "dimension" },
      { role: "rows", label: labels.measure, acceptType: "measure", hint: labels.measureHint },
    ];
  }

  // Default: Tableau-style cartesian/mark-based family (bar, column,
  // clustered-*, stacked-*, line, dual-line, combo, stacked-area). Every
  // type reached here always requires a real Columns dimension (none are
  // ROW_LEVEL_CHART_TYPES in Dashboard.tsx), so Detail/Tooltip — which only
  // affect that row-level path — would sit there doing nothing; omitted.
  // Color IS legitimate here even for the multi-measure types (clustered-*/
  // stacked-*/line/dual-line/combo): dropping ONE measure + a Color
  // dimension pivots that single measure into per-category series via
  // Dashboard.tsx's generic color-pivot — the standard Tableau way to build
  // a clustered/stacked/multi-line chart, as an alternative to dropping
  // several distinct measures directly on Rows.
  return [
    { role: "columns", label: "Columns", acceptType: "dimension" },
    { role: "rows", label: "Rows", acceptType: "measure", hint: MULTI_MEASURE_HINTS[chartType] },
    { role: "color", label: "Color", acceptType: "dimension", hint: "Pivots a single Rows measure into per-category series" },
  ];
}

/** What a chart still needs, in words, for the empty chart: "Needs a number in Value." / "Needs a field in Columns and a number in Rows."
 *  Built from the chart's own wells, naming only the ones still empty. The heatmap also says its second way to be filled. */
export function emptyStateHint(chartType: string, shelves: Pick<ShelfState, ShelfRole>): string {
  const slots = getShelfSlots(chartType);
  // Wells that must be filled for anything to draw: the category and the value (X and Y for a scatter). The rest only refine the picture.
  const needed = slots.filter((slot) => (slot.role === "columns" || slot.role === "rows") && (shelves[slot.role]?.length ?? 0) === 0);
  const wanted = chartType === "count-plot" || chartType === "slicer" ? slots.slice(0, 1).filter((slot) => (shelves[slot.role]?.length ?? 0) === 0) : needed;
  if (chartType === "heatmap") {
    const base = "Put a field in Rows and one in Columns with a number in Values, or two or more numbers in Values alone to see how strongly they move together.";
    return wanted.length === 0 ? "Add a field to see this chart." : base;
  }
  if (wanted.length === 0) return "Add a field to see this chart.";
  const parts = wanted.map((slot) => `${slot.acceptType === "measure" ? "a number or any field to count" : "a field"} in ${slot.label}`);
  return `Needs ${parts.join(" and ")}.`;
}
